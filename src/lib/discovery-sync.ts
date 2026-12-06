import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { getDb } from "@/lib/db";
import {
  mergeJobbieResults,
  parseJobbieListings,
  parseSimplifyListings,
  type FeedIssue,
  type FeedParseResult,
  type JobbieListing,
} from "@/lib/feed-adapters";
import { scoreJob } from "@/lib/job-scoring";
import {
  finishSyncRun,
  getCompanyForSync,
  listSearchProfiles,
  seedDefaultSearchProfiles,
  startSyncRun,
  storeCompanyJobs,
  upsertCompany,
} from "@/lib/job-store";
import type { FetchedJob, SearchProfile, SyncCompanyResult } from "@/lib/types";

export const DISCOVERY_SOURCES = ["adzuna", "usajobs", "simplify", "jobbie", "getro"] as const;
export type DiscoverySource = (typeof DISCOVERY_SOURCES)[number];

export type DiscoveryFeed = {
  id: number;
  name: string;
  kind: "simplify" | "jobbie";
  location: string;
  seasons: string[];
  enabled: boolean;
  completeFeed: boolean;
  lastSyncedAt?: number;
  lastStatus?: string;
  lastReport?: FeedReport;
};

export type DiscoveryFeedInput = Omit<DiscoveryFeed, "id" | "lastSyncedAt" | "lastStatus" | "lastReport">;

export type FeedReport = {
  total: number;
  imported: number;
  malformed: number;
  skipped: Record<string, number>;
  /** First malformed records, for display; the count above is exact. */
  issues: FeedIssue[];
  feedComplete: boolean;
  result?: SyncCompanyResult;
};

const MAX_REPORTED_ISSUES = 50;

export const DEFAULT_DISCOVERY_FEEDS: DiscoveryFeedInput[] = [
  {
    name: "Simplify Summer 2027 internships",
    kind: "simplify",
    location:
      "https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json",
    seasons: ["Summer 2027"],
    enabled: true,
    // The file lists every posting, including inactive ones.
    completeFeed: true,
  },
  {
    name: "Simplify new-grad positions",
    kind: "simplify",
    location:
      "https://raw.githubusercontent.com/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json",
    seasons: [],
    enabled: true,
    completeFeed: true,
  },
];

/**
 * Venture-capital portfolio job boards hosted on Getro. Each lists openings
 * across that firm's portfolio, which is where most Seattle startups and
 * mid-size companies post. Override with GETRO_COLLECTIONS="id:Name,id:Name".
 */
export const DEFAULT_GETRO_COLLECTIONS = [
  { id: "151", name: "Madrona" },
  { id: "8672", name: "Accel" },
  { id: "222", name: "General Catalyst" },
];
const GETRO_LOCATIONS = [
  "Seattle, WA, USA",
  "Bellevue, WA, USA",
  "Redmond, WA, USA",
  "Kirkland, WA, USA",
  "Bothell, WA, USA",
  "Washington, USA",
];
// The API caps a page at 20 results regardless of hitsPerPage.
const GETRO_PAGE_SIZE = 20;
const GETRO_MAX_PAGES = 75;

type GetroJob = {
  id?: number | string;
  title?: string;
  url?: string;
  created_at?: number;
  searchable_locations?: string[];
  work_mode?: string;
  organization?: { name?: string };
};

type AdzunaJob = {
  id?: string;
  title?: string;
  description?: string;
  redirect_url?: string;
  created?: string;
  location?: { display_name?: string };
  company?: { display_name?: string };
  category?: { label?: string };
};

type UsaJobsItem = {
  MatchedObjectId?: string;
  MatchedObjectDescriptor?: {
    PositionTitle?: string;
    PositionLocationDisplay?: string;
    OrganizationName?: string;
    DepartmentName?: string;
    PositionURI?: string;
    PublicationStartDate?: string;
    ApplicationCloseDate?: string;
    UserArea?: { Details?: { JobSummary?: string; MajorDuties?: string[] } };
  };
};

