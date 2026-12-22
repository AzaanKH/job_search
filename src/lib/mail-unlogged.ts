// Applications the mailbox knows about but the app does not: a "thanks for
// applying" receipt or a rejection for a role that was never logged, usually
// because the application went through Simplify or an employer's site
// directly. They are offered on Applications; nothing is logged until the
// user says so.

import type Database from "better-sqlite3";
import type { ApplicationChannel } from "@/lib/application-channels";
import { fillMissingChannels, logApplication, recordApplicationEvent } from "@/lib/applications";
import { getDb } from "@/lib/db";
import { normalizeEmployerKey, normalizeTitleKey } from "@/lib/job-identity";
import { getCompanyForSync, storeCompanyJobs, upsertCompany } from "@/lib/job-store";
import { guessEmployer } from "@/lib/mail-alerts";
import {
  MAIL_EVENT_SOURCE,
  classifyMessage,
  isApplicationReceipt,
  loadMailApplications,
  matchApplication,
  type MailApplication,
  type MailMessage,
} from "@/lib/mail-outcomes";

export type UnloggedKind = "applied" | "rejected";

export type UnloggedFinding = {
  kind: UnloggedKind;
  employer: string;
  /** Empty when the message does not name the role. */
  title: string;
};

/** Words that make a phrase a job title rather than a company. */
const ROLE = /\b(engineer\w*|developer|intern\w*|analyst|scientist|designer|architect|researcher|programmer|swe|sde|co-?op|new grad\w*|apprentice\w*|fellow\w*|associate|manager|specialist|technician|consultant)\b/i;
/** Hiring systems and mail relays that send on an employer's behalf. */
const VENDOR =
  /(workable|workday|avature|greenhouse|lever|ashby|icims|smartrecruiters|jobvite|successfactors|taleo|oracle|rippling|bamboohr|simplify|gem\b|no-?reply|do-?not-?reply|notifications?|@|talent acquisition|careers? team|recruiting team|hiring team|^early careers?$|university (?:recruiting|programs?)|leadership program)/i;
/** Job alerts and recommendations mention applying without being one. */
const JOB_ALERT = /\b(job alerts?|new jobs?\b|might (?:interest|be a fit)|jobs? (?:for you|you may like)|recommended (?:jobs?|for you)|opportunities for you|similar jobs|invited to try)\b/i;

const SUBJECT_EMPLOYER =
  /\b(?:applying|applied|application|apply|interest)\s+(?:(?:in joining(?: the team)?|to join)\s+)?(?:to|at|with|in)\s+(?:joining\s+)?(?:the team at\s+)?([A-Z0-9][^!|\n:]{0,60}?)\s*(?:$|[!|:]|\s[-–—]\s|,\s+[A-Z][a-z]+!?\s*$|\.\s*$)/;
const BODY_EMPLOYER =
  /\b(?:applying|applied|application|interest)\s+(?:to|at|with|in)\s+(?:joining\s+)?(?:the team at\s+)?([A-Z][\w&.'’-]*(?:\s+(?:[A-Z][\w&.'’-]*|of|and|&)){0,3})|\b(?:position|role|opportunity|internship|team|careers?) (?:at|with) ([A-Z][\w&.'’-]*(?:\s+[A-Z][\w&.'’-]*){0,3})/;

const TITLE_PATTERNS = [
  /\bapplication (?:for|to) (?:the |our |a |an )?(?:position of |role of )?["“']?([A-Z0-9][^\n"”!?|]{2,110}?)["”']?(?: at | with | position\b| role\b| opening\b|[.!\n]|\s[-–—|]\s|$)/,
  /\b(?:applying|applied) (?:for|to) (?:the |our |a |an )?["“']?([A-Z0-9][^\n"”!?|]{2,110}?)["”']? (?:position|role|opening|internship|job|req\w*)\b/,
  /\b(?:position|role) of ["“']?([A-Z0-9][^\n"”!?]{2,110}?)["”']?(?:[.!\n]| at | with )/,
  // "your interest in AI Backend Engineer at Pier Systems"
  /\binterest in (?:the |our )?["“']?([A-Z0-9][^\n"”!?]{2,110}?)["”']? (?:position|role|opening|at|with)\b/,
  /\bfor the ["“']?([A-Z0-9][^\n"”!?]{2,110}?)["”']? (?:position|role|opening|internship)\b/,
];

