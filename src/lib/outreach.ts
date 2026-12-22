// Outreach drafts and tracking. Drafts are built from the specific role and
// approved resume evidence: every statement about the candidate is an
// approved evidence statement with its citation. Edits append a version and
// are re-validated, sends schedule a follow-up, and threads link to the
// application for the same canonical job so replies can be compared against
// outcomes.

import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import { canonicalFamily, getContact, listContactsForJob, type Contact, type JobContact } from "@/lib/contacts";
import { collapse, getApprovedEvidence, type EvidenceRecord } from "@/lib/evidence-bank";
import { buildFactSets, citeEvidence, VALIDATION_DISCLAIMER, type Citation, type ValidationIssue } from "@/lib/fact-validation";
import { extractRequirements, matchRequirements, rankBullets } from "@/lib/resume-suggestions";
import { findDates, findMetrics, findTechnologies, normalizeMetric } from "@/lib/tech-terms";

export const DEFAULT_FOLLOW_UP_DAYS = 7;
const DAY = 86_400_000;

export type OutreachPurpose = "initial" | "follow_up";
export type ThreadStatus = "drafting" | "sent" | "replied" | "closed";
export type OutreachEventType = "sent" | "follow_up_sent" | "reply" | "no_response" | "closed";

export type DraftClaim = { text: string; citations: Citation[] };

export type OutreachValidation = {
  status: "consistent" | "issues";
  claims: Array<DraftClaim & { issues: ValidationIssue[] }>;
  issues: ValidationIssue[];
  issueCount: number;
  disclaimer: string;
};

export type OutreachMessage = {
  id: number;
  createdAt: number;
  version: number;
  purpose: OutreachPurpose;
  subject: string;
  body: string;
  claims: DraftClaim[];
  validation: OutreachValidation;
  origin: "generated" | "user";
  status: "draft" | "sent" | "superseded";
  sentAt?: number;
};

export type OutreachEvent = {
  id: number;
  eventType: OutreachEventType;
  occurredAt: number;
  messageId?: number;
  notes?: string;
};

export type OutreachThread = {
  id: number;
  createdAt: number;
  updatedAt: number;
  contact: Contact;
  canonicalJobId?: number;
  job?: { employer: string; title: string };
  application?: { id: number; submittedAt?: number; latestEvent?: string };
  status: ThreadStatus;
  followUpAt?: number;
  followUpDue: boolean;
  lastSentAt?: number;
  repliedAt?: number;
  messages: OutreachMessage[];
  events: OutreachEvent[];
};

type JobContext = { id: number; employer: string; title: string; description: string };

/** Starts (or reuses) the thread with a contact about a role and drafts the first message. */
export function startOutreach(contactId: number, canonicalJobId: number, database: Database.Database = getDb()) {
  const contact = getContact(contactId, database);
  if (!contact) throw new Error("Contact not found");
  const job = getJobContext(database, canonicalJobId);
  if (contact.employerKey !== employerKeyOf(database, canonicalJobId)) {
    throw new Error(`${contact.name ?? contact.email} is not a contact at ${job.employer}`);
  }
  const now = Date.now();
  database
    .prepare(
      `INSERT INTO outreach_threads (created_at, updated_at, contact_id, canonical_job_id, application_id, status)
       VALUES (?, ?, ?, ?, ?, 'drafting')
       ON CONFLICT(contact_id, canonical_job_id) DO NOTHING`
    )
    .run(now, now, contactId, canonicalJobId, applicationIdFor(database, canonicalJobId));
  const thread = database
    .prepare("SELECT id FROM outreach_threads WHERE contact_id = ? AND canonical_job_id = ?")
    .get(contactId, canonicalJobId) as { id: number };
  if (!latestMessage(database, thread.id)) generateDraft(thread.id, "initial", database);
  return getOutreachThread(thread.id, database)!;
}

