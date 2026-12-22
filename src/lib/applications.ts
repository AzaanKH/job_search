// Application outcomes. Each canonical job has at most one application, with
// attribution frozen at submission (see recordApplicationSubmitted). Outcomes
// are timestamped events so the path through the funnel can be reconstructed;
// the job's status field only holds the latest human state.

import type Database from "better-sqlite3";
import type { ApplicationChannel } from "@/lib/application-channels";
import { getDb } from "@/lib/db";
import { setJobStatus } from "@/lib/job-store";

export const OUTCOME_EVENT_TYPES = ["screening", "interview", "offer", "rejection", "withdrawal"] as const;
export type OutcomeEventType = (typeof OUTCOME_EVENT_TYPES)[number];
export type ApplicationEventType = "submitted" | OutcomeEventType;

export type ApplicationEvent = {
  id: number;
  eventType: ApplicationEventType;
  occurredAt: number;
  source: string;
  notes?: string;
};

export type ApplicationRecord = {
  id: number;
  canonicalJobId: number;
  employer: string;
  title: string;
  discoverySource?: string;
  applicationChannel?: string;
  roleCategory?: string;
  resumeVariantId?: string;
  submittedAt?: number;
  events: ApplicationEvent[];
  outreachThreads: number;
};

export function isOutcomeEventType(value: unknown): value is OutcomeEventType {
  return typeof value === "string" && (OUTCOME_EVENT_TYPES as readonly string[]).includes(value);
}

/**
 * Records an outcome. Events before submission are refused, and an event
 * from an external system is recorded once per `externalId`.
 */
export function recordApplicationEvent(
  applicationId: number,
  input: { type: OutcomeEventType; occurredAt?: number; notes?: string; source?: string; externalId?: string },
  database: Database.Database = getDb()
) {
  if (!isOutcomeEventType(input.type)) {
    throw new Error(`Event type must be one of ${OUTCOME_EVENT_TYPES.join(", ")}`);
  }
  const application = database
    .prepare("SELECT id, submitted_at FROM applications WHERE id = ?")
    .get(applicationId) as { id: number; submitted_at: number | null } | undefined;
  if (!application) throw new Error("Application not found");
  const occurredAt = input.occurredAt ?? Date.now();
  if (!Number.isFinite(occurredAt)) throw new Error("occurredAt must be a timestamp");
  if (application.submitted_at && occurredAt < application.submitted_at) {
    throw new Error("An outcome cannot be dated before the application was submitted");
  }
  const source = input.source ?? "user";
  const duplicate = database
    .prepare("SELECT id FROM application_events WHERE application_id = ? AND event_type = ? AND occurred_at = ?")
    .get(applicationId, input.type, occurredAt) as { id: number } | undefined;
  if (duplicate) return { id: duplicate.id, created: false };
  const result = database
    .prepare(
      `INSERT INTO application_events (created_at, application_id, event_type, occurred_at, source, notes, external_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source, external_id) DO NOTHING`
    )
    .run(Date.now(), applicationId, input.type, occurredAt, source, input.notes?.trim() || null, input.externalId ?? null);
  database.prepare("UPDATE applications SET updated_at = ? WHERE id = ?").run(Date.now(), applicationId);
  return { id: Number(result.lastInsertRowid), created: result.changes > 0 };
}

/**
 * Sets the real submission date, typically for applications recorded before
 * history was kept. Outcomes must not predate it.
 */
export function setSubmissionDate(applicationId: number, submittedAt: number, database: Database.Database = getDb()) {
  if (!Number.isFinite(submittedAt) || submittedAt > Date.now() + 60_000) throw new Error("submittedAt must be a past timestamp");
  const earliestOutcome = database
    .prepare("SELECT MIN(occurred_at) AS at FROM application_events WHERE application_id = ? AND event_type <> 'submitted'")
    .get(applicationId) as { at: number | null };
  if (earliestOutcome.at !== null && earliestOutcome.at < submittedAt) {
    throw new Error("The submission date cannot be after a recorded outcome");
  }
  const result = database
    .prepare("UPDATE applications SET submitted_at = ?, updated_at = ? WHERE id = ?")
    .run(submittedAt, Date.now(), applicationId);
  if (result.changes === 0) throw new Error("Application not found");
  database
    .prepare("UPDATE application_events SET occurred_at = ? WHERE application_id = ? AND event_type = 'submitted'")
    .run(submittedAt, applicationId);
  return getApplication(applicationId, database)!;
}

/**
 * Records how an application was submitted when that was never recorded.
 * A recorded channel is attribution and stays as it was.
 */
export function setApplicationChannel(applicationId: number, channel: ApplicationChannel, database: Database.Database = getDb()) {
  const row = database.prepare("SELECT application_channel FROM applications WHERE id = ?").get(applicationId) as
    | { application_channel: string | null }
    | undefined;
  if (!row) throw new Error("Application not found");
  if (row.application_channel && row.application_channel !== channel) {
    throw new Error("This application already records how you applied");
  }
  database
    .prepare("UPDATE applications SET application_channel = ?, updated_at = ? WHERE id = ?")
    .run(channel, Date.now(), applicationId);
  return getApplication(applicationId, database)!;
}

/**
 * Records one channel for every listed application that has none, and returns
 * the ids it changed. Recorded channels are left alone.
 */
