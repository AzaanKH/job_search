// Search adapters for employers that run their own careers sites: Microsoft
// and Starbucks (an Eightfold JSON API), Google and Apple (results embedded in the search
// page). In each case the company's careers URL is the search itself, so its
// query parameters are the filters and a fetch is never the whole board.
//
// The page formats are undocumented. Parsers return null when the expected
// data block is missing, and the caller fails the sync instead of reporting
// zero jobs.

import { scoreJob } from "@/lib/job-scoring";

/** The subset of the generic job shape these boards fill in. */
export type BoardJob = {
  id: string;
  title: string;
  url: string;
  department: string[];
  locations: string[];
  description: string;
  published_at?: string;
};

export type BigEmployerProvider = "microsoft" | "starbucks" | "google" | "apple";

export type BoardFetch = (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

type FetchOptions = {
  fetchPage: BoardFetch;
  /** Detail requests allowed in one sync (Microsoft and Apple). */
  detailFetchLimit: number;
  /** Pause between requests; Microsoft answers 429 to bursts. */
  pauseMs?: number;
  /**
   * True for a posting whose full description is already stored. It gets no
   * detail request and comes back with an empty description, so the stored
   * one is kept.
   */
  hasStoredDetail?: (id: string) => boolean;
  /** Wait before retrying a throttled request; doubles on each retry. */
  throttleWaitMs?: number;
};

export function detectBigEmployer(careersUrl: string): BigEmployerProvider | null {
  const url = new URL(careersUrl);
  const host = url.hostname.toLowerCase();
  if (host === "apply.careers.microsoft.com") return "microsoft";
  if (host === "apply.starbucks.com") return "starbucks";
  if (host === "jobs.apple.com") return "apple";
  if ((host === "www.google.com" || host === "google.com") && url.pathname.startsWith("/about/careers/applications/jobs")) {
    return "google";
  }
  return null;
}

export function fetchBigEmployerJobs(provider: BigEmployerProvider, careersUrl: string, options: FetchOptions) {
  if (provider === "microsoft" || provider === "starbucks") return fetchEightfoldJobs(EIGHTFOLD_SITES[provider], careersUrl, options);
  if (provider === "google") return fetchGoogleJobs(careersUrl, options);
  return fetchAppleJobs(careersUrl, options);
}

// ---------------------------------------------------------------------------
// Microsoft and Starbucks (Eightfold)

type EightfoldSite = {
  name: string;
  origin: string;
  domain: string;
  /**
   * Added to every role's departments. Starbucks titles its roles
   * "engineer I" with no "software" and often no department, which the
   * scorer would read as a non-engineering role.
   */
  department?: string;
};

const MICROSOFT_ORIGIN = "https://apply.careers.microsoft.com";
const EIGHTFOLD_SITES: Record<"microsoft" | "starbucks", EightfoldSite> = {
  microsoft: { name: "Microsoft", origin: MICROSOFT_ORIGIN, domain: "microsoft.com" },
  starbucks: { name: "Starbucks", origin: "https://apply.starbucks.com", domain: "starbucks.com", department: "Technology" },
};
const MICROSOFT_PAGE_SIZE = 10;
const MICROSOFT_MAX_PAGES = 40;

type MicrosoftPosition = {
  id?: unknown;
  name?: unknown;
  department?: unknown;
  standardizedLocations?: unknown;
  locations?: unknown;
  postedTs?: unknown;
  jobDescription?: unknown;
};

export function parseMicrosoftSearch(body: string): { positions: MicrosoftPosition[]; count: number } | null {
  try {
    const data = (JSON.parse(body) as { data?: { positions?: unknown; count?: unknown } }).data;
    if (!data || !Array.isArray(data.positions)) return null;
    return { positions: data.positions as MicrosoftPosition[], count: typeof data.count === "number" ? data.count : data.positions.length };
  } catch {
    return null;
  }
}

export function microsoftPositionToJob(position: MicrosoftPosition, description = "", origin = MICROSOFT_ORIGIN): BoardJob | null {
  const id = text(position.id);
  const title = text(position.name);
  if (!id || !title) return null;
  const standardized = strings(position.standardizedLocations);
  const posted = typeof position.postedTs === "number" ? new Date(position.postedTs * 1000) : null;
  return {
    id,
    title,
    url: `${origin}/careers/job/${id}`,
    department: [text(position.department)].filter(Boolean),
    locations: standardized.length ? standardized : strings(position.locations),
    description,
    published_at: posted && Number.isFinite(posted.getTime()) ? posted.toISOString() : undefined,
  };
}

async function fetchEightfoldJobs(site: EightfoldSite, careersUrl: string, options: FetchOptions): Promise<BoardJob[]> {
  const params = new URLSearchParams(new URL(careersUrl).search);
  params.set("domain", site.domain);
  if (!params.has("sort_by")) params.set("sort_by", "timestamp");
  const pause = options.pauseMs ?? 1200;
  const positions: MicrosoftPosition[] = [];
  for (let page = 0; page < MICROSOFT_MAX_PAGES; page += 1) {
    if (page > 0) await delay(pause);
    params.set("start", String(page * MICROSOFT_PAGE_SIZE));
    const response = await fetchThrottled(`${site.origin}/api/pcsx/search?${params.toString()}`, options);
    if (!response.ok) throw new Error(`${site.name} careers search failed: ${response.status}`);
    const result = parseMicrosoftSearch(await response.text());
    if (!result) throw new Error(`${site.name} careers search returned an unexpected format`);
    positions.push(...result.positions);
    if (result.positions.length === 0 || positions.length >= result.count) break;
  }

  // The list has no description. Only roles the title does not already rule
  // out are worth a detail request.
  const jobs: BoardJob[] = [];
  let details = 0;
  for (const position of positions) {
    const summary = microsoftPositionToJob(position, "", site.origin);
    if (!summary) continue;
    if (site.department) summary.department.push(site.department);
    let description = "";
    if (
      details < options.detailFetchLimit &&
      !options.hasStoredDetail?.(summary.id) &&
      !scoreJob(summary.title, summary.locations, summary.department, "").excludedReason
    ) {
      details += 1;
      await delay(pause);
      try {
        const response = await fetchThrottled(
          `${site.origin}/api/pcsx/position_details?position_id=${encodeURIComponent(summary.id)}&domain=${site.domain}&hl=en`,
          options
        );
        if (response.ok) {
          const detail = (JSON.parse(await response.text()) as { data?: MicrosoftPosition }).data;
          description = text(detail?.jobDescription);
        }
      } catch {
        // The role is still stored and scored on its title.
      }
    }
    jobs.push({ ...summary, description });
  }
  return jobs;
}

/**
 * Microsoft throttles intermittently even at a slow pace: a 429 usually
 * clears within seconds, so it is retried a few times before failing.
 */
async function fetchThrottled(url: string, options: FetchOptions) {
  const wait = options.throttleWaitMs ?? 4000;
  let response = await options.fetchPage(url);
  for (let attempt = 0; response.status === 429 && attempt < 3; attempt += 1) {
    await delay(wait * 2 ** attempt);
    response = await options.fetchPage(url);
  }
  return response;
}

// ---------------------------------------------------------------------------
// Google

const GOOGLE_RESULTS = "https://www.google.com/about/careers/applications/jobs/results";
const GOOGLE_MAX_PAGES = 15;

/**
 * The results page embeds its data in `AF_initDataCallback` blocks as
 * positional arrays. The jobs block is `[jobs, _, total, pageSize]`, each job
 * starting with its numeric id and title.
 */
export function parseGoogleCareersPage(html: string): { jobs: BoardJob[]; total: number } | null {
  const blocks = html.matchAll(/AF_initDataCallback\(\{key: 'ds:\d+'[\s\S]*?data:([\s\S]*?), sideChannel: \{\}\}\);<\/script>/g);
  for (const block of blocks) {
    let data: unknown;
    try {
      data = JSON.parse(block[1]);
    } catch {
      continue;
    }
    if (!Array.isArray(data) || !Array.isArray(data[0]) || typeof data[2] !== "number") continue;
    const rows = data[0] as unknown[];
    if (rows.some((row) => !Array.isArray(row) || !/^\d{6,}$/.test(text(row[0])) || typeof row[1] !== "string")) continue;
    return { jobs: rows.map((row) => googleRowToJob(row as unknown[])), total: data[2] };
  }
  return null;
}

function googleRowToJob(row: unknown[]): BoardJob {
  const id = text(row[0]);
  const html = (value: unknown) => (Array.isArray(value) ? text(value[1]) : "");
  const published = Array.isArray(row[12]) && typeof row[12][0] === "number" ? new Date(row[12][0] * 1000) : null;
  const responsibilities = html(row[3]);
  return {
    id,
    title: text(row[1]),
    url: `${GOOGLE_RESULTS}/${id}`,
    department: [],
    locations: Array.isArray(row[9]) ? row[9].map((place) => (Array.isArray(place) ? text(place[0]) : "")).filter(Boolean) : [],
    description: [html(row[10]), responsibilities ? `<h3>Responsibilities:</h3>${responsibilities}` : "", html(row[4])]
      .filter(Boolean)
      .join("\n"),
    published_at: published && Number.isFinite(published.getTime()) ? published.toISOString() : undefined,
  };
}

async function fetchGoogleJobs(careersUrl: string, options: FetchOptions): Promise<BoardJob[]> {
  const params = new URLSearchParams(new URL(careersUrl).search);
  const jobs = new Map<string, BoardJob>();
  for (let page = 1; page <= GOOGLE_MAX_PAGES; page += 1) {
    if (page > 1) await delay(options.pauseMs ?? 600);
    params.set("page", String(page));
    const response = await options.fetchPage(`${GOOGLE_RESULTS}/?${params.toString()}`);
    if (!response.ok) throw new Error(`Google careers search failed: ${response.status}`);
    const result = parseGoogleCareersPage(await response.text());
    // A page past the last one has no jobs block; on page 1 that is a format change.
    if (!result) {
      if (page === 1) throw new Error("Google careers page has no job data; its format may have changed");
      break;
    }
    for (const job of result.jobs) jobs.set(job.id, job);
    if (result.jobs.length === 0 || jobs.size >= result.total) break;
  }
  return [...jobs.values()];
}

// ---------------------------------------------------------------------------
// Apple

const APPLE_ORIGIN = "https://jobs.apple.com";
const APPLE_MAX_PAGES = 20;
/** Details pages can take 10 to 20 seconds each, so a sync reads a few and the rest follow on later syncs. */
const APPLE_DETAILS_PER_SYNC = 20;

type AppleResult = {
  positionId?: unknown;
  postingTitle?: unknown;
  transformedPostingTitle?: unknown;
  postDateInGMT?: unknown;
  team?: { teamName?: unknown; teamCode?: unknown };
  locations?: Array<{ name?: unknown; stateProvince?: unknown; countryName?: unknown }>;
};

/** Apple's pages ship their data as a JSON string in `__staticRouterHydrationData`. */
function appleLoaderData(html: string): Record<string, unknown> | null {
  const match = html.match(/__staticRouterHydrationData\s*=\s*JSON\.parse\(("(?:[^"\\]|\\.)*")\)/);
  if (!match) return null;
  try {
    const data = (JSON.parse(JSON.parse(match[1]) as string) as { loaderData?: unknown }).loaderData;
    return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The full posting from a details page. The search list carries only a
 * summary; the experience and degree requirements are here.
 */
export function parseAppleDetailPage(html: string): string | null {
  const details = appleLoaderData(html)?.jobDetails as { jobsData?: Record<string, unknown> } | undefined;
  const job = details?.jobsData;
  if (!job) return null;
  const sections: Array<[string, unknown]> = [
    ["", job.jobSummary],
    ["Description", job.description],
    ["Responsibilities", job.responsibilities],
    ["Minimum qualifications", job.minimumQualifications],
    ["Preferred qualifications", job.preferredQualifications],
  ];
  const body = sections
    .filter(([, value]) => text(value))
    .map(([heading, value]) => (heading ? `${heading}:\n${text(value)}` : text(value)))
    .join("\n\n");
  return body || null;
}

export function parseAppleSearchPage(html: string): { jobs: BoardJob[]; total: number } | null {
  const search = appleLoaderData(html)?.search as { searchResults?: unknown; totalRecords?: unknown } | undefined;
  if (!search || !Array.isArray(search.searchResults)) return null;
  const jobs = (search.searchResults as AppleResult[]).flatMap((result): BoardJob[] => {
    const id = text(result.positionId);
    const title = text(result.postingTitle);
    if (!id || !title) return [];
    const slug = text(result.transformedPostingTitle);
    const team = text(result.team?.teamCode);
    return [
      {
        id,
        title,
        url: `${APPLE_ORIGIN}/en-us/details/${id}${slug ? `/${slug}` : ""}${team ? `?team=${encodeURIComponent(team)}` : ""}`,
        department: [text(result.team?.teamName)].filter(Boolean),
        locations: (result.locations ?? [])
          .map((place) => [place.name, place.stateProvince, place.countryName].map(text).filter(Boolean).join(", "))
          .filter(Boolean),
        // The summary alone would hide the requirements, so the text is left
        // empty until the details page has been read.
        description: "",
        published_at: text(result.postDateInGMT) || undefined,
      },
    ];
  });
  return { jobs, total: typeof search.totalRecords === "number" ? search.totalRecords : jobs.length };
}

async function fetchAppleJobs(careersUrl: string, options: FetchOptions): Promise<BoardJob[]> {
  const source = new URL(careersUrl);
  const params = new URLSearchParams(source.search);
  if (!params.has("sort")) params.set("sort", "newest");
  const jobs = new Map<string, BoardJob>();
  for (let page = 1; page <= APPLE_MAX_PAGES; page += 1) {
    if (page > 1) await delay(options.pauseMs ?? 600);
    params.set("page", String(page));
    const response = await options.fetchPage(`${APPLE_ORIGIN}/en-us/search?${params.toString()}`);
    if (!response.ok) throw new Error(`Apple careers search failed: ${response.status}`);
    const result = parseAppleSearchPage(await response.text());
    if (!result) throw new Error("Apple careers page has no job data; its format may have changed");
    for (const job of result.jobs) jobs.set(job.id, job);
    if (result.jobs.length === 0 || jobs.size >= result.total) break;
  }

  // Only roles the title does not already rule out get a details request.
  let details = 0;
  for (const job of jobs.values()) {
    if (options.hasStoredDetail?.(job.id)) continue;
    if (details >= Math.min(options.detailFetchLimit, APPLE_DETAILS_PER_SYNC)) break;
    if (scoreJob(job.title, job.locations, job.department, "").excludedReason) continue;
    details += 1;
    await delay(options.pauseMs ?? 600);
    try {
      const response = await options.fetchPage(job.url);
      const full = response.ok ? parseAppleDetailPage(await response.text()) : null;
      if (full) job.description = full;
    } catch {
      // The role is stored without text and tried again on the next sync.
    }
  }
  return [...jobs.values()];
}

// ---------------------------------------------------------------------------

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
}

function strings(value: unknown) {
  return Array.isArray(value) ? value.map(text).filter(Boolean) : [];
}

function delay(milliseconds: number) {
  return milliseconds > 0 ? new Promise((resolve) => setTimeout(resolve, milliseconds)) : Promise.resolve();
}