/** Generates a new draft version for the thread from the role and approved evidence. */
export function generateDraft(threadId: number, purpose: OutreachPurpose | undefined, database: Database.Database = getDb()) {
  const thread = threadRow(database, threadId);
  if (!thread.canonical_job_id) throw new Error("This thread is not tied to a role");
  const contact = getContact(thread.contact_id, database)!;
  const job = getJobContext(database, thread.canonical_job_id);
  const evidence = getApprovedEvidence(database);
  if (evidence.length === 0) throw new Error("No approved evidence. Approve resume evidence before drafting outreach.");
  const resolvedPurpose = purpose ?? (thread.last_sent_at ? "follow_up" : "initial");
  const previouslyUsed = new Set(
    messagesFor(database, threadId)
      .filter((message) => message.status === "sent")
      .flatMap((message) => message.claims.flatMap((claim) => claim.citations.map((citation) => citation.evidenceKey)))
  );
  const applied = Boolean(applicationIdFor(database, thread.canonical_job_id));
  const draft = composeOutreachDraft({ job, contact, evidence, purpose: resolvedPurpose, applied, exclude: previouslyUsed });
  return appendMessage(database, threadId, { ...draft, purpose: resolvedPurpose, origin: "generated" }, job, evidence);
}

/** Saves a user edit as a new version; the edit is validated like a generated draft. */
export function saveDraftEdit(threadId: number, input: { subject: string; body: string }, database: Database.Database = getDb()) {
  const thread = threadRow(database, threadId);
  const previous = latestMessage(database, threadId);
  if (!input.body.trim()) throw new Error("The draft body is empty");
  const job = thread.canonical_job_id ? getJobContext(database, thread.canonical_job_id) : undefined;
  const evidence = getApprovedEvidence(database);
  return appendMessage(
    database,
    threadId,
    {
      subject: input.subject.trim() || previous?.subject || "Outreach",
      body: input.body.replace(/\r\n/g, "\n").trim(),
      claims: [],
      purpose: previous?.purpose ?? "initial",
      origin: "user",
    },
    job,
    evidence
  );
}

/**
 * Marks the latest draft as sent. Drafts with unsupported claims are refused
 * unless the user acknowledges them.
 */
export function markSent(
  threadId: number,
  options: { sentAt?: number; followUpDays?: number; acknowledgeIssues?: boolean } = {},
  database: Database.Database = getDb()
) {
  const thread = threadRow(database, threadId);
  const message = latestMessage(database, threadId);
  if (!message || message.status !== "draft") throw new Error("There is no unsent draft on this thread");
  if (message.validation.issueCount > 0 && !options.acknowledgeIssues) {
    throw new Error(
      `The draft has ${message.validation.issueCount} unsupported claim(s); edit it or acknowledge the issues to send`
    );
  }
  const sentAt = options.sentAt ?? Date.now();
  const followUpAt = sentAt + (options.followUpDays ?? DEFAULT_FOLLOW_UP_DAYS) * DAY;
  const transaction = database.transaction(() => {
    database.prepare("UPDATE outreach_messages SET status = 'sent', sent_at = ? WHERE id = ?").run(sentAt, message.id);
    database
      .prepare(
        `UPDATE outreach_threads SET status = CASE WHEN status = 'replied' THEN 'replied' ELSE 'sent' END,
           last_sent_at = ?, follow_up_at = ?, application_id = COALESCE(application_id, ?), updated_at = ?
         WHERE id = ?`
      )
      .run(sentAt, followUpAt, thread.canonical_job_id ? applicationIdFor(database, thread.canonical_job_id) : null, Date.now(), threadId);
    insertEvent(database, threadId, thread.last_sent_at ? "follow_up_sent" : "sent", sentAt, message.id, null);
  });
  transaction();
  return getOutreachThread(threadId, database)!;
}

/** Records a reply, no response, or closing the thread. */
export function recordOutreachEvent(
  threadId: number,
  input: { type: "reply" | "no_response" | "closed"; occurredAt?: number; notes?: string },
  database: Database.Database = getDb()
) {
  const thread = threadRow(database, threadId);
  if (input.type === "reply" && !thread.last_sent_at) throw new Error("Record a reply after the message is sent");
  const occurredAt = input.occurredAt ?? Date.now();
  const transaction = database.transaction(() => {
    insertEvent(database, threadId, input.type, occurredAt, null, input.notes?.trim() || null);
    if (input.type === "reply") {
      database
        .prepare(
          `UPDATE outreach_threads SET status = 'replied', replied_at = COALESCE(replied_at, ?), follow_up_at = NULL, updated_at = ?
           WHERE id = ?`
        )
        .run(occurredAt, Date.now(), threadId);
    } else {
      database
        .prepare("UPDATE outreach_threads SET status = 'closed', follow_up_at = NULL, updated_at = ? WHERE id = ?")
        .run(Date.now(), threadId);
    }
  });
  transaction();
  return getOutreachThread(threadId, database)!;
}