export function findUnloggedApplication(message: MailMessage, applications: MailApplication[]): UnloggedFinding | null {
  if (JOB_ALERT.test(message.subject)) return null;
  const classification = classifyMessage(message);
  const kind: UnloggedKind | null =
    classification?.type === "rejection" ? "rejected" : !classification && isApplicationReceipt(message) ? "applied" : null;
  if (!kind) return null;
  // The logged employer when the sender or subject names it; otherwise the one the mail names.
  const match = matchApplication(message, applications);
  const employer = match && !match.bodyOnly ? match.application.employer : receiptEmployer(message);
  if (!employer) return null;
  const title = roleTitle(message, employer);
  // Mail about a logged application is the outcome reader's. Mail from the
  // same employer naming a role never logged there ("Product Owner" when only
  // "Software Engineer" is) is another application, and is offered.
  const employerKey = squash(normalizeEmployerKey(employer));
  const logged = applications.filter((application) => squash(normalizeEmployerKey(application.employer)) === employerKey);
  if (logged.length > 0 && (!title || logged.some((application) => sameRole(application.title, title)))) return null;
  return { kind, employer, title };
}

/**
 * The one routing decision between the two mail readers: a message offered
 * here is not also offered as an outcome of a logged role, so one email never
 * asks for two different answers.
 */
export function isUnloggedApplicationMail(message: MailMessage, applications: MailApplication[]) {
  return findUnloggedApplication(message, applications) !== null;
}

/** The company the receipt is from: the subject first, then the body, then the sender. */
export function receiptEmployer(message: Pick<MailMessage, "subject" | "text" | "fromName" | "fromAddress">) {
  const fromSubject = cleanEmployer(message.subject.match(SUBJECT_EMPLOYER)?.[1]);
  if (fromSubject) return fromSubject;
  const body = message.text.slice(0, 1500).match(BODY_EMPLOYER);
  const fromBody = cleanEmployer(body?.[1] ?? body?.[2]);
  if (fromBody) return fromBody;
  return cleanEmployer(guessEmployer(message));
}

