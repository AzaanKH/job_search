import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { resolveCanonicalId, setCanonicalUserState } from "@/lib/canonical-jobs";
import { getDb } from "@/lib/db";
import { isOutcomeEventType, recordApplicationEvent, type OutcomeEventType } from "@/lib/applications";
import { recordApplicationSubmitted } from "@/lib/job-store";
import type {
  AtsType,
  TrackerSourceState,
  TrackerUserState,
} from "@/lib/types";

const MAX_UPSERTS_PER_BATCH = 100;
const MAX_CLOSURES_PER_BATCH = 100;
const MAX_BATCHES_PER_RUN = 100;
const FEEDBACK_PAGE_SIZE = 100;
const REQUEST_TIMEOUT_MS = 20_000;

type TrackerConfig = {
  baseUrl: string;
  apiKey: string;
};

type RecommendationSyncRow = {
  ats_type: AtsType;
  source_company_key: string;
  external_job_id: string;
  requisition_id: string | null;
  company: string;
  title: string;
  location: string;
  department: string | null;
  url: string;
  description: string;
  description_hash: string | null;
  description_snippet: string | null;
  source_updated_at: string | null;
  source_posted_at: string | null;
  score: number;
  score_reasons_json: string;
  recommendation_status: "active" | "dismissed" | "applied" | "closed" | "stale";
  job_status: "new" | "seen" | "dismissed" | "applied" | "closed";
  job_closed_at: number | null;
};

type SyncedJobRow = {
  ats_type: AtsType;
  source_company_key: string;
  external_job_id: string;
  content_hash: string | null;
  source_state: TrackerSourceState;
  user_state: TrackerUserState;
};

type OutboxRow = {
  id: number;
  created_at: number;
  updated_at: number;
  kind: "upsert" | "closure";
  ats_type: AtsType;
  source_company_key: string;
  external_job_id: string;
  content_hash: string | null;
  payload_json: string | null;
  attempts: number;
};

type JobKey = {
  atsType: AtsType;
  sourceCompanyKey: string;
  externalJobId: string;
};

type JobUpsert = JobKey & {
  initialUserState: TrackerUserState;
  requisitionId?: string;
  company: string;
  title: string;
  location: string;
  department?: string;
  url: string;
  descriptionHash?: string;
  descriptionSnippet?: string;
  sourceUpdatedAt?: string;
  sourcePostedAt?: string;
  score: number;
  scoreReasons: string[];
  contentHash: string;
};

type FeedbackChange = JobKey & {
  changeId: string;
  userState: TrackerUserState;
  changedAt: number;
  /**
   * Optional outcome (screening, interview, offer, rejection, withdrawal).
   * Not yet sent by job_tracker; accepting it here lets the tracker report
   * outcomes once its API adds the field, which needs a separate review there.
   */
  outcome?: { type: OutcomeEventType; occurredAt: number; notes?: string };
};

type FeedbackResponse = {
  changes: FeedbackChange[];
  cursor: string;
  hasMore: boolean;
};

type FetchImplementation = typeof globalThis.fetch;

export type JobTrackerSyncResult =
  | { configured: false }
  | {
      configured: true;
      feedbackApplied: number;
      queued: number;
      batchesSent: number;
      upsertsSent: number;
      closuresSent: number;
      pending: number;
    };

export async function syncJobTracker(
  options: { fetchImpl?: FetchImplementation } = {}
): Promise<JobTrackerSyncResult> {
  const config = readTrackerConfig();
  if (!config) return { configured: false };

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const feedbackApplied = await pullTrackerFeedback(config, fetchImpl);
  const queued = prepareTrackerOutbox();
  const sent = await flushTrackerOutbox(config, fetchImpl);

  return {
    configured: true,
    feedbackApplied,
    queued,
    ...sent,
  };
}

