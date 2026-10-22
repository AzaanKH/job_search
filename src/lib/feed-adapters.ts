// Adapters for listing feeds that are not employer ATS boards. Each adapter
// validates records individually: malformed records are reported with their
// index and reason instead of failing the import, and the original record is
// preserved as source metadata for provenance.

import { createHash } from "node:crypto";
import { normalizeTerm } from "@/lib/candidate-profile";
import { scoreJob } from "@/lib/job-scoring";
import type { FetchedJob } from "@/lib/types";

export type FeedIssue = { index: number; id?: string; reason: string };

export type FeedParseResult = {
  jobs: FetchedJob[];
  issues: FeedIssue[];
  /** Valid records intentionally not imported (season filter, hidden, ...). */
  skipped: Record<string, number>;
  total: number;
};

/** Simplify `listings.json` record (SimplifyJobs CONTRIBUTING.md schema). */
export type SimplifyListing = {
  id: string;
  company_name: string;
  company_url?: string;
  title: string;
  url: string;
  locations: string[];
  terms?: string[];
  active: boolean;
  is_visible?: boolean;
  date_posted?: number;
  date_updated?: number;
  source?: string;
  category?: string;
  sponsorship?: string;
  degrees?: string[];
};

export function parseSimplifyListings(
  input: unknown,
  options: { seasons?: string[] } = {}
): FeedParseResult {
  const issues: FeedIssue[] = [];
  const skipped: Record<string, number> = {};
  const jobs: FetchedJob[] = [];
  if (!Array.isArray(input)) {
    return { jobs, issues: [{ index: -1, reason: "Feed is not a JSON array of listings" }], skipped, total: 0 };
  }

  const seasons = new Set((options.seasons ?? []).map(normalizeTerm).filter(Boolean) as string[]);
  const seen = new Set<string>();
  input.forEach((raw, index) => {
    const problem = validateSimplifyListing(raw);
    const id = raw && typeof raw === "object" && typeof (raw as { id?: unknown }).id === "string"
      ? (raw as { id: string }).id
      : undefined;
    if (problem) {
      issues.push({ index, id, reason: problem });
      return;
    }
    const listing = raw as SimplifyListing;
    if (seen.has(listing.id)) {
      issues.push({ index, id: listing.id, reason: "Duplicate listing id in feed" });
      return;
    }
    seen.add(listing.id);

    if (listing.is_visible === false) {
      skipped.hidden = (skipped.hidden ?? 0) + 1;
      return;
    }
    const terms = (listing.terms ?? []).map(normalizeTerm).filter(Boolean) as string[];
    if (seasons.size > 0 && !terms.some((term) => seasons.has(term))) {
      skipped.outOfSeason = (skipped.outOfSeason ?? 0) + 1;
      return;
    }

    const locations = listing.locations.map((location) => location.trim()).filter(Boolean);
    const department = listing.category?.trim() || undefined;
    const score = scoreJob(listing.title, locations, department ? [department] : [], "");
    jobs.push({
      externalJobId: listing.id,
      employer: listing.company_name.trim(),
      title: listing.title.trim(),
      location: locations[0] ?? "Unspecified",
      locations,
      department,
      departments: department ? [department] : undefined,
      url: listing.url.trim(),
      sourcePostedAt: unixToIso(listing.date_posted),
      sourceUpdatedAt: unixToIso(listing.date_updated),
      seasons: terms,
      sourceActive: listing.active,
      sourceMetadata: listing as unknown as Record<string, unknown>,
      score: score.score,
      scoreReasons: score.reasons,
      excludedReason: score.excludedReason,
    });
  });

  return { jobs, issues, skipped, total: input.length };
}

function validateSimplifyListing(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "Record is not an object";
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id.trim()) return "Missing id";
  if (typeof record.company_name !== "string" || !record.company_name.trim()) return "Missing company_name";
  if (typeof record.title !== "string" || !record.title.trim()) return "Missing title";
  if (typeof record.url !== "string" || !isHttpUrl(record.url)) return "Missing or invalid url";
  if (!Array.isArray(record.locations) || record.locations.some((value) => typeof value !== "string")) {
    return "locations must be an array of strings";
  }
  if (record.terms !== undefined && (!Array.isArray(record.terms) || record.terms.some((value) => typeof value !== "string"))) {
    return "terms must be an array of strings";
  }
  if (typeof record.active !== "boolean") return "active must be a boolean";
  for (const field of ["date_posted", "date_updated"] as const) {
    if (record[field] !== undefined && (typeof record[field] !== "number" || !Number.isFinite(record[field]))) {
      return `${field} must be a Unix timestamp`;
    }
  }
  return null;
}

/**
 * Jobbie-compatible listing. Jobbie's `discover search` ranks listings that
 * were supplied to it; it does not fetch jobs. Its output drops fields such
 * as locations, so results are merged back onto the original listing.
 */
export type JobbieListing = {
  company: string;
  role: string;
  url: string;
  jobId?: string;
  location?: string;
  locations?: string[];
  seniority?: string;
  workMode?: string;
  postingStatus?: string;
  eligibility?: string;
  mustHaveRequirements?: string[];
  description?: string;
  terms?: string[];
  postedAt?: string;
  // Assessment fields from `jobbie discover search`.
  gate?: string;
  score?: number | null;
  reasons?: string[];
  autoEligible?: boolean;
};