function cleanEmployer(value: string | undefined) {
  if (!value) return null;
  // "Harbor Labs.\nWe appreciate...", "Pier Systems. Your application...",
  // "Quillfield has been received", "Quillfield and the role", "Quillfield's Graduate Program"
  const name = value
    .split(/\n|\.\s|!|\s+has been\b|\s+(?:and|for)\s+(?:the|for|giving|consider)\b|['’]s\s/)[0]
    .replace(/^(?:the team at|joining|thank you from)\s+/i, "")
    .replace(/(?:\s+(?:and|of|&))+$/i, "")
    .replace(/[\s.,:;'’🐰-]+$/u, "")
    .trim();
  if (name.length < 2 || name.length > 60) return null;
  if (!/^[A-Z0-9]/.test(name) || ROLE.test(name) || VENDOR.test(name)) return null;
  if (/^(?:our|the|your|us|this|a|an|you)\b/i.test(name)) return null;
  return name;
}

/** The role, when a subject segment or a sentence names it. */
export function roleTitle(message: Pick<MailMessage, "subject" | "text">, employer: string) {
  const employerKey = normalizeEmployerKey(employer);
  // "Harbor Labs - Software Engineer (Entry Level) - Application Received"
  for (const segment of message.subject.split(/\s+[-–—|]\s+/)) {
    const candidate = cleanTitle(segment);
    if (
      candidate &&
      !/\b(?:appl(?:y|ying|ied|ication)|thank|received|status|update|interest|confirmation)\b/i.test(candidate) &&
      normalizeEmployerKey(candidate) !== employerKey
    ) {
      return candidate;
    }
  }
  for (const text of [message.subject, message.text.slice(0, 2000)]) {
    for (const pattern of TITLE_PATTERNS) {
      const candidate = cleanTitle(text.match(pattern)?.[1]);
      if (candidate) return candidate;
    }
  }
  return "";
}

function cleanTitle(value: string | undefined) {
  if (!value) return "";
  const title = value
    .replace(/\s+/g, " ")
    // "Harbor Labs and the Junior Software Engineer": the role comes after "the".
    .replace(/^.*?\b(?:and|for) the\s+/i, "")
    // The sentence goes on: "…(Remote), and we are delighted", "… job was submitted", "… at Harbor Labs".
    .replace(/\s+opportunity$/i, "")
    .split(/,?\s+and\s+(?:we|consider\w*|for|giving|thank\w*)\b|\s+(?:job )?(?:was|is)\s+(?:submitted|received)\b|\s+has been\b|\s+at\s+[A-Z]/)[0]
    .replace(/^(?:the|our|a|an)\s+/i, "")
    .replace(/^[A-Z][\w.&-]*['’]s\s+/, "")
    // Requisition numbers: "R-10423 Associate Data Engineer I"
    .replace(/^[A-Z]{0,2}-?\d[\d-]{3,}\s+/, "")
    .replace(/[^\p{L}\p{N})\]]+$/u, "")
    .trim();
  if (title.length < 3 || title.length > 120 || !ROLE.test(title)) return "";
  return title;
}

// ---------------------------------------------------------------------------
// Storage

type Row = {
  id: number;
  employer: string;
  employer_key: string;
  title: string;
  title_key: string;
  applied_at: number | null;
  rejected_at: number | null;
  rejection_message_id: string | null;
  canonical_job_id: number | null;
  message_ids_json: string;
  subject: string;
  sender: string;
  status: string;
  application_id: number | null;
};

export type UnloggedApplication = {
  id: number;
  employer: string;
  title: string;
  appliedAt: number | null;
  rejectedAt: number | null;
  /** A stored posting for the same role, which logging will use. */
  posting: { canonicalJobId: number; title: string } | null;
  subject: string;
  sender: string;
  messages: number;
};

/**
 * Turns messages into suggestions, one per employer and role. A role first
 * seen in a receipt and later in a rejection stays one suggestion with both
 * dates; a message is only ever counted once.
 */
export function recordUnloggedApplications(
  messages: MailMessage[],
  options: { dryRun?: boolean; now?: number } = {},
  database: Database.Database = getDb()
) {
  const now = options.now ?? Date.now();
  const applications = loadMailApplications(database);
  const rows = database.prepare("SELECT * FROM mail_application_suggestions").all() as Row[];
  const seen = new Set(rows.flatMap((row) => JSON.parse(row.message_ids_json) as string[]));
  // A message already accepted as an outcome of a logged role was settled by the user.
  for (const row of database
    .prepare("SELECT external_id AS id FROM application_events WHERE source = ? AND external_id IS NOT NULL")
    .all(MAIL_EVENT_SOURCE) as Array<{ id: string }>) {
    seen.add(row.id);
  }
  const insert = database.prepare(
    `INSERT INTO mail_application_suggestions
       (created_at, updated_at, employer, employer_key, title, title_key, applied_at, rejected_at, rejection_message_id,
        canonical_job_id, message_ids_json, subject, sender)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const update = database.prepare(
    `UPDATE mail_application_suggestions SET updated_at = ?, employer = ?, title = ?, title_key = ?, applied_at = ?, rejected_at = ?,
       rejection_message_id = ?, canonical_job_id = ?, message_ids_json = ?, subject = ?, sender = ?
     WHERE id = ?`
  );
  const result = { found: 0, updated: 0, settled: 0 };
  let nextTempId = -1;
  const settle = database.prepare(
    "UPDATE mail_application_suggestions SET status = 'logged', application_id = ?, resolved_at = ?, updated_at = ? WHERE id = ?"
  );
  // A message already offered, accepted or dismissed as an outcome is left as it is.
  const offerRejection = database.prepare(
    `INSERT INTO mail_outcome_suggestions (created_at, application_id, event_type, occurred_at, message_id, sender, subject, reason)
     VALUES (?, ?, 'rejection', ?, ?, ?, ?, 'Found in email before you logged this role') ON CONFLICT(message_id) DO NOTHING`
  );

  database.transaction(() => {
    // A role logged by hand since it was suggested is settled here, so its
    // mail is answered only as that application's outcome from now on.
    for (const row of rows) {
      if (row.status !== "pending") continue;
      const logged = applications.filter((application) => squash(normalizeEmployerKey(application.employer)) === squash(row.employer_key));
      const same = row.title ? logged.filter((application) => sameRole(application.title, row.title)) : logged;
      if (same.length !== 1) continue;
      result.settled += 1;
      if (options.dryRun) continue;
      settle.run(same[0].id, now, now, row.id);
      row.status = "logged";
      // Its rejection is offered as that application's outcome, even once the email is past the rescan window.
      if (row.rejected_at && row.rejection_message_id && !same[0].outcomes.includes("rejection")) {
        offerRejection.run(now, same[0].id, Math.max(row.rejected_at, same[0].submittedAt ?? 0), row.rejection_message_id, row.sender, row.subject);
      }
    }

    for (const message of [...messages].sort((a, b) => a.date - b.date)) {
      if (!message.messageId || seen.has(message.messageId)) continue;
      const finding = findUnloggedApplication(message, applications);
      if (!finding) continue;
      seen.add(message.messageId);
      const employerKey = normalizeEmployerKey(finding.employer);
      const titleKey = finding.title ? normalizeTitleKey(finding.title) : "";
      if (!employerKey) continue;

      // "Harborlabs" (from a mail domain) is "Harbor Labs".
      const sameEmployer = rows.filter((row) => squash(row.employer_key) === squash(employerKey));
      let row = sameEmployer.find((candidate) => candidate.title_key === titleKey);
      if (!row) {
        const titled = sameEmployer.filter((candidate) => candidate.title_key);
        const untitled = sameEmployer.filter((candidate) => !candidate.title_key && candidate.status === "pending");
        // "Update from Acme" with no role belongs to the one Acme role on file;
        // a receipt that does name it fills in an earlier one that did not.
        if (!titleKey && titled.length === 1) row = titled[0];
        else if (titleKey && untitled.length === 1 && titled.length === 0) row = untitled[0];
      }
      // A role logged since, or set aside: the outcome reader or the user has it.
      if (row && row.status !== "pending") continue;

      const sender = (message.fromName || message.fromAddress).slice(0, 200);
      if (row) {
        const ids = [...(JSON.parse(row.message_ids_json) as string[]), message.messageId];
        // A name written out ("Harbor Labs") reads better than a domain ("Harborlabs").
        if (/\s/.test(finding.employer) && !/\s/.test(row.employer)) row.employer = finding.employer.slice(0, 120);
        if (titleKey && !row.title_key) {
          row.title = finding.title;
          row.title_key = titleKey;
        }
        if (finding.kind === "applied") row.applied_at = Math.min(row.applied_at ?? message.date, message.date);
        else if (message.date >= (row.rejected_at ?? 0)) {
          row.rejected_at = message.date;
          row.rejection_message_id = message.messageId;
        }
        row.canonical_job_id = findPosting(employerKey, row.title, database);
        row.message_ids_json = JSON.stringify(ids);
        row.subject = message.subject.slice(0, 300);
        row.sender = sender;
        if (!options.dryRun && row.id > 0) {
          update.run(now, row.employer, row.title, row.title_key, row.applied_at, row.rejected_at, row.rejection_message_id, row.canonical_job_id,
            row.message_ids_json, row.subject, row.sender, row.id);
        }
        result.updated += 1;
        continue;
      }

      const created: Row = {
        id: 0,
        employer: finding.employer.slice(0, 120),
        employer_key: employerKey,
        title: finding.title.slice(0, 200),
        title_key: titleKey,
        applied_at: finding.kind === "applied" ? message.date : null,
        rejected_at: finding.kind === "rejected" ? message.date : null,
        rejection_message_id: finding.kind === "rejected" ? message.messageId : null,
        canonical_job_id: findPosting(employerKey, finding.title, database),
        message_ids_json: JSON.stringify([message.messageId]),
        subject: message.subject.slice(0, 300),
        sender,
        status: "pending",
        application_id: null,
      };
      created.id = options.dryRun
        ? nextTempId--
        : Number(
            insert.run(now, now, created.employer, created.employer_key, created.title, created.title_key, created.applied_at,
              created.rejected_at, created.rejection_message_id, created.canonical_job_id, created.message_ids_json, created.subject,
              created.sender).lastInsertRowid
          );
      rows.push(created);
      result.found += 1;
    }
  })();
  return result;
}

/**
 * Whether two titles name the same role: one's words all appear in the other.
 * Loose on purpose ("Software Engineer (Entry Level)" is "Software Engineer"),
 * so a logged role is not offered again; a missed one costs only a suggestion.
 */
function sameRole(a: string, b: string) {
  const words = (value: string) => new Set(normalizeTitleKey(value).split(" ").filter((word) => word.length > 1));
  const [small, large] = [words(a), words(b)].sort((x, y) => x.size - y.size);
  return small.size > 0 && [...small].every((word) => large.has(word));
}

function squash(key: string) {
  return key.replace(/ /g, "");
}

/**
 * A stored posting for the role that nobody has applied to through the app:
 * the same title, or one sharing nearly all its distinctive words when that
 * is the only close one.
 */
function findPosting(employerKey: string, title: string, database: Database.Database) {
  if (!title) return null;
  const titleKey = normalizeTitleKey(title);
  const candidates = database
    .prepare(
      `SELECT c.id, c.title, c.title_key AS titleKey FROM canonical_jobs c
       WHERE c.employer_key = ? AND c.merged_into_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.canonical_job_id = c.id)`
    )
    .all(employerKey) as Array<{ id: number; title: string; titleKey: string }>;
  const exact = candidates.find((candidate) => candidate.titleKey === titleKey);
  if (exact) return exact.id;
  const words = (value: string) => new Set(value.split(" ").filter((word) => word.length > 1));
  const wanted = words(titleKey);
  const scored = candidates
    .map((candidate) => {
      const have = words(candidate.titleKey);
      const shared = [...wanted].filter((word) => have.has(word)).length;
      return { id: candidate.id, score: shared / Math.max(wanted.size, have.size) };
    })
    .filter((candidate) => candidate.score >= 0.85)
    .sort((a, b) => b.score - a.score);
  return scored.length === 1 || (scored.length > 1 && scored[0].score > scored[1].score) ? scored[0].id : null;
}

export function listUnloggedApplications(database: Database.Database = getDb()): UnloggedApplication[] {
  const rows = database
    .prepare(
      `SELECT s.*, c.title AS posting_title FROM mail_application_suggestions s
       LEFT JOIN canonical_jobs c ON c.id = s.canonical_job_id
       WHERE s.status = 'pending'
       ORDER BY COALESCE(s.applied_at, s.rejected_at) DESC`
    )
    .all() as Array<Row & { posting_title: string | null }>;
  return rows.map((row) => ({
    id: row.id,
    employer: row.employer,
    title: row.title,
    appliedAt: row.applied_at,
    rejectedAt: row.rejected_at,
    posting: row.canonical_job_id && row.posting_title ? { canonicalJobId: row.canonical_job_id, title: row.posting_title } : null,
    subject: row.subject,
    sender: row.sender,
    messages: (JSON.parse(row.message_ids_json) as string[]).length,
  }));
}

export function countUnloggedApplications(database: Database.Database = getDb()) {
  return (database.prepare("SELECT COUNT(*) AS n FROM mail_application_suggestions WHERE status = 'pending'").get() as { n: number }).n;
}

export function dismissUnloggedApplication(id: number, database: Database.Database = getDb()) {
  const result = database
    .prepare("UPDATE mail_application_suggestions SET status = 'dismissed', resolved_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'")
    .run(Date.now(), Date.now(), id);
  if (!result.changes) throw new Error("Suggestion not found");
}

const STAND_IN_SOURCE_KEY = "email-applications";

/**
 * Logs the application: on the stored posting when there is one, otherwise on
 * a stand-in posting under a paused "Applications found in email" source, so
 * it never appears among matches. A rejection is recorded with its date, and
 * how you applied when you say so; mail does not show it.
 */
export function logUnloggedApplication(
  id: number,
  { applicationChannel }: { applicationChannel?: ApplicationChannel } = {},
  database: Database.Database = getDb()
) {
  const row = database.prepare("SELECT * FROM mail_application_suggestions WHERE id = ?").get(id) as Row | undefined;
  if (!row || row.status !== "pending") throw new Error("Suggestion not found");
  const submittedAt = row.applied_at ?? row.rejected_at ?? Date.now();

  const canonicalJobId = livePosting(row.canonical_job_id, database) ?? createStandIn(row, submittedAt, database);
  const existing = database.prepare("SELECT id FROM applications WHERE canonical_job_id = ?").get(canonicalJobId) as
    | { id: number }
    | undefined;
  const applicationId = existing?.id ?? logApplication(canonicalJobId, { submittedAt, applicationChannel }, database).id;
  if (existing && applicationChannel) fillMissingChannels([applicationId], applicationChannel, database);
  if (row.rejected_at) {
    recordApplicationEvent(
      applicationId,
      {
        type: "rejection",
        occurredAt: Math.max(row.rejected_at, submittedAt),
        source: MAIL_EVENT_SOURCE,
        externalId: row.rejection_message_id ?? undefined,
        notes: `From email: ${row.subject}`.slice(0, 300),
      },
      database
    );
  }
  database
    .prepare(
      "UPDATE mail_application_suggestions SET status = 'logged', application_id = ?, resolved_at = ?, updated_at = ? WHERE id = ?"
    )
    .run(applicationId, Date.now(), Date.now(), id);
  return applicationId;
}

function livePosting(canonicalJobId: number | null, database: Database.Database) {
  if (!canonicalJobId) return null;
  const job = database
    .prepare("SELECT id, merged_into_id, primary_source_job_id FROM canonical_jobs WHERE id = ?")
    .get(canonicalJobId) as { id: number; merged_into_id: number | null; primary_source_job_id: number | null } | undefined;
  if (!job?.primary_source_job_id) return null;
  return job.merged_into_id ?? job.id;
}

function createStandIn(row: Row, submittedAt: number, database: Database.Database) {
  const { id } = upsertCompany({
    company: "Applications found in email",
    careersUrl: "https://mail.google.com/",
    atsType: "custom",
    sourceCompanyKey: STAND_IN_SOURCE_KEY,
    priority: 3,
    active: false,
    notes: "Stand-in postings for applications logged from email receipts. Never synced.",
  });
  const company = getCompanyForSync(id);
  if (!company) throw new Error("Could not create the email applications source");
  const externalJobId = `email:${row.employer_key}:${row.title_key || "role-not-stated"}`;
  const firstMessage = (JSON.parse(row.message_ids_json) as string[])[0] ?? "";
  storeCompanyJobs(
    company,
    [
      {
        externalJobId,
        title: row.title || "Role not stated in email",
        employer: row.employer,
        location: "Unknown",
        url: `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`rfc822msgid:${firstMessage.replace(/^<|>$/g, "")}`)}`,
        sourcePostedAt: new Date(submittedAt).toISOString(),
        score: 0,
        scoreReasons: ["Logged from an email receipt"],
        preserveRecommendation: false,
      },
    ],
    submittedAt,
    { feedComplete: false, discoverySource: "email" }
  );
  const stored = database
    .prepare(
      "SELECT canonical_job_id AS id FROM monitored_jobs WHERE ats_type = 'custom' AND source_company_key = ? AND external_job_id = ?"
    )
    .get(STAND_IN_SOURCE_KEY, externalJobId) as { id: number | null } | undefined;
  if (!stored?.id) throw new Error("Could not store a posting for this application");
  return stored.id;
}