// Adzuna's free keys allow on the order of 1,000 calls a month, and the
// scheduled sync runs hourly: search it once a day. Naming the source
// (`--sources=adzuna`) runs it regardless.
const ADZUNA_INTERVAL_MS = 20 * 60 * 60 * 1000;
const ADZUNA_LAST_RUN_KEY = "discovery:adzuna:last_run_at";
// Adzuna's default radius is 5 km; one Seattle search should cover the Eastside and Tacoma.
const ADZUNA_DISTANCE_KM = "50";

function adzunaIsDue(now: number) {
  const row = getDb().prepare("SELECT value FROM app_metadata WHERE key = ?").get(ADZUNA_LAST_RUN_KEY) as
    | { value: string }
    | undefined;
  return !row || now - Number(row.value) >= ADZUNA_INTERVAL_MS;
}

function recordAdzunaRun(now: number) {
  getDb()
    .prepare(
      `INSERT INTO app_metadata (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(ADZUNA_LAST_RUN_KEY, String(now), now);
}

export async function syncDiscoverySources(options: { sources?: DiscoverySource[] } = {}) {
  const selected = new Set<DiscoverySource>(options.sources?.length ? options.sources : DISCOVERY_SOURCES);
  if (listSearchProfiles().length === 0) seedDefaultSearchProfiles();
  const profiles = listSearchProfiles().filter((profile) => profile.enabled);
  const results: SyncCompanyResult[] = [];
  const errors: string[] = [];
  const feeds: Array<{ feed: string; report?: FeedReport; error?: string }> = [];

  const now = Date.now();
  const adzunaRequested = options.sources?.includes("adzuna") ?? false;
  if (
    selected.has("adzuna") &&
    process.env.ADZUNA_APP_ID &&
    process.env.ADZUNA_APP_KEY &&
    (adzunaRequested || adzunaIsDue(now))
  ) {
    // Recorded before the first request, so a failure partway does not repeat the batch next hour.
    recordAdzunaRun(now);
    try {
      results.push(await syncAdzuna(profiles.filter((profile) => profile.sourceTypes.includes("adzuna"))));
    } catch (error) {
      errors.push(`Adzuna: ${errorMessage(error)}`);
    }
  }

  if (selected.has("usajobs") && process.env.USAJOBS_API_KEY && process.env.USAJOBS_USER_AGENT) {
    try {
      results.push(await syncUsaJobs(profiles.filter((profile) => profile.sourceTypes.includes("usajobs"))));
    } catch (error) {
      errors.push(`USAJOBS: ${errorMessage(error)}`);
    }
  }

  if (selected.has("getro")) {
    for (const collection of getroCollections()) {
      try {
        results.push(await syncGetroCollection(collection));
      } catch (error) {
        errors.push(`Getro ${collection.name}: ${errorMessage(error)}`);
      }
    }
  }

  for (const feed of listDiscoveryFeeds().filter((entry) => entry.enabled && selected.has(entry.kind))) {
    try {
      const report = await syncDiscoveryFeed(feed);
      if (report.result) results.push(report.result);
      feeds.push({ feed: feed.name, report: { ...report, issues: report.issues.slice(0, 10) } });
    } catch (error) {
      errors.push(`${feed.name}: ${errorMessage(error)}`);
      feeds.push({ feed: feed.name, error: errorMessage(error) });
    }
  }

  return { results, errors, feeds, skipped: getSkippedSources(selected) };
}

export async function syncDiscoveryFeed(feed: DiscoveryFeed): Promise<FeedReport> {
  const { company, sourceKey } = feedCompanyIdentity(feed);
  const monitoredCompany = ensureDiscoveryCompany(company, sourceKey, feedCareersUrl(feed));
  const run = startSyncRun(monitoredCompany);
  try {
    const raw = await readFeed(feed.location);
    const parsed: FeedParseResult =
      feed.kind === "simplify"
        ? parseSimplifyListings(raw, { seasons: feed.seasons })
        : parseJobbieListings(raw);

    // A season filter narrows the feed, so absence is no longer evidence.
    // Explicit `active: false` flags still close known listings.
    const feedComplete = feed.completeFeed && feed.seasons.length === 0 && parsed.issues.length === 0;
    if (parsed.total > 0 && parsed.jobs.length === 0 && parsed.issues.length === parsed.total) {
      throw new Error(`Every record in ${feed.name} was malformed (${parsed.issues[0]?.reason ?? "unknown"})`);
    }
    const result = storeCompanyJobs(monitoredCompany, parsed.jobs, Date.now(), {
      feedComplete,
      discoverySource: feed.kind,
    });
    const report: FeedReport = {
      total: parsed.total,
      imported: parsed.jobs.length,
      malformed: parsed.issues.length,
      skipped: parsed.skipped,
      issues: parsed.issues.slice(0, MAX_REPORTED_ISSUES),
      feedComplete,
      result,
    };
    finishSyncRun(
      run.id,
      run.startedAt,
      "success",
      result,
      parsed.issues.length ? `${parsed.issues.length} malformed records skipped` : undefined
    );
    recordFeedReport(feed.id, parsed.issues.length ? "partial" : "success", report);
    return report;
  } catch (error) {
    finishSyncRun(run.id, run.startedAt, "failed", undefined, errorMessage(error));
    recordFeedReport(feed.id, "failed", {
      total: 0,
      imported: 0,
      malformed: 0,
      skipped: {},
      issues: [{ index: -1, reason: errorMessage(error) }],
      feedComplete: false,
    });
    throw error;
  }
}

/**
 * Optional assessment: runs `jobbie discover search --stdin` over supplied
 * listings when `JOBBIE_CLI` points at jobbie.mjs. Jobbie ranks; it does not
 * fetch, so coverage still comes from Simplify and ATS sources.
 */
export async function assessWithJobbie(listings: JobbieListing[], query = "") {
  const cli = process.env.JOBBIE_CLI?.trim();
  if (!cli) return { assessed: false as const, listings };
  const output = await runNodeScript(cli, ["discover", "search", "--stdin"], JSON.stringify({ query, listings }));
  const parsed = JSON.parse(output) as unknown;
  return { assessed: true as const, listings: mergeJobbieResults(listings, parsed), raw: parsed };
}

export function listDiscoveryFeeds(): DiscoveryFeed[] {
  const database = getDb();
  const count = database.prepare("SELECT COUNT(*) AS count FROM discovery_feeds").get() as { count: number };
  if (count.count === 0) for (const feed of DEFAULT_DISCOVERY_FEEDS) upsertDiscoveryFeed(feed);
  const rows = database.prepare("SELECT * FROM discovery_feeds ORDER BY id").all() as Array<{
    id: number;
    name: string;
    kind: "simplify" | "jobbie";
    location: string;
    seasons_json: string;
    enabled: number;
    complete_feed: number;
    last_synced_at: number | null;
    last_status: string | null;
    last_report_json: string | null;
  }>;
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    location: row.location,
    seasons: parseStrings(row.seasons_json),
    enabled: row.enabled === 1,
    completeFeed: row.complete_feed === 1,
    lastSyncedAt: row.last_synced_at ?? undefined,
    lastStatus: row.last_status ?? undefined,
    lastReport: row.last_report_json ? (JSON.parse(row.last_report_json) as FeedReport) : undefined,
  }));
}

export function upsertDiscoveryFeed(input: DiscoveryFeedInput) {
  const name = input.name.trim();
  if (!name) throw new Error("Feed name is required");
  if (input.kind !== "simplify" && input.kind !== "jobbie") throw new Error("Feed kind must be simplify or jobbie");
  validateFeedLocation(input.location);
  const now = Date.now();
  const result = getDb()
    .prepare(
      `INSERT INTO discovery_feeds (
         created_at, updated_at, name, kind, location, seasons_json, enabled, complete_feed
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET
         updated_at = excluded.updated_at, kind = excluded.kind, location = excluded.location,
         seasons_json = excluded.seasons_json, enabled = excluded.enabled,
         complete_feed = excluded.complete_feed`
    )
    .run(
      now,
      now,
      name,
      input.kind,
      input.location.trim(),
      JSON.stringify(Array.from(new Set(input.seasons.map((season) => season.trim()).filter(Boolean)))),
      input.enabled ? 1 : 0,
      input.completeFeed ? 1 : 0
    );
  return { id: Number(result.lastInsertRowid) };
}

async function syncAdzuna(profiles: SearchProfile[]) {
  const jobs = new Map<string, FetchedJob>();
  for (const profile of profiles) {
    for (const query of profile.queries) {
      const locations = profile.locations.length ? profile.locations : ["United States"];
      for (const location of locations) {
        const params = new URLSearchParams({
          app_id: process.env.ADZUNA_APP_ID!,
          app_key: process.env.ADZUNA_APP_KEY!,
          what: query,
          where: location,
          results_per_page: "50",
          max_days_old: String(Math.max(1, Math.ceil(profile.maximumAgeHours / 24))),
          "content-type": "application/json",
        });
        if (location !== "United States") params.set("distance", ADZUNA_DISTANCE_KM);
        const response = await fetchJson(`https://api.adzuna.com/v1/api/jobs/us/search/1?${params}`);
        const data = response as { results?: AdzunaJob[] };
        for (const raw of data.results ?? []) {
          const job = normalizeAdzunaJob(raw, profile);
          if (job) jobs.set(job.externalJobId, job);
        }
      }
    }
  }
  return persistDiscoveryJobs("Adzuna Discovery", "adzuna-discovery", "https://www.adzuna.com/", "adzuna", [...jobs.values()]);
}

