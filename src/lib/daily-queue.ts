// Daily top-match queue. A queue is persisted per (date, timezone, profile
// version): generating it again returns the stored selection, with live
// state (applied, dismissed, closed) overlaid. Handled roles free their slot
// in the visible window, which is refilled from the next-best candidates
// (including roles synced since morning) until no candidate is left.
// Notification state is kept on queue items and never changes application
// state.

import { getCandidateProfile } from "@/lib/candidate-profile";
import { getDb } from "@/lib/db";
import { RECOMMENDATION_SCORE_THRESHOLD } from "@/lib/job-scoring";
import { isTargetedRoleType } from "@/lib/job-evaluation";
import { setJobStatus, type ApplicationContext } from "@/lib/job-store";
import { verifyPriorityListings } from "@/lib/listing-verification";
import type { DismissReason } from "@/lib/dismiss-reasons";

export const DEFAULT_QUEUE_SIZE = 10;
/** Below this, a role is a weak fit or stale enough that an empty slot is better. */
export const MIN_QUEUE_RANK_SCORE = 30;
export const DEFAULT_QUEUE_TIMEZONE = "America/Los_Angeles";
const DAY_MS = 86_400_000;

export type QueueOptions = {
  date?: string;
  timezone?: string;
  size?: number;
  /** Include jobs whose eligibility is unknown (ranked below eligible ones). */
  includeUnknownEligibility?: boolean;
  now?: number;
};

export type RankComponents = {
  fit: number;
  postingFreshness: number;
  verificationFreshness: number;
  deadline: number;
  eligibility: number;
  /** Explicit intern/new-grad/early-career signal; older stored items lack it. */
  careerLevel?: number;
};

export type QueueItem = {
  id: number;
  rank: number;
  rankScore: number;
  canonicalJobId: number;
  employer: string;
  title: string;
  location: string;
  url: string;
  primarySourceJobId: number;
  state: "queued" | "applied" | "dismissed" | "deferred" | "clarification" | "removed";
  liveState: "available" | "applied" | "dismissed" | "closed";
  eligibilityStatus: string;
  verificationState: string;
  verifiedAt?: number;
  /** Original posting date reported by the board, when known. */
  postedAt?: string;
  /** Board's last-modified time for the primary posting, when reported. */
  updatedAt?: string;
  firstSeenAt: number;
  components: RankComponents;
  explanation: string;
  notifiedAt?: number;
  clarificationNote?: string;
  /** Posting details for the reader view. */
  score: number;
  scoreReasons: string[];
  eligibilityFindings: Array<{ rule: string; status: string; reason: string; evidence?: string }>;
  description: string;
  department?: string;
  sourceCount: number;
  /** Every listed place, for the home-area filter. */
  locations: string[];
};

export type DailyQueue = {
  id: number;
  date: string;
  timezone: string;
  profileVersion: string;
  size: number;
  createdAt: number;
  items: QueueItem[];
};

type CandidateRow = {
  id: number;
  employer: string;
  title: string;
  location: string;
  score: number;
  score_reasons_json: string;
  excluded_reason: string | null;
  role_type: string | null;
  eligibility_status: string;
  eligibility_json: string | null;
  verification_state: string;
  verified_at: number | null;
  source_posted_at: string | null;
  first_seen_at: number;
  deadline_at: number | null;
  primary_source_job_id: number;
};

export function queueDateFor(now: number, timezone: string) {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now));
}

