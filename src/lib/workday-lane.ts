// Every request to Workday (*.myworkdayjobs.com) goes through this lane.
//
// Workday serves its tenants from numbered server groups ("wd5" in
// acme.wd5.myworkdayjobs.com), and refuses requests by group: one can answer
// normally while another turns every request away. The lane sends one request
// at a time with a gap between them. When a group answers with a rate limit
// or a challenge, further requests to that group fail at once, without
// touching the network, until a pause stored in the database has passed; the
// other groups carry on. Each refusal in a row doubles the pause, so a group
// that keeps refusing is asked less and less often.

import { getDb } from "@/lib/db";

export const WORKDAY_USER_AGENT = "job-search-monitor/1.0";
const COOLDOWN_PREFIX = "workday:cooldown:";
/** How long a server group is left alone after its first refusal. */
export const WORKDAY_COOLDOWN_MS = 2 * 60 * 60 * 1000;
/** Longest pause this app chooses itself; a longer Retry-After is still honored. */
export const MAX_WORKDAY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20_000;

export type WorkdayCooldown = {
  /** Server group, e.g. "wd5". */
  pod: string;
  until: number;
  /** Refusals in a row, this one included. */
  refusals: number;
  /** What the last refusal said, e.g. "HTTP 429, Retry-After 120". */
  response: string;
};

/** Thrown when Workday refuses a request, or instead of sending one while its server group is paused. */
export class WorkdayCoolingDown extends Error {
  readonly until: number;
  constructor(cooldown: WorkdayCooldown) {
    super(
      `Workday (${cooldown.pod}) asked us to slow down; paused until ${new Date(cooldown.until).toLocaleString()} (${cooldown.response})`
    );
    this.name = "WorkdayCoolingDown";
    this.until = cooldown.until;
  }
}

/** The server group a Workday URL belongs to, or null for any other URL. */
export function workdayPod(url: string): string | null {
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!hostname.endsWith(".myworkdayjobs.com")) return null;
  return hostname.match(/\.(wd\d+)\.myworkdayjobs\.com$/)?.[1] ?? "other";
}

export function isWorkdayUrl(url: string) {
  return workdayPod(url) !== null;
}

/** The last refusal of a server group, whether or not its pause is over. */
function lastRefusal(pod: string): WorkdayCooldown | null {
  const row = getDb().prepare("SELECT value FROM app_metadata WHERE key = ?").get(COOLDOWN_PREFIX + pod) as
    | { value: string }
    | undefined;
  return row ? parseCooldown(pod, row.value) : null;
}

function parseCooldown(pod: string, value: string): WorkdayCooldown | null {
  try {
    const stored = JSON.parse(value) as Partial<WorkdayCooldown>;
    if (typeof stored.until !== "number") return null;
    return { pod, until: stored.until, refusals: stored.refusals ?? 1, response: stored.response ?? "no details" };
  } catch {
    return null;
  }
}

/** The pause covering this URL, or null when it may be requested. */
export function workdayCooldown(url: string, now = Date.now()): WorkdayCooldown | null {
  const pod = workdayPod(url);
  const refusal = pod ? lastRefusal(pod) : null;
  return refusal && refusal.until > now ? refusal : null;
}

/** Every server group paused right now. */
export function listWorkdayCooldowns(now = Date.now()): WorkdayCooldown[] {
  const rows = getDb()
    .prepare("SELECT key, value FROM app_metadata WHERE key LIKE ? ORDER BY key")
    .all(`${COOLDOWN_PREFIX}%`) as Array<{ key: string; value: string }>;
  return rows
    .map((row) => parseCooldown(row.key.slice(COOLDOWN_PREFIX.length), row.value))
    .filter((cooldown): cooldown is WorkdayCooldown => cooldown !== null && cooldown.until > now);
}

function startCooldown(pod: string, response: Response, now: number): WorkdayCooldown {
  const refusals = (lastRefusal(pod)?.refusals ?? 0) + 1;
  const pause = Math.min(WORKDAY_COOLDOWN_MS * 2 ** Math.min(refusals - 1, 10), MAX_WORKDAY_COOLDOWN_MS);
  const retryAfter = response.headers.get("retry-after");
  const cooldown = {
    pod,
    until: Math.max(now + pause, retryAfterTime(retryAfter, now) ?? 0),
    refusals,
    response: [
      `HTTP ${response.status}`,
      response.headers.get("cf-mitigated") === "challenge" ? "Cloudflare challenge" : "",
      retryAfter ? `Retry-After ${retryAfter}` : "",
    ]
      .filter(Boolean)
      .join(", "),
  };
  getDb()
    .prepare(
      `INSERT INTO app_metadata (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(COOLDOWN_PREFIX + pod, JSON.stringify(cooldown), now);
  return cooldown;
}

/** Retry-After is a number of seconds or an HTTP date. */
function retryAfterTime(value: string | null, now: number) {
  if (!value) return undefined;
  const seconds = Number(value);
  const at = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

/** Ends every pause early (tests, or after checking by hand that Workday answers). */
export function clearWorkdayCooldowns() {
  getDb().prepare("DELETE FROM app_metadata WHERE key LIKE ?").run(`${COOLDOWN_PREFIX}%`);
}

// Spacing between requests: a base gap plus up to half of it again at random,
// so requests do not arrive in fixed-interval bursts. Tests set it to 0.
function requestGapMs() {
  const configured = Number(process.env.WORKDAY_REQUEST_GAP_MS);
  return Number.isFinite(configured) && configured >= 0 ? configured : 1200;
}

let tail: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

/**
 * Sends one Workday request in turn. Rate limits (429) and Cloudflare
 * challenges pause the server group and throw WorkdayCoolingDown; other
 * statuses are returned for the caller to judge. A 5xx or network error is
 * retried once.
 */
export function workdayFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const run = tail.then(() => sendInTurn(url, init));
  // A failure must not stop the requests queued behind it.
  tail = run.catch(() => undefined);
  return run;
}

async function sendInTurn(url: string, init: RequestInit) {
  const pod = workdayPod(url);
  if (!pod) throw new Error(`Not a Workday URL: ${url}`);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const cooling = workdayCooldown(url);
    if (cooling) throw new WorkdayCoolingDown(cooling);
    const gap = requestGapMs();
    const wait = lastRequestAt + gap + Math.random() * (gap / 2) - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));

    const headers = new Headers(init.headers);
    headers.set("User-Agent", WORKDAY_USER_AGENT);
    if (!headers.has("Accept")) headers.set("Accept", "application/json");
    let response: Response;
    try {
      response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      if (attempt === 1) throw error;
      continue;
    } finally {
      lastRequestAt = Date.now();
    }

    if (response.status === 429 || response.headers.get("cf-mitigated") === "challenge") {
      await response.body?.cancel().catch(() => undefined);
      throw new WorkdayCoolingDown(startCooldown(pod, response, Date.now()));
    }
    // Answered: the next refusal starts from the shortest pause again.
    if (lastRefusal(pod)) getDb().prepare("DELETE FROM app_metadata WHERE key = ?").run(COOLDOWN_PREFIX + pod);
    if (response.status >= 500 && attempt === 0) {
      await response.body?.cancel().catch(() => undefined);
      continue;
    }
    return response;
  }
  throw new Error("Workday request failed");
}