export function fillMissingChannels(applicationIds: number[], channel: ApplicationChannel, database: Database.Database = getDb()) {
  return database
    .prepare(
      `UPDATE applications SET application_channel = ?, updated_at = ?
       WHERE application_channel IS NULL AND id IN (SELECT value FROM json_each(?)) RETURNING id`
    )
    .pluck()
    .all(channel, Date.now(), JSON.stringify(applicationIds)) as number[];
}

/** Undo for fillMissingChannels: clears the channel where it is still the one filled in. */
export function clearApplicationChannels(applicationIds: number[], channel: ApplicationChannel, database: Database.Database = getDb()) {
  return database
    .prepare(
      `UPDATE applications SET application_channel = NULL, updated_at = ?
       WHERE application_channel = ? AND id IN (SELECT value FROM json_each(?)) RETURNING id`
    )
    .pluck()
    .all(Date.now(), channel, JSON.stringify(applicationIds)) as number[];
}

/** Removes a mistaken outcome. The submission event is part of the attribution and stays. */
export function deleteApplicationEvent(eventId: number, database: Database.Database = getDb()) {
  const event = database.prepare("SELECT event_type FROM application_events WHERE id = ?").get(eventId) as
    | { event_type: string }
    | undefined;
  if (!event) throw new Error("Event not found");
  if (event.event_type === "submitted") throw new Error("The submission event cannot be deleted; un-apply the job instead");
  database.prepare("DELETE FROM application_events WHERE id = ?").run(eventId);
}

/**
 * Logs an application made before this tool tracked it (or outside the
 * queue), with its real submission date so time-to-interview is correct.
 */
export function logApplication(
  canonicalJobId: number,
  input: { submittedAt?: number; applicationChannel?: string; resumeVariantId?: string },
  database: Database.Database = getDb()
) {
  const job = database
    .prepare("SELECT primary_source_job_id, merged_into_id FROM canonical_jobs WHERE id = ?")
    .get(canonicalJobId) as { primary_source_job_id: number | null; merged_into_id: number | null } | undefined;
  if (!job?.primary_source_job_id) throw new Error("Job not found");
  if (input.submittedAt !== undefined && (!Number.isFinite(input.submittedAt) || input.submittedAt > Date.now() + 60_000)) {
    throw new Error("submittedAt must be a past timestamp");
  }
  setJobStatus(job.primary_source_job_id, "applied", {
    applicationChannel: input.applicationChannel,
    resumeVariantId: input.resumeVariantId,
    submittedAt: input.submittedAt,
  });
  const application = database
    .prepare("SELECT id FROM applications WHERE canonical_job_id = ?")
    .get(job.merged_into_id ?? canonicalJobId) as { id: number } | undefined;
  if (!application) throw new Error("Application was not recorded");
  return getApplication(application.id, database)!;
}

export function getApplication(id: number, database: Database.Database = getDb()) {
  return listApplications({ ids: [id] }, database)[0] ?? null;
}

export function listApplications(
  options: { ids?: number[]; since?: number } = {},
  database: Database.Database = getDb()
): ApplicationRecord[] {
  const rows = database
    .prepare(
      `SELECT a.*, c.employer, c.title,
         (SELECT COUNT(*) FROM outreach_threads t WHERE t.application_id = a.id AND t.last_sent_at IS NOT NULL) AS outreach_threads
       FROM applications a
       JOIN canonical_jobs c ON c.id = a.canonical_job_id
       WHERE (? IS NULL OR a.id IN (SELECT value FROM json_each(?)))
         AND (? IS NULL OR a.submitted_at >= ?)
       ORDER BY a.submitted_at DESC, a.id DESC`
    )
    .all(
      options.ids ? 1 : null,
      JSON.stringify(options.ids ?? []),
      options.since ?? null,
      options.since ?? null
    ) as Array<{
    id: number;
    canonical_job_id: number;
    employer: string;
    title: string;
    discovery_source: string | null;
    application_channel: string | null;
    role_category: string | null;
    resume_variant_id: string | null;
    submitted_at: number | null;
    outreach_threads: number;
  }>;
  if (rows.length === 0) return [];
  const events = database
    .prepare(
      `SELECT id, application_id, event_type, occurred_at, source, notes FROM application_events
       WHERE application_id IN (SELECT value FROM json_each(?)) ORDER BY occurred_at ASC, id ASC`
    )
    .all(JSON.stringify(rows.map((row) => row.id))) as Array<{
    id: number;
    application_id: number;
    event_type: ApplicationEventType;
    occurred_at: number;
    source: string;
    notes: string | null;
  }>;
  const byApplication = new Map<number, ApplicationEvent[]>();
  for (const event of events) {
    const list = byApplication.get(event.application_id) ?? [];
    list.push({
      id: event.id,
      eventType: event.event_type,
      occurredAt: event.occurred_at,
      source: event.source,
      notes: event.notes ?? undefined,
    });
    byApplication.set(event.application_id, list);
  }
  return rows.map((row) => ({
    id: row.id,
    canonicalJobId: row.canonical_job_id,
    employer: row.employer,
    title: row.title,
    discoverySource: row.discovery_source ?? undefined,
    applicationChannel: row.application_channel ?? undefined,
    roleCategory: row.role_category ?? undefined,
    resumeVariantId: row.resume_variant_id ?? undefined,
    submittedAt: row.submitted_at ?? undefined,
    events: byApplication.get(row.id) ?? [],
    outreachThreads: row.outreach_threads,
  }));
}
