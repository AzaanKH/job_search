// Application outcomes read from email. A message is first classified by
// what it says (rejection, interview, assessment, offer), then matched to a
// recorded application by employer and role title.
//
// Nothing is recorded without asking: every outcome, rejections included,
// becomes a suggestion for the user to confirm. Wording that names the role
// varies without end, and a wrong outcome distorts the funnel more than one
// that waits for a click.
// Message bodies are read in memory and never stored.

import type Database from "better-sqlite3";
import { recordApplicationEvent, type OutcomeEventType } from "@/lib/applications";
import { getDb } from "@/lib/db";
import { normalizeEmployerKey, normalizeTitleKey } from "@/lib/job-identity";

export const MAIL_EVENT_SOURCE = "gmail";
const DAY_MS = 86_400_000;

export type MailMessage = {
  /** Message-ID header; the idempotency key. */
  messageId: string;
  /** Display name of the sender, when the header has one. */
  fromName: string;
  fromAddress: string;
  subject: string;
  /** Plain text of the body, or its opening part. */
  text: string;
  date: number;
};

export type MailApplication = {
  id: number;
  employer: string;
  title: string;
  submittedAt?: number;
  outcomes: OutcomeEventType[];
};

export type MailClassification = { type: OutcomeEventType; phrase: string } | null;

// Phrases specific enough to stand for a decision. "Unfortunately" alone is
// not one: it also opens shipping delays and newsletters.
const REJECTION = new RegExp(
  [
    // "will not be moving forward", "unable to move forward", "can't proceed further"
    String.raw`(?:not|won'?t|unable to|not able to|cannot|can'?t|no longer)\s+(?:to\s+)?(?:be\s+)?(?:able to\s+)?(?:mov(?:e|ing)|proceed(?:ing)?|go(?:ing)?|continu(?:e|ing))\s+(?:forward|ahead|further)`,
    // "not be proceeding with your application", "not to advance your candidacy"
    String.raw`not\s+(?:be\s+)?(?:to\s+)?(?:proceed(?:ing)? with|advanc(?:e|ing)|progress(?:ing)?|pursu(?:e|ing))\s+(?:with\s+)?your`,
    // "move forward with other candidates", "proceed with other applicants"
    String.raw`(?:mov(?:e|ing)|proceed(?:ing)?|go(?:ing)?)\s+(?:forward\s+|ahead\s+)?with\s+(?:other|another|a different|candidates|applicants)`,
    String.raw`pursu(?:e|ing) (?:other|another) (?:candidates?|applicants?)`,
    String.raw`other (?:candidates|applicants) (?:who|whose|that)`,
    String.raw`(?:not|n't) (?:been |be )?(?:selected|chosen)`,
    String.raw`no longer (?:under consideration|being considered|considering)`,
    String.raw`go(?:ing)? in a different direction`,
    String.raw`(?:position|role|requisition) has been (?:filled|closed|cancell?ed)`,
    String.raw`regret to inform`,
    String.raw`(?:unable|not able) to offer you`,
    String.raw`not a (?:fit|match) (?:for|at) this time`,
  ]
    .map((pattern) => `\\b(?:${pattern})\\b`)
    .join("|"),
  "gi"
);
// "If you are not selected, we will keep your resume" is a receipt, not a decision.
const CONDITIONAL_LEAD = /\b(if|should|in case|whether|unless)\b[^.!?\n]*$/i;

function findRejection(content: string) {
  for (const match of content.matchAll(REJECTION)) {
    const lead = content.slice(Math.max(0, (match.index ?? 0) - 60), match.index);
    if (!CONDITIONAL_LEAD.test(lead)) return match[0];
  }
  return null;
}

const OFFER = /\b(pleased to (?:offer|extend)|offer of employment|offer letter|(?:extend|extending) (?:you )?an offer|delighted to offer)\b/i;
const ASSESSMENT =
  /\b(online assessment|coding (?:challenge|assessment|test)|technical assessment|take[- ]home (?:assignment|exercise|project|test)|hackerrank|codesignal|codility|complete (?:the|an|your) assessment)\b/i;
const INTERVIEW =
  /\b(schedule (?:an?|your|the|a time for an?|some time for an?) (?:interview|phone screen|call|conversation|chat)|invit(?:e|ed|ing) (?:you )?to (?:an? )?(?:interview|phone screen)|like to (?:interview|speak with|talk with|meet with) you|set up (?:a|some) time to (?:chat|talk|speak|connect|meet)|(?:share|send|provide) (?:us )?(?:with )?your availability|(?:phone|recruiter|technical|virtual|onsite|on-site|final[- ]round) (?:screen|interview)|interview (?:invitation|confirmation|request|availability)|your availability (?:for|to))\b/i;