async function syncUsaJobs(profiles: SearchProfile[]) {
  const jobs = new Map<string, FetchedJob>();
  for (const profile of profiles) {
    for (const query of profile.queries) {
      const locations = profile.locations.length ? profile.locations : ["Washington"];
      for (const location of locations) {
        const params = new URLSearchParams({
          Keyword: query,
          LocationName: location,
          ResultsPerPage: "100",
        });
        // Miles; matches the Adzuna radius so one city covers its suburbs.
        if (location !== "Washington") params.set("Radius", "30");
        const response = await fetchJson(`https://data.usajobs.gov/api/search?${params}`, {
          Host: "data.usajobs.gov",
          "User-Agent": process.env.USAJOBS_USER_AGENT!,
          "Authorization-Key": process.env.USAJOBS_API_KEY!,
        });
        const items = (response as { SearchResult?: { SearchResultItems?: UsaJobsItem[] } }).SearchResult?.SearchResultItems;
        for (const raw of items ?? []) {
          const job = normalizeUsaJobsJob(raw, profile);
          if (job) jobs.set(job.externalJobId, job);
        }
      }
    }
  }
  return persistDiscoveryJobs("USAJOBS Discovery", "usajobs-discovery", "https://www.usajobs.gov/", "usajobs", [...jobs.values()]);
}