export function prepareTrackerOutbox(database = getDb()) {
  const prepare = database.transaction(() => {
    const recommendations = database
      .prepare(
        `SELECT r.ats_type, r.source_company_key, r.external_job_id,
                j.requisition_id, r.company, r.title, r.location,
                r.department, r.url, r.description, r.description_hash,
                j.description_snippet, j.source_updated_at,
                j.source_posted_at, r.score, r.score_reasons_json,
                r.status AS recommendation_status,
                j.status AS job_status,
                j.closed_at AS job_closed_at
         FROM job_recommendations r
         INNER JOIN monitored_jobs j ON j.id = r.monitored_job_id`
      )
      .all() as RecommendationSyncRow[];
    const syncedRows = database
      .prepare("SELECT * FROM tracker_synced_jobs")
      .all() as SyncedJobRow[];
    const outboxRows = database
      .prepare("SELECT * FROM tracker_sync_outbox")
      .all() as OutboxRow[];

    const synced = new Map(syncedRows.map((row) => [rowKey(row), row]));
    const pending = new Map(outboxRows.map((row) => [rowKey(row), row]));
    const localKeys = new Set<string>();
    let queued = 0;

    for (const row of recommendations) {
      const key = rowKey(row);
      localKeys.add(key);
      const prior = synced.get(key);
      const sourceState = recommendationSourceState(row);

      if (sourceState === "closed") {
        if (prior?.source_state === "open") {
          queued += queueDesired(database, pending.get(key), {
            kind: "closure",
            key: toJobKey(row),
          });
        } else if (pending.has(key)) {
          removePending(database, key);
        }
        continue;
      }

      // A stale recommendation lost relevance (score, eligibility,
      // targeting); the posting itself is still open. It is neither closed
      // nor re-sent. Withdrawing relevance remotely needs a tracker API field.
      if (row.recommendation_status === "stale") {
        if (pending.get(key)?.kind === "upsert") removePending(database, key);
        continue;
      }

      const payload = toJobUpsert(row);
      if (
        !prior ||
        prior.source_state !== "open" ||
        prior.content_hash !== payload.contentHash
      ) {
        queued += queueDesired(database, pending.get(key), {
          kind: "upsert",
          key: toJobKey(row),
          contentHash: payload.contentHash,
          payloadJson: JSON.stringify(payload),
        });
      } else if (pending.has(key)) {
        removePending(database, key);
      }
    }

    for (const row of syncedRows) {
      const key = rowKey(row);
      if (!localKeys.has(key) && row.source_state === "open") {
        queued += queueDesired(database, pending.get(key), {
          kind: "closure",
          key: toJobKey(row),
        });
      } else if (!localKeys.has(key) && pending.has(key)) {
        removePending(database, key);
      }
    }

    for (const row of outboxRows) {
      const key = rowKey(row);
      if (!localKeys.has(key) && !synced.has(key)) removePending(database, key);
    }

    return queued;
  });

  return prepare();
}

export async function pullTrackerFeedback(
  config: TrackerConfig,
  fetchImpl: FetchImplementation = globalThis.fetch,
  database = getDb()
) {
  let cursor = getMetadata(database, "feedback_cursor");
  let applied = 0;

  for (let page = 0; page < MAX_BATCHES_PER_RUN; page += 1) {
    const query = new URLSearchParams({ limit: String(FEEDBACK_PAGE_SIZE) });
    if (cursor) query.set("after", cursor);
    const response = parseFeedbackResponse(
      await requestJson(
        config,
        `/api/v1/job-sync/feedback?${query.toString()}`,
        { method: "GET" },
        fetchImpl
      )
    );

    const applyPage = database.transaction(() => {
      for (const change of response.changes) applyFeedback(database, change);
      setMetadata(database, "feedback_cursor", response.cursor);
    });
    applyPage();

    applied += response.changes.length;
    if (!response.hasMore) return applied;
    if (response.cursor === cursor) {
      throw new Error("job_tracker returned a non-advancing feedback cursor");
    }
    cursor = response.cursor;
  }

  throw new Error("job_tracker feedback exceeded the per-run page limit");
}

export async function flushTrackerOutbox(
  config: TrackerConfig,
  fetchImpl: FetchImplementation = globalThis.fetch,
  database = getDb()
) {
  let batchesSent = 0;
  let upsertsSent = 0;
  let closuresSent = 0;

  for (let batchIndex = 0; batchIndex < MAX_BATCHES_PER_RUN; batchIndex += 1) {
    const due = database
      .prepare(
        `SELECT * FROM tracker_sync_outbox
         WHERE next_attempt_at <= ?
         ORDER BY id ASC
         LIMIT 200`
      )
      .all(Date.now()) as OutboxRow[];
    const selected = [
      ...due.filter((row) => row.kind === "upsert").slice(0, MAX_UPSERTS_PER_BATCH),
      ...due.filter((row) => row.kind === "closure").slice(0, MAX_CLOSURES_PER_BATCH),
    ].sort((left, right) => left.id - right.id);

    if (selected.length === 0) break;

    const upserts = selected
      .filter((row) => row.kind === "upsert")
      .map((row) => parseOutboxPayload(row));
    const closures = selected
      .filter((row) => row.kind === "closure")
      .map(toJobKey);
    const runId = createBatchRunId(selected);

    try {
      await requestJson(
        config,
        "/api/v1/job-sync",
        {
          method: "POST",
          body: JSON.stringify({ runId, batch: 0, upserts, closures }),
        },
        fetchImpl
      );
    } catch (error) {
      recordOutboxFailure(database, selected, error);
      throw error;
    }

    acknowledgeOutbox(database, selected);
    batchesSent += 1;
    upsertsSent += upserts.length;
    closuresSent += closures.length;
  }

  const pending = (
    database.prepare("SELECT COUNT(*) AS count FROM tracker_sync_outbox").get() as {
      count: number;
    }
  ).count;

  return { batchesSent, upsertsSent, closuresSent, pending };
}

