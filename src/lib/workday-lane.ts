// Every request to Workday (*.myworkdayjobs.com) goes through this lane.
//
// Workday's Cloudflare front limits by client IP across all tenants, so
// twenty employers' boards share one budget. The lane sends one request at a
// time with a gap between them. When Workday answers with a rate limit or a
// challenge it stops: further requests fail at once, without touching the
// network, until a cooldown stored in the database has passed. The next
// scheduled run sees that cooldown too, instead of retrying into the block
// (which only extends it).

import { getDb } from "@/lib/db";

export const WORKDAY_USER_AGENT = "job-search-monitor/1.0";
const COOLDOWN_KEY = "workday:cooldown_until";
/** How long Workday is left alone after a rate limit or challenge. */
export const WORKDAY_COOLDOWN_MS = 2 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20_000;

/** Thrown instead of sending a request while Workday is cooling down. */
export class WorkdayCoolingDown extends Error {
  constructor(readonly until: number) {
    super(`Workday asked us to slow down; paused until ${new Date(until).toLocaleString()}`);
    this.name = "WorkdayCoolingDown";
  }
}

export function isWorkdayUrl(url: string) {
  try {
    return /\.myworkdayjobs\.com$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** When the current cooldown ends, or null when Workday may be called. */
export function workdayCooldownUntil(now = Date.now()): number | null {
  const row = getDb().prepare("SELECT value FROM app_metadata WHERE key = ?").get(COOLDOWN_KEY) as
    | { value: string }
    | undefined;
  const until = row ? Number(row.value) : 0;
  return until > now ? until : null;
}

function startCooldown(now: number) {
  const until = now + WORKDAY_COOLDOWN_MS;
  getDb()
    .prepare(
      `INSERT INTO app_metadata (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(COOLDOWN_KEY, String(until), now);
  return until;
}

/** Ends a cooldown early (tests, or after checking by hand that Workday answers). */
export function clearWorkdayCooldown() {
  getDb().prepare("DELETE FROM app_metadata WHERE key = ?").run(COOLDOWN_KEY);
}

// Spacing between requests: a base gap plus up to half of it again at random,
// so the timing does not look like a fixed-interval bot. Tests set it to 0.
function requestGapMs() {
  const configured = Number(process.env.WORKDAY_REQUEST_GAP_MS);
  return Number.isFinite(configured) && configured >= 0 ? configured : 1200;
}

let tail: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

/**
 * Sends one Workday request in turn. Rate limits (429) and Cloudflare
 * challenges start the cooldown and throw WorkdayCoolingDown; other statuses
 * are returned for the caller to judge. A 5xx or network error is retried once.
 */
export function workdayFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const run = tail.then(() => sendInTurn(url, init));
  // A failure must not stop the requests queued behind it.
  tail = run.catch(() => undefined);
  return run;
}

async function sendInTurn(url: string, init: RequestInit) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const cooling = workdayCooldownUntil();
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
      throw new WorkdayCoolingDown(startCooldown(Date.now()));
    }
    if (response.status >= 500 && attempt === 0) {
      await response.body?.cancel().catch(() => undefined);
      continue;
    }
    return response;
  }
  throw new Error("Workday request failed");
}