function getroCollections() {
  const configured = process.env.GETRO_COLLECTIONS?.trim();
  if (!configured) return DEFAULT_GETRO_COLLECTIONS;
  return configured
    .split(",")
    .map((entry) => {
      const [id, ...name] = entry.split(":");
      return { id: id.trim(), name: name.join(":").trim() || `Getro ${id.trim()}` };
    })
    .filter((collection) => /^\d+$/.test(collection.id));
}

/** Seattle-area software roles from one Getro board. */
async function syncGetroCollection(collection: { id: string; name: string }) {
  const jobs = new Map<string, FetchedJob>();
  for (let page = 0; page < GETRO_MAX_PAGES; page += 1) {
    const data = (await postJson(`https://api.getro.com/api/v2/collections/${collection.id}/search/jobs`, {
      hitsPerPage: GETRO_PAGE_SIZE,
      page,
      query: "",
      filters: { searchable_locations: GETRO_LOCATIONS, job_functions: ["Software Engineering"] },
    })) as { results?: { jobs?: GetroJob[]; count?: number } };
    const batch = data.results?.jobs ?? [];
    for (const raw of batch) {
      const job = normalizeGetroJob(raw);
      if (job) jobs.set(job.externalJobId, job);
    }
    if (batch.length < GETRO_PAGE_SIZE || (page + 1) * GETRO_PAGE_SIZE >= (data.results?.count ?? 0)) break;
  }
  const slug = collection.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return persistDiscoveryJobs(`Getro: ${collection.name}`, `getro-${slug}`, `https://api.getro.com/api/v2/collections/${collection.id}`, "getro", [...jobs.values()]);
}

