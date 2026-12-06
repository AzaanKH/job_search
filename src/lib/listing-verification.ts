// Active-listing verification and description enrichment. Both fetch the
// posting page, so they share one request and one classifier.
//
// Only explicit evidence closes a listing (404/410, an expired JobPosting, or
// closed-posting text). Blocked responses (403/429/captcha) and inconclusive
// ones (timeouts, 5xx, unknown pages) are recorded but never close anything.

import { getDb } from "@/lib/db";
import { isWorkdayUrl, WorkdayCoolingDown, workdayCooldownUntil, workdayFetch } from "@/lib/workday-lane";
import { extractJsonLdJobPostings, htmlToText } from "@/lib/job-board-sync";
import {
  applyEnrichedDescription,
  closeSourceJobFromVerification,
  recordSourceVerification,
} from "@/lib/job-store";

export type ListingCheck = {
  result: "open" | "closed" | "blocked" | "inconclusive";
  evidence: string;
  httpStatus?: number;
  description?: string;
  /** Not checked: Workday is cooling down. Nothing about the posting should be recorded. */
  deferred?: true;
};

const CLOSED_TEXT = [
  /no longer (?:accepting applications|available|open|active|being accepted)/i,
  /(?:position|role|job|requisition) (?:has been |is )?(?:filled|closed)\b/i,
  /(?:this )?job (?:posting )?(?:has |is )?(?:expired|closed|no longer exists)/i,
  /job (?:not found|could not be found)/i,
  /the page you are looking for (?:doesn't|does not|no longer) exist/i,
  /posting (?:is )?(?:closed|unavailable)/i,
];
const BLOCKED_TEXT = [
  /captcha/i,
  /are you a robot/i,
  /verify you are human/i,
  /attention required.{0,40}cloudflare/i,
  /access denied/i,
  /enable javascript and cookies to continue/i,
];

const USER_AGENT = "job-search-monitor/0.1 (personal job search; listing verification)";
const MIN_DESCRIPTION_LENGTH = 200;

/** Pure classifier so the rules are testable without the network. */
export function classifyListingResponse(input: {
  status: number;
  body: string;
  requestedUrl: string;
  finalUrl: string;
  now?: number;
}): ListingCheck {
  const { status, body } = input;
  const now = input.now ?? Date.now();
  if (status === 404 || status === 410) {
    return { result: "closed", httpStatus: status, evidence: `HTTP ${status} for ${input.requestedUrl}` };
  }
  const blocked = BLOCKED_TEXT.find((pattern) => pattern.test(body.slice(0, 20_000)));
  if (status === 401 || status === 403 || status === 429 || blocked) {
    return {
      result: "blocked",
      httpStatus: status,
      evidence: blocked ? `HTTP ${status}; page matched ${blocked.source}` : `HTTP ${status}`,
    };
  }
  if (status >= 500 || status < 200 || status >= 300) {
    return { result: "inconclusive", httpStatus: status, evidence: `HTTP ${status}` };
  }

  // Greenhouse redirects closed postings to the board with `?error=true`.
  const redirected = input.finalUrl !== input.requestedUrl;
  if (redirected && /[?&]error=true\b/.test(input.finalUrl)) {
    return { result: "closed", httpStatus: status, evidence: `Redirected to ${input.finalUrl}` };
  }

  const postings = extractJsonLdJobPostings(body) as Array<Record<string, unknown>>;
  const posting = postings[0];
  const validThrough = typeof posting?.validThrough === "string" ? Date.parse(posting.validThrough) : Number.NaN;
  if (Number.isFinite(validThrough) && validThrough < now) {
    return {
      result: "closed",
      httpStatus: status,
      evidence: `JobPosting validThrough ${String(posting?.validThrough)} has passed`,
    };
  }

  const text = htmlToText(body);
  const closedText = CLOSED_TEXT.map((pattern) => pattern.exec(text)).find(Boolean);
  // Closed-posting text only counts when the page lacks a live JobPosting.
  if (closedText && !posting) {
    return {
      result: "closed",
      httpStatus: status,
      evidence: `Page text: "${excerptAround(text, closedText.index ?? 0)}"`,
    };
  }

  const description =
    typeof posting?.description === "string" ? htmlToText(posting.description) : undefined;
  if (posting) {
    return { result: "open", httpStatus: status, evidence: "HTTP 200 with JobPosting structured data", description };
  }
  if (redirected) {
    return {
      result: "inconclusive",
      httpStatus: status,
      evidence: `Redirected to ${input.finalUrl} without posting data`,
    };
  }
  return { result: "open", httpStatus: status, evidence: "HTTP 200; no closure signal on page" };
}

export async function checkListing(url: string, fetchImpl: typeof fetch = fetch): Promise<ListingCheck> {
  // Workday pages render in the browser and sit behind a shared rate limit:
  // read the posting from its JSON API, in the Workday lane.
  const workdayApi = isWorkdayUrl(url) ? workdayPostingApiUrl(url) : null;
  if (workdayApi) return checkWorkdayListing(url, workdayApi);
  try {
    const response = await fetchImpl(url, {
      redirect: "follow",
      headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.text().catch(() => "");
    const finalUrl = response.url || url;
    const check = classifyListingResponse({ status: response.status, body, requestedUrl: url, finalUrl });
    // Pages can lack posting data (client-rendered boards that old Greenhouse
    // links redirect to) or block us (SpaceX's board returns 403), while the
    // ATS API still serves the posting. Embed links only name the board after
    // the redirect, so both URLs are tried. A posting served by the API is live.
    if (check.result !== "closed" && !check.description) {
      const description = await fetchAtsDescriptionFromAny([finalUrl, url], fetchImpl);
      if (description) {
        return check.result === "open"
          ? { ...check, description }
          : { result: "open", httpStatus: response.status, evidence: `ATS API returned the posting (page: ${check.evidence})`, description };
      }
    }
    return check;
  } catch (error) {
    return {
      result: "inconclusive",
      evidence: `Request failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Workday's JSON endpoint for a posting page (`.../en-US/External/job/Seattle-WA/Title_R1`), or null. */
export function workdayPostingApiUrl(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const tenant = url.hostname.match(/^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/i)?.[1];
  const segments = url.pathname.split("/").filter(Boolean);
  const jobIndex = segments.indexOf("job");
  if (!tenant || jobIndex < 1) return null;
  const site = segments[jobIndex - 1];
  if (/^[a-z]{2}-[a-z]{2}$/i.test(site)) return null;
  return `${url.origin}/wday/cxs/${tenant}/${site}/${segments.slice(jobIndex).join("/")}`;
}

async function checkWorkdayListing(url: string, apiUrl: string): Promise<ListingCheck> {
  const cooling = workdayCooldownUntil();
  if (cooling) return { result: "inconclusive", evidence: new WorkdayCoolingDown(cooling).message, deferred: true };
  try {
    const response = await workdayFetch(apiUrl);
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return classifyListingResponse({ status: response.status, body: "", requestedUrl: url, finalUrl: url });
    }
    const data = (await response.json()) as { jobPostingInfo?: { title?: string; jobDescription?: string } };
    const posting = data.jobPostingInfo;
    if (!posting?.title) {
      return { result: "inconclusive", httpStatus: response.status, evidence: "Workday API returned no posting" };
    }
    const description = posting.jobDescription ? htmlToText(posting.jobDescription) : undefined;
    return { result: "open", httpStatus: response.status, evidence: "Workday API returned the posting", description };
  } catch (error) {
    if (error instanceof WorkdayCoolingDown) return { result: "inconclusive", evidence: error.message, deferred: true };
    return { result: "inconclusive", evidence: `Request failed: ${errorText(error)}` };
  }
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function fetchAtsDescriptionFromAny(urls: string[], fetchImpl: typeof fetch) {
  const apiUrls = [...new Set(urls.map(atsApiUrl).filter((apiUrl): apiUrl is string => !!apiUrl))];
  for (const apiUrl of apiUrls) {
    const description = await fetchAtsDescription(apiUrl, fetchImpl).catch(() => undefined);
    if (description) return description;
  }
  return undefined;
}

/** Public ATS API URL for a posting page that renders client-side, if known. */
export function atsApiUrl(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (/(^|\.)lever\.co$/.test(url.hostname) && segments.length >= 2) {
    return `https://api.lever.co/v0/postings/${segments[0]}/${segments[1]}`;
  }
  if (!/(^|\.)greenhouse\.io$/.test(url.hostname)) return null;
  // `/embed/job_app?for=<board>&token=<id>`: the board is only known after
  // the redirect fills in `for`.
  if (segments[0] === "embed") {
    const board = url.searchParams.get("for");
    const id = url.searchParams.get("token");
    return board && id && /^\d+$/.test(id) ? greenhouseApi(board, id) : null;
  }
  const jobsIndex = segments.indexOf("jobs");
  const board = jobsIndex > 0 ? segments[0] : undefined;
  const id = jobsIndex > 0 ? segments[jobsIndex + 1] : undefined;
  return board && id && /^\d+$/.test(id) ? greenhouseApi(board, id) : null;
}

function greenhouseApi(board: string, id: string) {
  return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${id}`;
}

async function fetchAtsDescription(apiUrl: string, fetchImpl: typeof fetch) {
  const response = await fetchImpl(apiUrl, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) return undefined;
  const data = (await response.json()) as { content?: string; descriptionPlain?: string; description?: string; lists?: Array<{ text?: string; content?: string }> };
  const html = data.content ?? data.description ?? "";
  const lists = (data.lists ?? []).map((list) => `${list.text ?? ""}\n${htmlToText(list.content ?? "")}`).join("\n");
  const text = [data.descriptionPlain ?? htmlToText(decodeEntities(html)), lists].filter(Boolean).join("\n").trim();
  return text || undefined;
}

/**
 * Processes due enrichment rows. Each fetch also verifies the listing, so a
 * closed posting found during enrichment is closed with evidence.
 */
/** Lets SQL pick rows with the same hostname test the Workday lane uses. */
function registerIsWorkdayUrl(database: ReturnType<typeof getDb>) {
  database.function("is_workday_url", { deterministic: true }, (url: unknown) =>
    typeof url === "string" && isWorkdayUrl(url) ? 1 : 0
  );
}

export async function runDescriptionEnrichment(
  options: { limit?: number; fetchImpl?: typeof fetch } = {}
) {
  const database = getDb();
  const now = Date.now();
  // During a Workday cooldown its postings would only be deferred: leave their slots to other sites.
  const skipWorkday = workdayCooldownUntil(now) ? 1 : 0;
  registerIsWorkdayUrl(database);
  const rows = database
    .prepare(
      `SELECT q.id, q.monitored_job_id, q.url, q.attempts
       FROM description_enrichment_queue q
       INNER JOIN monitored_jobs j ON j.id = q.monitored_job_id
       LEFT JOIN canonical_jobs c ON c.id = j.canonical_job_id
       WHERE q.status = 'pending' AND q.next_attempt_at <= ? AND j.closed_at IS NULL
         AND j.excluded_reason IS NULL
         AND (? = 0 OR is_workday_url(q.url) = 0)
       ORDER BY CASE c.eligibility_status WHEN 'ineligible' THEN 1 ELSE 0 END,
                j.score DESC, q.id
       LIMIT ?`
    )
    .all(now, skipWorkday, Math.max(1, Math.min(200, options.limit ?? 40))) as Array<{
      id: number;
      monitored_job_id: number;
      url: string;
      attempts: number;
    }>;
  const summary = { processed: 0, enriched: 0, closed: 0, blocked: 0, inconclusive: 0, failed: 0 };
  const update = database.prepare(
    `UPDATE description_enrichment_queue
     SET status = ?, attempts = attempts + 1, next_attempt_at = ?, last_error = ?, updated_at = ?
     WHERE id = ?`
  );

  for (const row of rows) {
    summary.processed += 1;
    const check = await checkListing(row.url, options.fetchImpl);
    // A Workday cooldown sent no request: keep the row's attempts and schedule.
    if (check.deferred) {
      summary.inconclusive += 1;
      continue;
    }
    const at = Date.now();
    if (check.result === "closed") {
      closeSourceJobFromVerification(row.monitored_job_id, { evidence: check.evidence, httpStatus: check.httpStatus }, at);
      update.run("skipped", 0, `Closed: ${check.evidence}`, at, row.id);
      summary.closed += 1;
      continue;
    }
    if (check.result === "open" && check.description && check.description.length >= MIN_DESCRIPTION_LENGTH) {
      applyEnrichedDescription(row.monitored_job_id, check.description, at);
      recordSourceVerification(row.monitored_job_id, { result: "open", evidence: check.evidence, httpStatus: check.httpStatus }, at);
      update.run("done", 0, null, at, row.id);
      summary.enriched += 1;
      continue;
    }
    if (check.result !== "open") {
      recordSourceVerification(row.monitored_job_id, { result: check.result, evidence: check.evidence, httpStatus: check.httpStatus }, at);
    }
    const attempts = row.attempts + 1;
    const exhausted = attempts >= 4;
    update.run(
      exhausted ? "failed" : "pending",
      at + 6 * 3_600_000 * 2 ** Math.min(attempts, 4),
      check.result === "open" ? "No machine-readable description on page" : check.evidence,
      at,
      row.id
    );
    if (check.result === "blocked") summary.blocked += 1;
    else if (check.result === "inconclusive") summary.inconclusive += 1;
    else summary.failed += 1;
  }
  return summary;
}

/**
 * Rechecks open canonical jobs that matter (recommended or queued) whose
 * last verification is older than `maxAgeHours`.
 */
export async function verifyPriorityListings(
  options: { limit?: number; maxAgeHours?: number; canonicalJobIds?: number[]; fetchImpl?: typeof fetch } = {}
) {
  const database = getDb();
  const cutoff = Date.now() - (options.maxAgeHours ?? 24) * 3_600_000;
  const limit = Math.max(1, Math.min(200, options.limit ?? 25));
  const skipWorkday = workdayCooldownUntil() ? 1 : 0;
  registerIsWorkdayUrl(database);
  const rows = options.canonicalJobIds?.length
    ? (database
        .prepare(
          `SELECT j.id, j.url FROM canonical_jobs c
           INNER JOIN monitored_jobs j ON j.id = c.primary_source_job_id
           WHERE c.id IN (${options.canonicalJobIds.map(() => "?").join(", ")})`
        )
        .all(...options.canonicalJobIds) as Array<{ id: number; url: string }>)
    : (database
        .prepare(
          `SELECT j.id, j.url FROM canonical_jobs c
           INNER JOIN monitored_jobs j ON j.id = c.primary_source_job_id
           WHERE c.merged_into_id IS NULL AND c.availability = 'open'
             AND c.eligibility_status <> 'ineligible'
             AND (EXISTS (SELECT 1 FROM job_recommendations r WHERE r.canonical_job_id = c.id AND r.status = 'active')
                  OR EXISTS (SELECT 1 FROM daily_queue_items q WHERE q.canonical_job_id = c.id AND q.state = 'queued'))
             AND COALESCE(c.verified_at, 0) < ?
             AND (? = 0 OR is_workday_url(j.url) = 0)
           ORDER BY c.score DESC LIMIT ?`
        )
        .all(cutoff, skipWorkday, limit) as Array<{ id: number; url: string }>);

  const results: Array<{ monitoredJobId: number } & ListingCheck> = [];
  for (const row of rows) {
    const check = await checkListing(row.url, options.fetchImpl);
    if (check.result === "closed") {
      closeSourceJobFromVerification(row.id, { evidence: check.evidence, httpStatus: check.httpStatus });
    } else if (!check.deferred) {
      recordSourceVerification(row.id, { result: check.result, evidence: check.evidence, httpStatus: check.httpStatus });
    }
    results.push({ monitoredJobId: row.id, ...check, description: undefined });
  }
  return results;
}

function excerptAround(text: string, index: number) {
  return text.slice(Math.max(0, index - 40), index + 120).replace(/\s+/g, " ").trim();
}

function decodeEntities(value: string) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}