export function setFollowUp(threadId: number, followUpAt: number | null, database: Database.Database = getDb()) {
  threadRow(database, threadId);
  database
    .prepare("UPDATE outreach_threads SET follow_up_at = ?, updated_at = ? WHERE id = ?")
    .run(followUpAt, Date.now(), threadId);
  return getOutreachThread(threadId, database)!;
}

/** Contacts, threads, and the application for one role: what the outreach panel shows. */
export function getOutreachForJob(canonicalJobId: number, database: Database.Database = getDb()) {
  const family = canonicalFamily(database, canonicalJobId);
  const threadIds = database
    .prepare(
      `SELECT id FROM outreach_threads WHERE canonical_job_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC`
    )
    .all(JSON.stringify(family)) as Array<{ id: number }>;
  const contacts: JobContact[] = listContactsForJob(canonicalJobId, database);
  return {
    canonicalJobId,
    job: getJobContext(database, canonicalJobId),
    contacts,
    threads: threadIds.map((row) => getOutreachThread(row.id, database)!),
    applicationId: applicationIdFor(database, canonicalJobId) ?? undefined,
  };
}

export function listOutreachThreads(
  options: { status?: ThreadStatus; due?: boolean; now?: number } = {},
  database: Database.Database = getDb()
) {
  const now = options.now ?? Date.now();
  const rows = database
    .prepare(
      `SELECT id FROM outreach_threads
       WHERE (? IS NULL OR status = ?)
         AND (? = 0 OR (status = 'sent' AND follow_up_at IS NOT NULL AND follow_up_at <= ?))
       ORDER BY COALESCE(follow_up_at, updated_at) ASC`
    )
    .all(options.status ?? null, options.status ?? null, options.due ? 1 : 0, now) as Array<{ id: number }>;
  return rows.map((row) => getOutreachThread(row.id, database, now)!);
}

export function getOutreachThread(threadId: number, database: Database.Database = getDb(), now = Date.now()): OutreachThread | null {
  const row = database.prepare("SELECT * FROM outreach_threads WHERE id = ?").get(threadId) as ThreadRow | undefined;
  if (!row) return null;
  // Link the application if the user applied after reaching out.
  if (!row.application_id && row.canonical_job_id) {
    const applicationId = applicationIdFor(database, row.canonical_job_id);
    if (applicationId) {
      database.prepare("UPDATE outreach_threads SET application_id = ? WHERE id = ?").run(applicationId, row.id);
      row.application_id = applicationId;
    }
  }
  const job = row.canonical_job_id
    ? (database.prepare("SELECT employer, title FROM canonical_jobs WHERE id = ?").get(row.canonical_job_id) as
        | { employer: string; title: string }
        | undefined)
    : undefined;
  const application = row.application_id
    ? (database
        .prepare(
          `SELECT a.id, a.submitted_at,
             (SELECT event_type FROM application_events e WHERE e.application_id = a.id ORDER BY occurred_at DESC, id DESC LIMIT 1) AS latest
           FROM applications a WHERE a.id = ?`
        )
        .get(row.application_id) as { id: number; submitted_at: number | null; latest: string | null } | undefined)
    : undefined;
  const events = database
    .prepare("SELECT * FROM outreach_events WHERE thread_id = ? ORDER BY occurred_at ASC, id ASC")
    .all(threadId) as Array<{ id: number; event_type: OutreachEventType; occurred_at: number; message_id: number | null; notes: string | null }>;
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    contact: getContact(row.contact_id, database)!,
    canonicalJobId: row.canonical_job_id ?? undefined,
    job,
    application: application
      ? { id: application.id, submittedAt: application.submitted_at ?? undefined, latestEvent: application.latest ?? undefined }
      : undefined,
    status: row.status,
    followUpAt: row.follow_up_at ?? undefined,
    followUpDue: row.status === "sent" && row.follow_up_at !== null && row.follow_up_at <= now,
    lastSentAt: row.last_sent_at ?? undefined,
    repliedAt: row.replied_at ?? undefined,
    messages: messagesFor(database, threadId),
    events: events.map((event) => ({
      id: event.id,
      eventType: event.event_type,
      occurredAt: event.occurred_at,
      messageId: event.message_id ?? undefined,
      notes: event.notes ?? undefined,
    })),
  };
}