export function parseJobbieListings(input: unknown): FeedParseResult {
  const issues: FeedIssue[] = [];
  const jobs: FetchedJob[] = [];
  const records = extractJobbieRecords(input);
  if (!records) {
    return {
      jobs,
      issues: [{ index: -1, reason: "Expected an array, {listings: [...]}, or {results: [...]}" }],
      skipped: {},
      total: 0,
    };
  }

  const seen = new Set<string>();
  records.forEach((raw, index) => {
    const problem = validateJobbieListing(raw);
    if (problem) {
      issues.push({ index, reason: problem });
      return;
    }
    const listing = raw as JobbieListing;
    const externalJobId = listing.jobId?.trim() || `url-${createHash("sha256").update(listing.url.trim()).digest("hex").slice(0, 24)}`;
    if (seen.has(externalJobId)) {
      issues.push({ index, id: externalJobId, reason: "Duplicate listing in input" });
      return;
    }
    seen.add(externalJobId);

    const locations = listing.locations?.length
      ? listing.locations
      : listing.location
        ? [listing.location]
        : listing.workMode?.toLowerCase() === "remote"
          ? ["Remote"]
          : [];
    const description = [listing.description, ...(listing.mustHaveRequirements ?? [])].filter(Boolean).join("\n");
    const score = scoreJob(listing.role, locations, [], description);
    jobs.push({
      externalJobId,
      employer: listing.company.trim(),
      title: listing.role.trim(),
      location: locations[0] ?? "Unspecified",
      locations,
      url: listing.url.trim(),
      description: listing.description ? description : undefined,
      descriptionSnippet: description ? description.slice(0, 800) : undefined,
      descriptionHash: listing.description
        ? createHash("sha256").update(description).digest("hex")
        : undefined,
      sourcePostedAt: listing.postedAt,
      seasons: listing.terms,
      sourceActive: listing.postingStatus?.toLowerCase() === "closed" ? false : undefined,
      sourceMetadata: listing as unknown as Record<string, unknown>,
      score: score.score,
      scoreReasons: [...score.reasons, ...jobbieAssessmentReasons(listing)],
      excludedReason: score.excludedReason,
    });
  });

  return { jobs, issues, skipped: {}, total: records.length };
}

/**
 * Merges `jobbie discover search` results onto the listings that were sent
 * so the original metadata (locations, description, terms) survives.
 */
export function mergeJobbieResults(listings: JobbieListing[], output: unknown): JobbieListing[] {
  const results = extractJobbieRecords(output) ?? [];
  const byKey = new Map<string, Record<string, unknown>>();
  for (const result of results) {
    if (!result || typeof result !== "object") continue;
    const record = result as Record<string, unknown>;
    if (typeof record.jobId === "string") byKey.set(`id:${record.jobId}`, record);
    if (typeof record.url === "string") byKey.set(`url:${record.url}`, record);
  }
  return listings.map((listing) => {
    const result = (listing.jobId && byKey.get(`id:${listing.jobId}`)) || byKey.get(`url:${listing.url}`);
    if (!result) return listing;
    return {
      ...listing,
      gate: typeof result.gate === "string" ? result.gate : undefined,
      score: typeof result.score === "number" ? result.score : null,
      reasons: Array.isArray(result.reasons) ? result.reasons.map(String) : undefined,
      autoEligible: result.autoEligible === true,
    };
  });
}

function jobbieAssessmentReasons(listing: JobbieListing) {
  if (listing.gate === undefined && listing.score === undefined) return [];
  // Jobbie returns a null score when no profile is onboarded; that is "not
  // assessed", never a low score.
  if (listing.score === null || listing.score === undefined) {
    return [`Jobbie: not scored (gate ${listing.gate ?? "unknown"})`];
  }
  return [`Jobbie: gate ${listing.gate ?? "unknown"}, score ${listing.score}`];
}

function extractJobbieRecords(input: unknown): unknown[] | null {
  if (Array.isArray(input)) return input;
  if (input && typeof input === "object") {
    const record = input as Record<string, unknown>;
    if (Array.isArray(record.listings)) return record.listings;
    if (Array.isArray(record.results)) return record.results;
  }
  return null;
}

function validateJobbieListing(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "Record is not an object";
  const record = raw as Record<string, unknown>;
  if (typeof record.company !== "string" || !record.company.trim()) return "Missing company";
  if (typeof record.role !== "string" || !record.role.trim()) return "Missing role";
  if (typeof record.url !== "string" || !isHttpUrl(record.url)) return "Missing or invalid url";
  if (record.locations !== undefined && (!Array.isArray(record.locations) || record.locations.some((value) => typeof value !== "string"))) {
    return "locations must be an array of strings";
  }
  if (record.score !== undefined && record.score !== null && typeof record.score !== "number") {
    return "score must be a number or null";
  }
  return null;
}

function isHttpUrl(value: string) {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function unixToIso(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return undefined;
  return new Date(value * 1000).toISOString();
}