function normalizeGetroJob(raw: GetroJob): FetchedJob | null {
  const title = raw.title?.trim();
  if (raw.id === undefined || !title || !raw.url) return null;
  const locations = (raw.searchable_locations ?? []).filter((location) => location.includes(","));
  if (raw.work_mode === "remote") locations.push("Remote");
  // Search results omit the description; enrichment fills it in later.
  const score = scoreJob(title, locations, [], "");
  return {
    externalJobId: `getro-${raw.id}`,
    employer: raw.organization?.name?.trim() || undefined,
    title,
    location: locations.join("; ") || "Unspecified",
    locations,
    url: raw.url,
    sourcePostedAt: raw.created_at ? new Date(raw.created_at * 1000).toISOString() : undefined,
    score: score.score,
    scoreReasons: score.reasons,
    excludedReason: score.excludedReason,
  };
}

function normalizeAdzunaJob(raw: AdzunaJob, profile: SearchProfile): FetchedJob | null {
  if (!raw.id || !raw.title || !raw.redirect_url) return null;
  const description = raw.description ?? "";
  const location = raw.location?.display_name ?? "United States";
  if (isRejectedByProfile(raw.title, description, location, raw.created, profile)) return null;
  const score = scoreJob(raw.title, [location], [raw.category?.label ?? ""], description);
  return {
    externalJobId: raw.id,
    employer: raw.company?.display_name?.trim() || undefined,
    title: raw.title,
    location,
    department: raw.category?.label,
    url: raw.redirect_url,
    // Adzuna returns a truncated snippet, not the full posting; leaving
    // `description` unset queues enrichment from the posting page.
    descriptionSnippet: description.slice(0, 800),
    sourcePostedAt: raw.created,
    sourceMetadata: raw as Record<string, unknown>,
    score: score.score,
    scoreReasons: score.reasons,
    excludedReason: score.excludedReason ?? (score.score < profile.minimumScore ? "Below search profile threshold" : undefined),
  };
}

function normalizeUsaJobsJob(raw: UsaJobsItem, profile: SearchProfile): FetchedJob | null {
  const item = raw.MatchedObjectDescriptor;
  const id = raw.MatchedObjectId;
  if (!item || !id || !item.PositionTitle || !item.PositionURI) return null;
  const description = [item.UserArea?.Details?.JobSummary, ...(item.UserArea?.Details?.MajorDuties ?? [])]
    .filter(Boolean)
    .join("\n");
  const location = item.PositionLocationDisplay ?? "United States";
  if (isRejectedByProfile(item.PositionTitle, description, location, item.PublicationStartDate, profile)) return null;
  const score = scoreJob(item.PositionTitle, [location], [item.OrganizationName ?? item.DepartmentName ?? ""], description);
  return {
    externalJobId: id,
    employer: item.OrganizationName ?? item.DepartmentName,
    title: item.PositionTitle,
    location,
    department: item.OrganizationName ?? item.DepartmentName,
    url: item.PositionURI,
    description,
    descriptionSnippet: description.slice(0, 800),
    sourcePostedAt: item.PublicationStartDate,
    sourceMetadata: raw as Record<string, unknown>,
    score: score.score,
    scoreReasons: score.reasons,
    excludedReason: score.excludedReason ?? (score.score < profile.minimumScore ? "Below search profile threshold" : undefined),
  };
}