/**
 * Builds a short message. Statements about the candidate are approved
 * evidence statements, verbatim, chosen by how well they match the role's
 * requirements; everything else is about the role or the request.
 */
export function composeOutreachDraft(input: {
  job: JobContext;
  contact: Pick<Contact, "name" | "relevance">;
  evidence: EvidenceRecord[];
  purpose: OutreachPurpose;
  applied: boolean;
  exclude?: Set<string>;
}) {
  const { job, contact, evidence, purpose, applied } = input;
  const requirements = extractRequirements(job.description);
  const ranked = rankBullets(matchRequirements(requirements, evidence), evidence, job.description);
  const byKey = new Map(evidence.map((record) => [record.evidenceKey, record]));
  const fresh = ranked.filter((bullet) => !input.exclude?.has(bullet.evidenceKey));
  const pool = fresh.length ? fresh : ranked;
  const highlights = pool.slice(0, purpose === "initial" ? 2 : 1).map((bullet) => {
    const record = byKey.get(bullet.evidenceKey)!;
    return { text: trimSentence(record.statement), citations: [{ evidenceKey: record.evidenceKey, version: record.version }] };
  });

  const current = currentRole(evidence);
  const claims: DraftClaim[] = [];
  if (current) claims.push(current);
  claims.push(...highlights);

  const name = evidence.find((record) => record.kind === "identity" && record.fields.field === "name")?.fields.value;
  const firstName = contact.name?.split(/\s+/)[0];
  const greeting = `Hi ${firstName ?? "there"},`;
  const role = `the ${job.title} role at ${job.employer}`;
  const why =
    contact.relevance === "recruiter"
      ? "since you're recruiting for the team"
      : contact.relevance === "hiring_manager"
        ? "since the role is on your team"
        : contact.relevance === "recruiting_inbox"
          ? "to make sure my application reaches the right person"
          : "since you work there";

  // Colleagues can refer; people who run the hiring are asked about the role.
  const canRefer = contact.relevance === "team_member" || contact.relevance === "other";
  const ask = !canRefer
    ? "Would you be open to a short conversation about the role, or could you point me to the right person on the hiring team?"
    : applied
      ? "Would you be open to putting in a word with the hiring team? If not, a pointer to the right person would still help."
      : "Would you be open to referring me? If not, a pointer to the right person on the hiring team would still help.";

  const lines: string[] = [greeting, ""];
  if (purpose === "initial") {
    lines.push(`I ${applied ? "applied for" : "am applying for"} ${role} and wanted to reach out ${why}.`);
  } else {
    lines.push(`I wanted to follow up on my earlier note about ${role}.`);
  }
  if (current) lines.push("", current.text);
  if (highlights.length) {
    lines.push("", purpose === "initial" ? "A few things from my background that match the role:" : "One more relevant example:");
    for (const highlight of highlights) lines.push(`- ${highlight.text}`);
  }
  lines.push(
    "",
    purpose === "initial"
      ? ask
      : "I'm still very interested and happy to share anything else that would help.",
    "",
    "Thanks,",
    name ?? ""
  );

  return {
    subject: purpose === "initial" ? `${job.title} role at ${job.employer}` : `Following up: ${job.title} at ${job.employer}`,
    body: lines.join("\n").trim(),
    claims,
  };
}

/**
 * Validates a message against approved evidence. Lines about the candidate
 * (first person with an accomplishment, technology, figure, or date) must be
 * stated by an approved evidence record; technologies, figures, and dates
 * must appear in evidence unless they come from the role itself.
 */