// Receipts for an application. They often mention interviews hypothetically
// ("if selected for an interview"), so they must not read as one.
const CONFIRMATION =
  /\b(thank(?:s| you) for (?:applying|your application|your interest|submitting)|(?:received|have received|we got) your application|application (?:has been )?(?:received|submitted)|successfully (?:applied|submitted))\b/i;
const HYPOTHETICAL = /\b(if (?:you are |you're |we )?(?:selected|chosen|a (?:fit|match)|your (?:background|qualifications|experience))|should your (?:background|qualifications|experience)|will (?:be in touch|contact you|reach out) if)\b/i;
// The message has to be about a job application at all.
const APPLICATION_CONTEXT = /\b(application|applied|applying|candidacy|candidate|position|role|requisition|opportunity|recruit\w*|talent|hiring|interview)\b/i;

/** "Thanks for applying", "we received your application": proof of an application, not an outcome. */
export function isApplicationReceipt(message: Pick<MailMessage, "subject" | "text">) {
  const content = `${message.subject}\n${message.text.slice(0, 1500)}`;
  return CONFIRMATION.test(content) && APPLICATION_CONTEXT.test(content);
}

export function classifyMessage(message: Pick<MailMessage, "subject" | "text">): MailClassification {
  const content = `${message.subject}\n${message.text}`;
  if (!APPLICATION_CONTEXT.test(content)) return null;
  const rejection = findRejection(content);
  if (rejection) return { type: "rejection", phrase: rejection };
  const offer = content.match(OFFER);
  if (offer) return { type: "offer", phrase: offer[0] };
  const assessment = content.match(ASSESSMENT);
  const interview = content.match(INTERVIEW);
  if ((assessment || interview) && CONFIRMATION.test(content) && HYPOTHETICAL.test(content)) return null;
  if (assessment) return { type: "screening", phrase: assessment[0] };
  if (interview) return { type: "interview", phrase: interview[0] };
  return null;
}

/** Mail relays for hiring systems: the domain says nothing about the employer. */
const RELAY_DOMAINS =
  /(greenhouse|lever\.co|ashbyhq|myworkday|workday|icims|smartrecruiters|jobvite|bamboohr|rippling|gem\.com|workable|eightfold|successfactors|taleo|oraclecloud|avature|gmail|outlook|yahoo|linkedin|indeed|notifications?)\b/i;

const COMMON_TITLE_WORDS = new Set(
  "software engineer engineering developer development intern internship summer fall winter spring new grad graduate early career university associate junior entry level and the for of in at with usa remote team".split(
    " "
  )
);

/** A subject with one of these names a role rather than just the employer. */
const ROLE_WORD =
  / (?:engineer|engineering|developer|intern|internship|analyst|scientist|designer|manager|architect|researcher|specialist|consultant|administrator) /;

function plain(value: string) {
  return ` ${value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9+#]+/g, " ")
    .trim()} `;
}

type EmployerEvidence = "sender" | "subject" | "body";

/** Where the employer's name appears in a message, strongest place first. */
function employerEvidence(employer: string, message: MailMessage): EmployerEvidence | null {
  const key = normalizeEmployerKey(employer);
  if (!key) return null;
  const needle = ` ${key} `;
  const domain = message.fromAddress.split("@")[1]?.toLowerCase() ?? "";
  const relayed = RELAY_DOMAINS.test(domain);
  const domainNames = relayed ? [] : domain.split(".").slice(0, -1);
  const squashed = key.replace(/ /g, "");
  // A hiring system signs its relayed mail with its own name ("Workday"),
  // which is not evidence of an application to that company.
  const senderIsVendor = relayed && RELAY_DOMAINS.test(`${squashed}.`);
  if ((!senderIsVendor && plain(message.fromName).includes(needle)) || domainNames.includes(squashed)) return "sender";
  if (plain(message.subject).includes(needle)) return "subject";
  // A short name ("HP", "F5") turns up in unrelated body text too easily.
  if (squashed.length >= 5 && plain(message.text.slice(0, 1500)).includes(needle)) return "body";
  return null;
}

/**
 * How much of a title's wording a message repeats. The whole title quoted
 * scores above 1, and a longer quoted title above a shorter one, so "Engineer
 * Intern, Robotics" wins over an application titled just "Engineer Intern".
 */
function titleOverlap(title: string, haystack: string) {
  const exact = plain(title);
  if (exact.trim() && haystack.includes(exact)) return 1 + exact.length / 1000;
  const key = normalizeTitleKey(title);
  const words = [...new Set(key.split(" ").filter((word) => word.length > 2 && !COMMON_TITLE_WORDS.has(word)))];
  if (words.length === 0) return 0;
  return words.filter((word) => haystack.includes(` ${word} `)).length / words.length;
}

export type MailMatch = {
  application: MailApplication;
  /** False when the application is a best guess among several. */
  certain: boolean;
  /** True when the employer is named only in the body, the weakest evidence. */
  bodyOnly: boolean;
  note: string;
};

export function matchApplication(message: MailMessage, applications: MailApplication[]): MailMatch | null {
  const candidates = applications
    .map((application) => ({ application, evidence: employerEvidence(application.employer, message) }))
    .filter(
      (candidate): candidate is { application: MailApplication; evidence: EmployerEvidence } =>
        candidate.evidence !== null &&
        // A reply cannot predate the application it answers.
        (candidate.application.submittedAt === undefined || message.date >= candidate.application.submittedAt - DAY_MS)
    );
  if (candidates.length === 0) return null;

  const employers = new Set(candidates.map((candidate) => normalizeEmployerKey(candidate.application.employer)));
  if (employers.size > 1) {
    // Prefer the employer named by the sender over one merely mentioned.
    const bySender = candidates.filter((candidate) => candidate.evidence === "sender");
    const senderEmployers = new Set(bySender.map((candidate) => normalizeEmployerKey(candidate.application.employer)));
    if (senderEmployers.size !== 1) {
      return {
        application: candidates[0].application,
        certain: false,
        bodyOnly: bySender.length === 0 && candidates.every((candidate) => candidate.evidence === "body"),
        note: "The message names more than one employer you applied to",
      };
    }
    return pickAmong(bySender, message);
  }
  return pickAmong(candidates, message);
}

function pickAmong(candidates: Array<{ application: MailApplication; evidence: EmployerEvidence }>, message: MailMessage): MailMatch {
  const bodyOnly = candidates.every((candidate) => candidate.evidence === "body");
  if (candidates.length === 1) {
    const { application } = candidates[0];
    if (bodyOnly) return { application, certain: false, bodyOnly, note: "The employer is named only in the message body" };
    // "Your application for the Database Engineering Intern role" is about
    // another application you never logged, not your only logged one.
    const subject = plain(message.subject);
    if (ROLE_WORD.test(subject) && titleOverlap(application.title, subject) < 0.6) {
      return { application, certain: false, bodyOnly, note: `The subject names a role other than "${application.title}"` };
    }
    return { application, certain: true, bodyOnly, note: "Your only application at this employer" };
  }
  const haystack = plain(`${message.subject} ${message.text}`);
  const scored = candidates
    .map((candidate) => ({ ...candidate, overlap: titleOverlap(candidate.application.title, haystack) }))
    .sort((a, b) => b.overlap - a.overlap || (b.application.submittedAt ?? 0) - (a.application.submittedAt ?? 0));
  const [best, next] = scored;
  if (best.overlap >= 0.6 && best.overlap > next.overlap && !bodyOnly) {
    return { application: best.application, certain: true, bodyOnly, note: "The message names this role" };
  }
  return {
    application: best.application,
    certain: false,
    bodyOnly,
    note: `You have ${candidates.length} applications at this employer and the message does not say which`,
  };
}

export type MailFinding = {
  message: MailMessage;
  type: OutcomeEventType;
  application: MailApplication;
  reason: string;
};

/** Decides what each message means for the recorded applications; each finding waits for the user. */
export function planMailOutcomes(messages: MailMessage[], applications: MailApplication[]): MailFinding[] {
  const findings: MailFinding[] = [];
  const closed = new Map(applications.map((application) => [application.id, isClosed(application.outcomes)]));
  // Each message once. Two rejection emails for one role are both offered:
  // either may be about another role, and dismissing one must not lose the other.
  const seen = new Set<string>();
  for (const message of [...messages].sort((a, b) => a.date - b.date)) {
    if (seen.has(message.messageId)) continue;
    seen.add(message.messageId);
    const classification = classifyMessage(message);
    if (!classification) continue;
    const match = matchApplication(message, applications);
    if (!match) continue;
    // Job alerts and digests mention employers and interviews in passing.
    // Without the employer in the sender or subject, only a rejection is
    // worth asking about.
    if (match.bodyOnly && classification.type !== "rejection") continue;
    if (classification.type === "rejection" && closed.get(match.application.id)) continue;
    findings.push({
      message,
      type: classification.type,
      application: match.application,
      reason:
        classification.type === "rejection"
          ? match.note
          : `Looks like ${describe(classification.type)} ("${classification.phrase}"). ${match.certain ? "Confirm before it counts." : `${match.note}.`}`,
    });
  }
  return findings;
}

function isClosed(outcomes: OutcomeEventType[]) {
  return outcomes.some((outcome) => outcome === "rejection" || outcome === "offer" || outcome === "withdrawal");
}

function describe(type: OutcomeEventType) {
  if (type === "screening") return "an assessment or screen";
  if (type === "interview") return "an interview";
  if (type === "offer") return "an offer";
  return `a ${type}`;
}

// ---------------------------------------------------------------------------
// Storage

export function loadMailApplications(database: Database.Database = getDb()): MailApplication[] {
  const rows = database
    .prepare(
      `SELECT a.id, c.employer, c.title, a.submitted_at,
              (SELECT group_concat(e.event_type) FROM application_events e
               WHERE e.application_id = a.id AND e.event_type <> 'submitted') AS outcomes
       FROM applications a JOIN canonical_jobs c ON c.id = a.canonical_job_id`
    )
    .all() as Array<{ id: number; employer: string; title: string; submitted_at: number | null; outcomes: string | null }>;
  return rows.map((row) => ({
    id: row.id,
    employer: row.employer,
    title: row.title,
    submittedAt: row.submitted_at ?? undefined,
    outcomes: (row.outcomes?.split(",") ?? []) as OutcomeEventType[],
  }));
}

export type MailReport = {
  scanned: number;
  /** Messages seen on an earlier run. */
  alreadyHandled: number;
  /** Held on Applications for the user to confirm. */
  suggested: MailReportItem[];
};

export type MailReportItem = { type: OutcomeEventType; employer: string; title: string; subject: string; date: number; reason: string };

/**
 * Stores what the messages show as suggestions to confirm. With `dryRun`
 * nothing is written and the report says what would have been.
 */
export function processMailMessages(
  messages: MailMessage[],
  /** `skip`: messages another reader answers for, never offered as outcomes. */
  options: { dryRun?: boolean; now?: number; skip?: (message: MailMessage, applications: MailApplication[]) => boolean } = {},
  database: Database.Database = getDb()
): MailReport {
  const now = options.now ?? Date.now();
  const seen = new Set(
    (
      database
        .prepare(
          `SELECT external_id AS id FROM application_events WHERE source = ? AND external_id IS NOT NULL
           UNION SELECT message_id AS id FROM mail_outcome_suggestions`
        )
        .all(MAIL_EVENT_SOURCE) as Array<{ id: string }>
    ).map((row) => row.id)
  );
  const fresh = messages.filter((message) => message.messageId && !seen.has(message.messageId));
  const report: MailReport = { scanned: messages.length, alreadyHandled: messages.length - fresh.length, suggested: [] };
  const insertSuggestion = database.prepare(
    `INSERT INTO mail_outcome_suggestions (created_at, application_id, event_type, occurred_at, message_id, sender, subject, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(message_id) DO NOTHING`
  );

  const apply = database.transaction(() => {
    const applications = loadMailApplications(database);
    const skip = options.skip;
    const offered = skip ? fresh.filter((message) => !skip(message, applications)) : fresh;
    if (skip && !options.dryRun) {
      // A suggestion made before the other reader claimed its message (an
      // older version, or an application logged since) is withdrawn, so the
      // same email is never answered in both places.
      const pending = new Map(
        (
          database.prepare("SELECT id, message_id AS messageId FROM mail_outcome_suggestions WHERE status = 'pending'").all() as Array<{
            id: number;
            messageId: string;
          }>
        ).map((row) => [row.messageId, row.id])
      );
      const withdraw = database.prepare("UPDATE mail_outcome_suggestions SET status = 'dismissed', resolved_at = ? WHERE id = ?");
      for (const message of messages) {
        const id = pending.get(message.messageId);
        if (id !== undefined && skip(message, applications)) withdraw.run(now, id);
      }
    }
    for (const finding of planMailOutcomes(offered, applications)) {
      const { message, application } = finding;
      // An outcome is never dated before its application.
      const occurredAt = Math.max(message.date, application.submittedAt ?? 0);
      const item: MailReportItem = {
        type: finding.type,
        employer: application.employer,
        title: application.title,
        subject: message.subject,
        date: occurredAt,
        reason: finding.reason,
      };
      report.suggested.push(item);
      if (!options.dryRun) {
        insertSuggestion.run(
          now,
          application.id,
          finding.type,
          occurredAt,
          message.messageId,
          (message.fromName || message.fromAddress).slice(0, 200),
          message.subject.slice(0, 300),
          finding.reason
        );
      }
    }
  });
  apply();
  return report;
}

export type MailSuggestion = {
  id: number;
  applicationId: number;
  employer: string;
  title: string;
  type: OutcomeEventType;
  occurredAt: number;
  sender: string;
  subject: string;
  reason: string;
  /** Your other applications at the same employer, in case the guess is the wrong role. */
  alternatives: Array<{ applicationId: number; title: string }>;
};

export function listMailSuggestions(database: Database.Database = getDb()): MailSuggestion[] {
  const rows = database
    .prepare(
      `SELECT s.id, s.application_id, c.employer, c.title, s.event_type, s.occurred_at, s.sender, s.subject, s.reason
       FROM mail_outcome_suggestions s
       JOIN applications a ON a.id = s.application_id
       JOIN canonical_jobs c ON c.id = a.canonical_job_id
       WHERE s.status = 'pending' ORDER BY s.occurred_at DESC, s.id DESC`
    )
    .all() as Array<{
    id: number;
    application_id: number;
    employer: string;
    title: string;
    event_type: OutcomeEventType;
    occurred_at: number;
    sender: string;
    subject: string;
    reason: string;
  }>;
  const applications = loadMailApplications(database);
  return rows.map((row) => ({
    alternatives: applications
      .filter(
        (application) =>
          application.id !== row.application_id &&
          normalizeEmployerKey(application.employer) === normalizeEmployerKey(row.employer)
      )
      .map((application) => ({ applicationId: application.id, title: application.title })),
    id: row.id,
    applicationId: row.application_id,
    employer: row.employer,
    title: row.title,
    type: row.event_type,
    occurredAt: row.occurred_at,
    sender: row.sender,
    subject: row.subject,
    reason: row.reason,
  }));
}

/** Accepting records the outcome; dismissing keeps the message from being suggested again. */
export function resolveMailSuggestion(
  id: number,
  decision: { action: "accept"; type?: OutcomeEventType; applicationId?: number } | { action: "dismiss" },
  database: Database.Database = getDb()
) {
  const run = database.transaction(() => {
    const suggestion = database
      .prepare("SELECT * FROM mail_outcome_suggestions WHERE id = ? AND status = 'pending'")
      .get(id) as
      | { application_id: number; event_type: OutcomeEventType; occurred_at: number; message_id: string; subject: string }
      | undefined;
    if (!suggestion) throw new Error("Suggestion not found or already handled");
    if (decision.action === "accept") {
      const applicationId = decision.applicationId ?? suggestion.application_id;
      const submitted = database.prepare("SELECT submitted_at FROM applications WHERE id = ?").get(applicationId) as
        | { submitted_at: number | null }
        | undefined;
      if (!submitted) throw new Error("Application not found");
      recordApplicationEvent(
        applicationId,
        {
          type: decision.type ?? suggestion.event_type,
          // The role picked may have been applied to later than the guessed one.
          occurredAt: Math.max(suggestion.occurred_at, submitted.submitted_at ?? 0),
          source: MAIL_EVENT_SOURCE,
          externalId: suggestion.message_id,
          notes: `From email: ${suggestion.subject}`.slice(0, 300),
        },
        database
      );
    }
    database
      .prepare("UPDATE mail_outcome_suggestions SET status = ?, resolved_at = ? WHERE id = ?")
      .run(decision.action === "accept" ? "accepted" : "dismissed", Date.now(), id);
  });
  run();
}

const LAST_CHECK_KEY = "mail:last_checked_at";
/** Re-read a few days on each run, in case a message arrived late. */
const OVERLAP_MS = 3 * DAY_MS;

/** Where the next check should start: just before the last one, or the first application. */
export function mailCheckStart(database: Database.Database = getDb()) {
  const last = database.prepare("SELECT value FROM app_metadata WHERE key = ?").get(LAST_CHECK_KEY) as { value: string } | undefined;
  if (last && Number.isFinite(Number(last.value))) return Number(last.value) - OVERLAP_MS;
  const first = database.prepare("SELECT MIN(submitted_at) AS at FROM applications").get() as { at: number | null };
  return first.at ?? null;
}

export function markMailChecked(now = Date.now(), database: Database.Database = getDb()) {
  database
    .prepare(
      `INSERT INTO app_metadata (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(LAST_CHECK_KEY, String(now), now);
}