function readTrackerConfig(): TrackerConfig | null {
  const rawUrl = process.env.JOB_TRACKER_API_URL?.trim();
  const apiKey = process.env.JOB_TRACKER_API_KEY?.trim();
  if (!rawUrl && !apiKey) return null;
  if (!rawUrl || !apiKey) {
    throw new Error(
      "JOB_TRACKER_API_URL and JOB_TRACKER_API_KEY must be configured together"
    );
  }

  const url = new URL(rawUrl);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
  ) {
    throw new Error("JOB_TRACKER_API_URL must be an HTTPS origin");
  }

  return { baseUrl: url.toString().replace(/\/$/, ""), apiKey };
}

async function requestJson(
  config: TrackerConfig,
  path: string,
  init: { method: "GET" | "POST"; body?: string },
  fetchImpl: FetchImplementation
) {
  const response = await fetchImpl(`${config.baseUrl}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (!response.ok) {
    const errorCode =
      body && typeof body === "object" && "error" in body
        ? String(body.error)
        : "unknown_error";
    throw new Error(`job_tracker request failed (${response.status}: ${errorCode})`);
  }
  return body;
}

/** Source state reflects posting availability only, never relevance. */
function recommendationSourceState(
  row: RecommendationSyncRow
): TrackerSourceState {
  return row.job_status === "closed" ||
    row.job_closed_at !== null ||
    row.recommendation_status === "closed"
    ? "closed"
    : "open";
}

function recommendationUserState(row: RecommendationSyncRow): TrackerUserState {
  if (
    row.recommendation_status === "applied" ||
    row.job_status === "applied"
  ) {
    return "applied";
  }
  if (
    row.recommendation_status === "dismissed" ||
    row.job_status === "dismissed"
  ) {
    return "dismissed";
  }
  return row.job_status === "seen" ? "seen" : "new";
}

function toJobUpsert(row: RecommendationSyncRow): JobUpsert {
  const sourceFields = {
    ...toJobKey(row),
    requisitionId: optional(row.requisition_id),
    company: row.company,
    title: row.title,
    location: row.location,
    department: optional(row.department),
    url: row.url,
    descriptionHash: optional(row.description_hash),
    descriptionSnippet: optional(
      (row.description_snippet ?? row.description).slice(0, 2_000)
    ),
    sourceUpdatedAt: optional(row.source_updated_at),
    sourcePostedAt: optional(row.source_posted_at),
    score: row.score,
    scoreReasons: parseStringArray(row.score_reasons_json)
      .map((reason) => reason.slice(0, 300))
      .filter(Boolean)
      .slice(0, 20),
  };
  const contentHash = createHash("sha256")
    .update(JSON.stringify(sourceFields))
    .digest("hex");

  return {
    ...sourceFields,
    initialUserState: recommendationUserState(row),
    contentHash,
  };
}

function queueDesired(
  database: Database.Database,
  pending: OutboxRow | undefined,
  desired: {
    kind: "upsert" | "closure";
    key: JobKey;
    contentHash?: string;
    payloadJson?: string;
  }
) {
  const contentHash = desired.contentHash ?? null;
  const payloadJson = desired.payloadJson ?? null;
  if (
    pending?.kind === desired.kind &&
    pending.content_hash === contentHash &&
    pending.payload_json === payloadJson
  ) {
    return 0;
  }

  const now = Date.now();
  database
    .prepare(
      `INSERT INTO tracker_sync_outbox (
         created_at, updated_at, kind, ats_type, source_company_key,
         external_job_id, content_hash, payload_json, attempts,
         next_attempt_at, last_error
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL)
       ON CONFLICT(ats_type, source_company_key, external_job_id) DO UPDATE SET
         updated_at = excluded.updated_at,
         kind = excluded.kind,
         content_hash = excluded.content_hash,
         payload_json = excluded.payload_json,
         attempts = 0,
         next_attempt_at = 0,
         last_error = NULL`
    )
    .run(
      now,
      now,
      desired.kind,
      desired.key.atsType,
      desired.key.sourceCompanyKey,
      desired.key.externalJobId,
      contentHash,
      payloadJson
    );
  return 1;
}

function removePending(database: Database.Database, key: string) {
  const [atsType, sourceCompanyKey, externalJobId] = key.split("\u0000");
  database
    .prepare(
      `DELETE FROM tracker_sync_outbox
       WHERE ats_type = ? AND source_company_key = ? AND external_job_id = ?`
    )
    .run(atsType, sourceCompanyKey, externalJobId);
}

function createBatchRunId(rows: OutboxRow[]) {
  const fingerprint = rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    contentHash: row.content_hash,
    updatedAt: row.updated_at,
  }));
  return `outbox-${createHash("sha256")
    .update(JSON.stringify(fingerprint))
    .digest("hex")}`;
}

function parseOutboxPayload(row: OutboxRow) {
  if (!row.payload_json) throw new Error(`Outbox row ${row.id} has no payload`);
  return JSON.parse(row.payload_json) as JobUpsert;
}

function acknowledgeOutbox(database: Database.Database, rows: OutboxRow[]) {
  const acknowledge = database.transaction(() => {
    const remove = database.prepare(
      `DELETE FROM tracker_sync_outbox
       WHERE id = ? AND updated_at = ? AND kind = ?
         AND COALESCE(content_hash, '') = COALESCE(?, '')`
    );
    const upsertState = database.prepare(
      `INSERT INTO tracker_synced_jobs (
         ats_type, source_company_key, external_job_id, content_hash,
         source_state, user_state, last_synced_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(ats_type, source_company_key, external_job_id) DO UPDATE SET
         content_hash = excluded.content_hash,
         source_state = excluded.source_state,
         last_synced_at = excluded.last_synced_at`
    );
    const closeState = database.prepare(
      `UPDATE tracker_synced_jobs
       SET source_state = 'closed', last_synced_at = ?
       WHERE ats_type = ? AND source_company_key = ? AND external_job_id = ?`
    );

    for (const row of rows) {
      const removed = remove.run(
        row.id,
        row.updated_at,
        row.kind,
        row.content_hash
      );
      if (removed.changes === 0) continue;

      if (row.kind === "upsert") {
        const payload = parseOutboxPayload(row);
        upsertState.run(
          row.ats_type,
          row.source_company_key,
          row.external_job_id,
          row.content_hash,
          "open",
          payload.initialUserState,
          Date.now()
        );
      } else {
        closeState.run(
          Date.now(),
          row.ats_type,
          row.source_company_key,
          row.external_job_id
        );
      }
    }
  });
  acknowledge();
}

function recordOutboxFailure(
  database: Database.Database,
  rows: OutboxRow[],
  error: unknown
) {
  const message = (error instanceof Error ? error.message : String(error)).slice(
    0,
    1_000
  );
  const record = database.transaction(() => {
    const update = database.prepare(
      `UPDATE tracker_sync_outbox
       SET attempts = attempts + 1, next_attempt_at = ?, last_error = ?
       WHERE id = ? AND updated_at = ?`
    );
    for (const row of rows) {
      const delay = Math.min(6 * 60 * 60_000, 60_000 * 2 ** Math.min(row.attempts, 8));
      update.run(Date.now() + delay, message, row.id, row.updated_at);
    }
  });
  record();
}

function parseFeedbackResponse(value: unknown): FeedbackResponse {
  if (!value || typeof value !== "object") {
    throw new Error("job_tracker returned invalid feedback");
  }
  const input = value as Record<string, unknown>;
  if (
    !Array.isArray(input.changes) ||
    typeof input.cursor !== "string" ||
    typeof input.hasMore !== "boolean"
  ) {
    throw new Error("job_tracker returned invalid feedback");
  }

  const changes = input.changes.map((value) => {
    if (!value || typeof value !== "object") {
      throw new Error("job_tracker returned an invalid feedback change");
    }
    const change = value as Record<string, unknown>;
    if (
      typeof change.changeId !== "string" ||
      typeof change.atsType !== "string" ||
      typeof change.sourceCompanyKey !== "string" ||
      typeof change.externalJobId !== "string" ||
      !isTrackerUserState(change.userState) ||
      typeof change.changedAt !== "number"
    ) {
      throw new Error("job_tracker returned an invalid feedback change");
    }
    if (change.outcome !== undefined && change.outcome !== null) {
      const outcome = change.outcome as Record<string, unknown>;
      if (!isOutcomeEventType(outcome.type) || typeof outcome.occurredAt !== "number") {
        throw new Error("job_tracker returned an invalid feedback outcome");
      }
    }
    return change as FeedbackChange;
  });

  return { changes, cursor: input.cursor, hasMore: input.hasMore };
}

function applyFeedback(database: Database.Database, change: FeedbackChange) {
  const now = Date.now();
  database
    .prepare(
      `UPDATE tracker_synced_jobs
       SET user_state = ?, last_synced_at = ?
       WHERE ats_type = ? AND source_company_key = ? AND external_job_id = ?`
    )
    .run(
      change.userState,
      now,
      change.atsType,
      change.sourceCompanyKey,
      change.externalJobId
    );
  database
    .prepare(
      `UPDATE monitored_jobs
       SET status = ?, updated_at = ?
       WHERE ats_type = ? AND source_company_key = ? AND external_job_id = ?
         AND status <> 'closed'`
    )
    .run(
      change.userState,
      now,
      change.atsType,
      change.sourceCompanyKey,
      change.externalJobId
    );

  // Human state is canonical: a dismissal or application in the tracker
  // applies to every duplicate source of the same job.
  const source = database
    .prepare(
      `SELECT id, canonical_job_id FROM monitored_jobs
       WHERE ats_type = ? AND source_company_key = ? AND external_job_id = ?`
    )
    .get(change.atsType, change.sourceCompanyKey, change.externalJobId) as
    | { id: number; canonical_job_id: number | null }
    | undefined;
  if (source?.canonical_job_id) {
    const canonicalJobId = resolveCanonicalId(database, source.canonical_job_id);
    setCanonicalUserState(database, canonicalJobId, change.userState, now);
    if (change.userState === "applied" || change.outcome) {
      recordApplicationSubmitted(database, canonicalJobId, source.id, change.changedAt, {
        applicationChannel: undefined,
      }, "tracker");
    }
    if (change.outcome) {
      const application = database
        .prepare("SELECT id, submitted_at FROM applications WHERE canonical_job_id = ?")
        .get(canonicalJobId) as { id: number; submitted_at: number | null } | undefined;
      if (application) {
        recordApplicationEvent(
          application.id,
          {
            type: change.outcome.type,
            // An outcome dated before the recorded submission is clamped
            // rather than dropped; the tracker is the system of record here.
            occurredAt: Math.max(change.outcome.occurredAt, application.submitted_at ?? 0),
            notes: change.outcome.notes,
            source: "tracker",
            externalId: change.changeId,
          },
          database
        );
      }
    }
  }

  const recommendationState =
    change.userState === "dismissed" || change.userState === "applied"
      ? change.userState
      : "active";
  database
    .prepare(
      `UPDATE job_recommendations
       SET status = ?, updated_at = ?
       WHERE ats_type = ? AND source_company_key = ? AND external_job_id = ?
         AND status NOT IN ('closed', 'stale')`
    )
    .run(
      recommendationState,
      now,
      change.atsType,
      change.sourceCompanyKey,
      change.externalJobId
    );
}

function getMetadata(database: Database.Database, key: string) {
  const row = database
    .prepare("SELECT value FROM tracker_sync_metadata WHERE key = ?")
    .get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

function setMetadata(database: Database.Database, key: string, value: string) {
  database
    .prepare(
      `INSERT INTO tracker_sync_metadata (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = excluded.updated_at`
    )
    .run(key, value, Date.now());
}

function rowKey(row: {
  ats_type: string;
  source_company_key: string;
  external_job_id: string;
}) {
  return `${row.ats_type}\u0000${row.source_company_key}\u0000${row.external_job_id}`;
}

function toJobKey(row: {
  ats_type: AtsType;
  source_company_key: string;
  external_job_id: string;
}): JobKey {
  return {
    atsType: row.ats_type,
    sourceCompanyKey: row.source_company_key,
    externalJobId: row.external_job_id,
  };
}

function optional(value: string | null) {
  return value && value.length > 0 ? value : undefined;
}

function parseStringArray(value: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function isTrackerUserState(value: unknown): value is TrackerUserState {
  return ["new", "seen", "dismissed", "applied"].includes(String(value));
}