export function validateOutreachText(
  body: string,
  evidence: EvidenceRecord[],
  context: { jobText?: string; knownClaims?: DraftClaim[] } = {}
): OutreachValidation {
  const facts = buildFactSets(evidence);
  const jobTechnologies = new Set(findTechnologies(context.jobText ?? ""));
  const jobDates = new Set(findDates(context.jobText ?? ""));
  const known = new Map((context.knownClaims ?? []).map((claim) => [claim.text, claim.citations]));
  const claims: OutreachValidation["claims"] = [];
  const issues: ValidationIssue[] = [];
  const lines = body.split(/\n/).map((line) => line.trim()).filter(Boolean);

  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/^[-*•]\s*/, "");
    const lineIssues: ValidationIssue[] = [];
    for (const technology of findTechnologies(line)) {
      if (!facts.technologies.has(technology) && !jobTechnologies.has(technology)) {
        lineIssues.push({ type: "unsupported_technology", value: technology, message: `${technology} is not in approved evidence` });
      }
    }
    for (const metric of findMetrics(line)) {
      if (!facts.metrics.has(normalizeMetric(metric))) {
        lineIssues.push({ type: "unsupported_metric", value: metric, message: `The figure "${metric}" is not in approved evidence` });
      }
    }
    for (const date of findDates(line)) {
      const supported = date.length === 4 ? facts.years.has(date) : facts.dates.has(date);
      if (!supported && !jobDates.has(date)) {
        lineIssues.push({ type: "unsupported_date", value: date, message: `Date ${date} is not in approved evidence` });
      }
    }

    const isSignOff = index === lines.length - 1 && /^thanks,?$|^best,?$|^regards,?$/i.test(lines[index - 1] ?? "");
    if (isSignOff && facts.names.length && !facts.names.includes(collapse(line))) {
      lineIssues.push({ type: "name_mismatch", value: line, message: `Signed "${line}", which is not the approved name` });
    }

    const isBulletLine = /^[-*•]\s/.test(raw);
    if (isBulletLine || isCandidateClaim(line)) {
      const citations = known.get(line) ?? citeEvidence(line, evidence);
      if (citations.length === 0) {
        lineIssues.push({ type: "unsupported_claim", value: line, message: "No approved evidence states this claim" });
      }
      claims.push({ text: line, citations, issues: lineIssues });
    } else if (lineIssues.length) {
      claims.push({ text: line, citations: [], issues: lineIssues });
    }
    issues.push(...lineIssues);
  }
  return {
    status: issues.length ? "issues" : "consistent",
    claims,
    issues,
    issueCount: issues.length,
    disclaimer: VALIDATION_DISCLAIMER,
  };
}

const FIRST_PERSON = /\b(I|I'm|I’m|I've|I’ve|my|me|we)\b/;
const ACCOMPLISHMENT =
  /\b(built|build|led|lead|designed|implemented|developed|shipped|created|reduced|improved|increased|wrote|launched|migrated|optimized|architected|automated|scaled|worked|work|working|interned|graduated|studied|experience|engineer|intern|years?)\b/i;
// Lines that are about the role or the request, never about the candidate.
const ROLE_OR_REQUEST = /\b(applied for|applying for|reach out|follow up|following up|interested|conversation|point me|right person|happy to share|background that match|relevant example)\b/i;

function isCandidateClaim(line: string) {
  return FIRST_PERSON.test(line) && ACCOMPLISHMENT.test(line) && !ROLE_OR_REQUEST.test(line);
}

function currentRole(evidence: EvidenceRecord[]): DraftClaim | null {
  const experiences = evidence
    .filter((record) => record.kind === "experience" && record.fields.title && record.fields.employer)
    .sort((a, b) => endKey(b.fields.endDate).localeCompare(endKey(a.fields.endDate)));
  const latest = experiences[0];
  if (!latest) return null;
  const tense = latest.fields.endDate === "present" ? "I'm currently" : "Most recently I was";
  return {
    text: `${tense} a ${latest.fields.title} at ${latest.fields.employer}.`,
    citations: [{ evidenceKey: latest.evidenceKey, version: latest.version }],
  };
}

function endKey(value: string | undefined) {
  if (!value) return "0000";
  return value === "present" ? "9999" : value;
}