export function getOrCreateDailyQueue(options: QueueOptions = {}): DailyQueue {
  const database = getDb();
  const now = options.now ?? Date.now();
  const timezone = validateTimezone(options.timezone ?? (process.env.QUEUE_TIMEZONE?.trim() || DEFAULT_QUEUE_TIMEZONE));
  const date = options.date ?? queueDateFor(now, timezone);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("date must use YYYY-MM-DD");
  const configuredSize = process.env.QUEUE_SIZE?.trim();
  const requestedSize = options.size ?? (configuredSize ? Number(configuredSize) : DEFAULT_QUEUE_SIZE);
  if (!Number.isFinite(requestedSize)) throw new Error("Queue size must be a finite number");
  const size = Math.max(1, Math.min(50, Math.floor(requestedSize)));

  const run = database.transaction(() => {
    const profile = getCandidateProfile(database);
    const existing = database
      .prepare("SELECT id FROM daily_queues WHERE queue_date = ? AND timezone = ? AND profile_version = ?")
      .get(date, timezone, profile.version) as { id: number } | undefined;
    const queueId =
      existing?.id ??
      Number(
        database
          .prepare(
            `INSERT INTO daily_queues (created_at, queue_date, timezone, profile_version, size)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(now, date, timezone, profile.version, size).lastInsertRowid
      );
    topUpQueue(database, queueId, {
      date,
      now,
      includeUnknown: options.includeUnknownEligibility === true,
      isTargeted: (roleType) => isTargetedRoleType(roleType, profile.profile),
    });
    return queueId;
  });

  return readQueue(run());
}

/**
 * Fills open slots in the visible window with the next-best roles not yet in
 * today's queue. Existing items keep their rank; new ones are appended.
 * Refills as roles are handled until candidates run out, and never pads with
 * roles below the rank floor.
 */
function topUpQueue(
  database: ReturnType<typeof getDb>,
  queueId: number,
  context: { date: string; now: number; includeUnknown: boolean; isTargeted: (roleType: string | null) => boolean }
) {
  // A rescore or profile change can disqualify a role after it was queued.
  database
    .prepare(
      `UPDATE daily_queue_items SET state = 'removed', state_updated_at = ?
       WHERE queue_id = ? AND state IN ('queued', 'clarification')
         AND canonical_job_id IN (
           SELECT id FROM canonical_jobs
           WHERE excluded_reason IS NOT NULL OR score < ? OR eligibility_status = 'ineligible'
         )`
    )
    .run(context.now, queueId, RECOMMENDATION_SCORE_THRESHOLD);
  const queue = database.prepare("SELECT size FROM daily_queues WHERE id = ?").get(queueId) as { size: number };
  const items = database
    .prepare(
      `SELECT i.canonical_job_id, i.state, i.rank, c.user_state, c.availability
       FROM daily_queue_items i INNER JOIN canonical_jobs c ON c.id = i.canonical_job_id
       WHERE i.queue_id = ?`
    )
    .all(queueId) as Array<{ canonical_job_id: number; state: string; rank: number; user_state: string; availability: string }>;
  const open = items.filter(
    (item) =>
      (item.state === "queued" || item.state === "clarification") &&
      item.availability !== "closed" &&
      item.user_state !== "applied" &&
      item.user_state !== "dismissed"
  ).length;
  const slots = queue.size - open;
  if (slots <= 0) return 0;

  const taken = new Set(items.map((item) => item.canonical_job_id));
  const candidates = selectCandidates(database, context.date, context.includeUnknown)
    .filter((row) => !taken.has(row.id) && context.isTargeted(row.role_type))
    .map((row) => ({ row, ...rankCandidate(row, context.now) }))
    .filter((candidate) => candidate.rankScore >= MIN_QUEUE_RANK_SCORE)
    .sort((a, b) => b.rankScore - a.rankScore || a.row.id - b.row.id)
    .slice(0, slots);

  const insertItem = database.prepare(
    `INSERT INTO daily_queue_items (
       queue_id, canonical_job_id, rank, rank_score, components_json, explanation, state
     ) VALUES (?, ?, ?, ?, ?, ?, 'queued')`
  );
  const lastRank = items.reduce((max, item) => Math.max(max, item.rank), 0);
  candidates.forEach((candidate, index) => {
    insertItem.run(
      queueId,
      candidate.row.id,
      lastRank + index + 1,
      candidate.rankScore,
      JSON.stringify(candidate.components),
      candidate.explanation
    );
  });
  return candidates.length;
}

export function readQueue(queueId: number): DailyQueue {
  const database = getDb();
  const queue = database.prepare("SELECT * FROM daily_queues WHERE id = ?").get(queueId) as
    | { id: number; queue_date: string; timezone: string; profile_version: string; size: number; created_at: number }
    | undefined;
  if (!queue) throw new Error("Queue not found");
  const rows = database
    .prepare(
      `SELECT i.*, c.employer, c.title, c.location, c.user_state, c.availability, c.merged_into_id,
              c.eligibility_status, c.verification_state, c.verified_at, c.primary_source_job_id, j.url,
              c.source_posted_at, c.first_seen_at, j.source_updated_at,
              c.score, c.score_reasons_json, c.eligibility_json, c.source_count, j.department, c.locations_json,
              COALESCE(
                (SELECT r.description FROM job_recommendations r
                 WHERE r.canonical_job_id = c.id
                 ORDER BY r.monitored_job_id = c.primary_source_job_id DESC, r.status = 'active' DESC, r.id DESC
                 LIMIT 1),
                j.description_snippet, ''
              ) AS description
       FROM daily_queue_items i
       INNER JOIN canonical_jobs c ON c.id = i.canonical_job_id
       LEFT JOIN monitored_jobs j ON j.id = c.primary_source_job_id
       WHERE i.queue_id = ?
       ORDER BY i.rank`
    )
    .all(queueId) as Array<{
      id: number;
      rank: number;
      rank_score: number;
      canonical_job_id: number;
      components_json: string;
      explanation: string;
      state: QueueItem["state"];
      notified_at: number | null;
      clarification_note: string | null;
      employer: string;
      title: string;
      location: string;
      user_state: string;
      availability: string;
      eligibility_status: string;
      verification_state: string;
      verified_at: number | null;
      primary_source_job_id: number;
      url: string | null;
      source_posted_at: string | null;
      first_seen_at: number;
      source_updated_at: string | null;
      score: number;
      score_reasons_json: string;
      eligibility_json: string | null;
      source_count: number;
      department: string | null;
      description: string;
      locations_json: string | null;
    }>;

  return {
    id: queue.id,
    date: queue.queue_date,
    timezone: queue.timezone,
    profileVersion: queue.profile_version,
    size: queue.size,
    createdAt: queue.created_at,
    items: rows.map((row) => ({
      id: row.id,
      rank: row.rank,
      rankScore: row.rank_score,
      canonicalJobId: row.canonical_job_id,
      employer: row.employer,
      title: row.title,
      location: row.location,
      url: row.url ?? "",
      primarySourceJobId: row.primary_source_job_id,
      state: row.state,
      liveState:
        row.availability === "closed"
          ? "closed"
          : row.user_state === "applied"
            ? "applied"
            : row.user_state === "dismissed"
              ? "dismissed"
              : "available",
      eligibilityStatus: row.eligibility_status,
      verificationState: row.verification_state,
      verifiedAt: row.verified_at ?? undefined,
      postedAt: row.source_posted_at ?? undefined,
      updatedAt: row.source_updated_at ?? undefined,
      firstSeenAt: row.first_seen_at,
      components: JSON.parse(row.components_json) as RankComponents,
      explanation: row.explanation,
      notifiedAt: row.notified_at ?? undefined,
      clarificationNote: row.clarification_note ?? undefined,
      score: row.score,
      scoreReasons: parseStrings(row.score_reasons_json),
      eligibilityFindings: row.eligibility_json ? (JSON.parse(row.eligibility_json) as QueueItem["eligibilityFindings"]) : [],
      description: row.description,
      department: row.department ?? undefined,
      sourceCount: row.source_count,
      locations: [row.location, ...parseStrings(row.locations_json ?? "[]")],
    })),
  };
}

/** Items still worth showing: applied, dismissed, deferred, and closed drop out. */
export function visibleQueueItems(queue: DailyQueue) {
  return queue.items.filter(
    (item) => (item.state === "queued" || item.state === "clarification") && item.liveState === "available"
  );
}

export type QueueAction =
  | { type: "apply"; context?: ApplicationContext }
  | { type: "dismiss"; reason?: DismissReason }
  | { type: "defer"; untilDate: string }
  | { type: "clarify"; note: string }
  | { type: "notified" };

export function applyQueueAction(itemId: number, action: QueueAction, now = Date.now()) {
  const database = getDb();
  const item = database
    .prepare(
      `SELECT i.id, i.canonical_job_id, c.primary_source_job_id
       FROM daily_queue_items i INNER JOIN canonical_jobs c ON c.id = i.canonical_job_id
       WHERE i.id = ?`
    )
    .get(itemId) as { id: number; canonical_job_id: number; primary_source_job_id: number } | undefined;
  if (!item) throw new Error("Queue item not found");
  const setState = database.prepare(
    "UPDATE daily_queue_items SET state = ?, state_updated_at = ?, clarification_note = COALESCE(?, clarification_note) WHERE id = ?"
  );

  switch (action.type) {
    case "apply":
      setJobStatus(item.primary_source_job_id, "applied", action.context);
      setState.run("applied", now, null, item.id);
      break;
    case "dismiss":
      setJobStatus(item.primary_source_job_id, "dismissed", { dismissReason: action.reason });
      setState.run("dismissed", now, null, item.id);
      break;
    case "defer": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(action.untilDate)) throw new Error("untilDate must use YYYY-MM-DD");
      database
        .prepare(
          `INSERT INTO job_deferrals (canonical_job_id, until_date, created_at) VALUES (?, ?, ?)
           ON CONFLICT(canonical_job_id) DO UPDATE SET until_date = excluded.until_date, created_at = excluded.created_at`
        )
        .run(item.canonical_job_id, action.untilDate, now);
      setState.run("deferred", now, null, item.id);
      break;
    }
    case "clarify":
      if (!action.note.trim()) throw new Error("A clarification note is required");
      setState.run("clarification", now, action.note.trim().slice(0, 2000), item.id);
      break;
    case "notified":
      // Notification is tracked separately from application state.
      database
        .prepare("UPDATE daily_queue_items SET notified_at = COALESCE(notified_at, ?) WHERE id = ?")
        .run(now, item.id);
      break;
  }
}

/**
 * Called when the user opens a queued role: rechecks the posting so a role
 * that closed overnight is removed before they spend time on it.
 */
export async function openQueueItem(itemId: number, fetchImpl?: typeof fetch) {
  const database = getDb();
  const item = database
    .prepare("SELECT canonical_job_id FROM daily_queue_items WHERE id = ?")
    .get(itemId) as { canonical_job_id: number } | undefined;
  if (!item) throw new Error("Queue item not found");
  const [check] = await verifyPriorityListings({ canonicalJobIds: [item.canonical_job_id], fetchImpl });
  if (check?.result === "closed") {
    database
      .prepare("UPDATE daily_queue_items SET state = 'removed', state_updated_at = ? WHERE id = ?")
      .run(Date.now(), itemId);
  }
  return check ?? null;
}

function selectCandidates(database: ReturnType<typeof getDb>, date: string, includeUnknown: boolean) {
  return database
    .prepare(
      `SELECT c.id, c.employer, c.title, c.location, c.score, c.score_reasons_json, c.excluded_reason,
              c.role_type, c.eligibility_status, c.eligibility_json, c.verification_state, c.verified_at,
              c.source_posted_at, c.first_seen_at, c.deadline_at, c.primary_source_job_id
       FROM canonical_jobs c
       WHERE c.merged_into_id IS NULL
         AND c.availability = 'open'
         AND c.user_state IN ('new', 'seen')
         AND c.excluded_reason IS NULL
         AND c.score >= ?
         AND (c.eligibility_status = 'eligible' OR (? = 1 AND c.eligibility_status = 'unknown'))
         AND NOT EXISTS (SELECT 1 FROM job_deferrals d WHERE d.canonical_job_id = c.id AND d.until_date > ?)
         AND EXISTS (
           SELECT 1 FROM job_recommendations r
           WHERE r.canonical_job_id = c.id AND r.status = 'active'
         )`
    )
    .all(RECOMMENDATION_SCORE_THRESHOLD, includeUnknown ? 1 : 0, date) as CandidateRow[];
}

/** Ranking: fit dominates; freshness, verification, and deadlines break ties. */
export function rankCandidate(row: CandidateRow, now: number) {
  const fit = Math.round((Math.min(row.score, 30) / 30) * 50);
  const postedAt = row.source_posted_at ? Date.parse(row.source_posted_at) : Number.NaN;
  const ageDays = Math.max(0, (now - (Number.isFinite(postedAt) ? postedAt : row.first_seen_at)) / DAY_MS);
  const postingFreshness = Math.round(20 * Math.max(0, 1 - ageDays / 14));
  const verifiedHours = row.verified_at ? (now - row.verified_at) / 3_600_000 : Number.POSITIVE_INFINITY;
  const verificationFreshness =
    row.verification_state !== "open"
      ? row.verification_state === "unverified" ? 3 : 0
      : verifiedHours <= 24 ? 15 : verifiedHours <= 72 ? 8 : 3;
  const daysToDeadline = row.deadline_at ? (row.deadline_at - now) / DAY_MS : null;
  const deadline = daysToDeadline !== null && daysToDeadline >= 0 && daysToDeadline <= 7 ? 15 : 0;
  const eligibility = row.eligibility_status === "eligible" ? 0 : -15;
  // Many postings name no level; ones that say intern/new grad are the target.
  const scoreReasons = parseStrings(row.score_reasons_json);
  const careerLevel = scoreReasons.includes("Internship role") || scoreReasons.includes("Early-career level") ? 12 : 0;
  const components: RankComponents = { fit, postingFreshness, verificationFreshness, deadline, eligibility, careerLevel };
  const rankScore = fit + postingFreshness + verificationFreshness + deadline + eligibility + careerLevel;
  return { components, rankScore, explanation: explain(row, components, ageDays, verifiedHours, daysToDeadline) };
}

function explain(
  row: CandidateRow,
  components: RankComponents,
  ageDays: number,
  verifiedHours: number,
  daysToDeadline: number | null
) {
  const reasons = parseStrings(row.score_reasons_json)
    .filter((reason) => reason !== "Below recommendation threshold" && !reason.startsWith("Skipped scoring"))
    .slice(0, 3)
    .map((reason) => reason.toLowerCase());
  const parts = [
    `Fit ${row.score}${reasons.length ? ` (${reasons.join(", ")})` : ""}`,
    ageDays < 1 ? "posted today" : `posted ${Math.floor(ageDays)} day${Math.floor(ageDays) === 1 ? "" : "s"} ago`,
    row.verification_state === "open" && Number.isFinite(verifiedHours)
      ? `verified open ${verifiedHours < 1 ? "within the hour" : `${Math.floor(verifiedHours)}h ago`}`
      : row.verification_state === "blocked"
        ? "availability check was blocked"
        : row.verification_state === "inconclusive"
          ? "availability check was inconclusive"
          : "not yet verified",
  ];
  if (components.deadline && daysToDeadline !== null) {
    parts.push(`deadline in ${Math.ceil(daysToDeadline)} day${Math.ceil(daysToDeadline) === 1 ? "" : "s"}`);
  }
  const findings = row.eligibility_json ? (JSON.parse(row.eligibility_json) as Array<{ status: string; reason: string }>) : [];
  parts.push(
    row.eligibility_status === "eligible"
      ? `eligible: ${findings[0]?.reason ?? "no restrictions found"}`
      : `eligibility unconfirmed: ${findings.find((finding) => finding.status === "unknown")?.reason ?? "requirements unclear"}`
  );
  return `${parts.join("; ")}.`;
}

function validateTimezone(timezone: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return timezone;
  } catch {
    throw new Error(`Invalid timezone: ${timezone}`);
  }
}

function parseStrings(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}