function isRejectedByProfile(
  title: string,
  description: string,
  location: string,
  postedAt: string | undefined,
  profile: SearchProfile
) {
  const text = `${title} ${description}`.toLowerCase();
  if (profile.negativeKeywords.some((keyword) => text.includes(keyword.toLowerCase()))) return true;
  if (profile.remoteOnly && !/remote/i.test(location)) return true;
  const timestamp = postedAt ? Date.parse(postedAt) : Number.NaN;
  return Number.isFinite(timestamp) && Date.now() - timestamp > profile.maximumAgeHours * 3_600_000;
}

function persistDiscoveryJobs(
  company: string,
  sourceKey: string,
  careersUrl: string,
  discoverySource: DiscoverySource,
  jobs: FetchedJob[]
) {
  const monitoredCompany = ensureDiscoveryCompany(company, sourceKey, careersUrl);
  // Search results are never a complete feed: a job missing from today's
  // query results has not closed.
  return storeCompanyJobs(monitoredCompany, jobs, Date.now(), {
    feedComplete: false,
    discoverySource,
  });
}

function ensureDiscoveryCompany(company: string, sourceKey: string, careersUrl: string) {
  const { id } = upsertCompany({
    company,
    careersUrl,
    atsType: "custom",
    sourceCompanyKey: sourceKey,
    priority: 2,
    active: false,
    notes: "Managed discovery source. Jobs carry their hiring employer separately.",
  });
  const monitoredCompany = getCompanyForSync(id);
  if (!monitoredCompany) throw new Error(`Unable to create ${company} source`);
  return monitoredCompany;
}

function feedCompanyIdentity(feed: DiscoveryFeed) {
  const slug = feed.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return {
    company: `${feed.kind === "simplify" ? "Simplify" : "Jobbie"}: ${feed.name}`,
    sourceKey: `${feed.kind}-feed-${slug}`,
  };
}

function feedCareersUrl(feed: DiscoveryFeed) {
  return /^https?:\/\//i.test(feed.location) ? feed.location : "https://github.com/zohaib-md/jobbie";
}

async function readFeed(location: string) {
  if (/^https:\/\//i.test(location)) return fetchJson(location, {}, 60_000);
  const resolved = path.resolve(process.cwd(), location);
  return JSON.parse(await fs.readFile(resolved, "utf8")) as unknown;
}

function validateFeedLocation(location: string) {
  const value = location.trim();
  if (!value) throw new Error("Feed location is required");
  if (/^[a-z]+:\/\//i.test(value) && !/^https:\/\//i.test(value)) {
    throw new Error("Remote feeds must use HTTPS");
  }
}

function recordFeedReport(feedId: number, status: string, report: FeedReport) {
  const now = Date.now();
  getDb()
    .prepare(
      `UPDATE discovery_feeds SET last_synced_at = ?, last_status = ?, last_report_json = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(now, status, JSON.stringify(report), now, feedId);
}

async function fetchJson(url: string, headers: Record<string, string> = {}, timeoutMs = 20_000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { headers: { Accept: "application/json", ...headers }, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
    return (await response.json()) as unknown;
  } finally {
    clearTimeout(timeout);
  }
}

async function postJson(url: string, body: unknown, timeoutMs = 20_000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
    return (await response.json()) as unknown;
  } finally {
    clearTimeout(timeout);
  }
}

function runNodeScript(script: string, args: string[], stdin: string) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), 60_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`jobbie exited with ${code}: ${stderr.slice(0, 500)}`));
    });
    child.stdin.end(stdin);
  });
}

function getSkippedSources(selected: Set<DiscoverySource>) {
  const skipped: string[] = [];
  if (selected.has("adzuna") && (!process.env.ADZUNA_APP_ID || !process.env.ADZUNA_APP_KEY)) {
    skipped.push("Adzuna credentials are not configured");
  }
  if (selected.has("usajobs") && (!process.env.USAJOBS_API_KEY || !process.env.USAJOBS_USER_AGENT)) {
    skipped.push("USAJOBS credentials are not configured");
  }
  return skipped;
}

function parseStrings(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Unknown error";
}