function trimSentence(statement: string) {
  const text = statement.trim();
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function appendMessage(
  database: Database.Database,
  threadId: number,
  draft: { subject: string; body: string; claims: DraftClaim[]; purpose: OutreachPurpose; origin: "generated" | "user" },
  job: JobContext | undefined,
  evidence: EvidenceRecord[]
) {
  const validation = validateOutreachText(draft.body, evidence, {
    jobText: job ? `${job.title}\n${job.employer}\n${job.description}` : "",
    knownClaims: draft.claims,
  });
  const claims = validation.claims.map(({ text, citations }) => ({ text, citations }));
  const now = Date.now();
  const transaction = database.transaction(() => {
    const version =
      ((database.prepare("SELECT MAX(version) AS version FROM outreach_messages WHERE thread_id = ?").get(threadId) as {
        version: number | null;
      }).version ?? 0) + 1;
    database.prepare("UPDATE outreach_messages SET status = 'superseded' WHERE thread_id = ? AND status = 'draft'").run(threadId);
    database
      .prepare(
        `INSERT INTO outreach_messages (created_at, thread_id, version, purpose, subject, body, claims_json, validation_json, origin, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft')`
      )
      .run(now, threadId, version, draft.purpose, draft.subject, draft.body, JSON.stringify(claims), JSON.stringify(validation), draft.origin);
    database.prepare("UPDATE outreach_threads SET updated_at = ? WHERE id = ?").run(now, threadId);
  });
  transaction();
  return getOutreachThread(threadId, database)!;
}

function insertEvent(
  database: Database.Database,
  threadId: number,
  type: OutreachEventType,
  occurredAt: number,
  messageId: number | null,
  notes: string | null
) {
  database
    .prepare(
      `INSERT INTO outreach_events (created_at, thread_id, message_id, event_type, occurred_at, notes)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(Date.now(), threadId, messageId, type, occurredAt, notes);
}

type ThreadRow = {
  id: number;
  created_at: number;
  updated_at: number;
  contact_id: number;
  canonical_job_id: number | null;
  application_id: number | null;
  status: ThreadStatus;
  follow_up_at: number | null;
  last_sent_at: number | null;
  replied_at: number | null;
};

function threadRow(database: Database.Database, threadId: number) {
  const row = database.prepare("SELECT * FROM outreach_threads WHERE id = ?").get(threadId) as ThreadRow | undefined;
  if (!row) throw new Error("Outreach thread not found");
  return row;
}

function messagesFor(database: Database.Database, threadId: number): OutreachMessage[] {
  const rows = database
    .prepare("SELECT * FROM outreach_messages WHERE thread_id = ? ORDER BY version ASC")
    .all(threadId) as Array<{
    id: number;
    created_at: number;
    version: number;
    purpose: OutreachPurpose;
    subject: string;
    body: string;
    claims_json: string;
    validation_json: string;
    origin: "generated" | "user";
    status: OutreachMessage["status"];
    sent_at: number | null;
  }>;
  return rows.map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    version: row.version,
    purpose: row.purpose,
    subject: row.subject,
    body: row.body,
    claims: JSON.parse(row.claims_json) as DraftClaim[],
    validation: JSON.parse(row.validation_json) as OutreachValidation,
    origin: row.origin,
    status: row.status,
    sentAt: row.sent_at ?? undefined,
  }));
}

function latestMessage(database: Database.Database, threadId: number) {
  return messagesFor(database, threadId).at(-1);
}

function getJobContext(database: Database.Database, canonicalJobId: number): JobContext {
  const job = database
    .prepare(
      `SELECT c.id, c.employer, c.title, COALESCE(r.description, j.description_snippet, '') AS description
       FROM canonical_jobs c
       LEFT JOIN job_recommendations r ON r.canonical_job_id = c.id
       LEFT JOIN monitored_jobs j ON j.id = c.primary_source_job_id
       WHERE c.id = ?`
    )
    .get(canonicalJobId) as JobContext | undefined;
  if (!job) throw new Error("Job not found");
  return job;
}

function employerKeyOf(database: Database.Database, canonicalJobId: number) {
  return (database.prepare("SELECT employer_key FROM canonical_jobs WHERE id = ?").get(canonicalJobId) as { employer_key: string })
    .employer_key;
}

function applicationIdFor(database: Database.Database, canonicalJobId: number) {
  const family = canonicalFamily(database, canonicalJobId);
  const row = database
    .prepare("SELECT id FROM applications WHERE canonical_job_id IN (SELECT value FROM json_each(?)) LIMIT 1")
    .get(JSON.stringify(family)) as { id: number } | undefined;
  return row?.id ?? null;
}
