// Email that asks you to do something about an application: take an online
// assessment, or pick or share times for an interview. Unlike outcomes, an
// alert does not need a logged application; it is about not missing a
// deadline. Each message raises at most one alert, and only once.

import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import { normalizeEmployerKey } from "@/lib/job-identity";
import { classifyMessage, matchApplication, type MailApplication, type MailMessage } from "@/lib/mail-outcomes";

export type AlertKind = "assessment" | "interview";
export type AlertStatus = "open" | "done" | "dismissed";
export const ALERT_STATUSES: readonly AlertStatus[] = ["open", "done", "dismissed"];
export function isAlertStatus(value: unknown): value is AlertStatus {
  return typeof value === "string" && (ALERT_STATUSES as readonly string[]).includes(value);
}

export type DetectedAlert = {
  kind: AlertKind;
  /** The words that made it an alert, for display. */
  phrase: string;
  employer: string;
  applicationId?: number;
  /** Deadline stated in the message, when there is one. */
  deadlineAt?: number;
};

const DAY_MS = 86_400_000;
/** A message older than this when first seen is history, not news. */
const NOTIFY_WITHIN_MS = 3 * DAY_MS;

const ASSESSMENT_TOOL = /\b(hackerrank|codesignal|codility|coderbyte|hirevue|karat|testgorilla|imocha|qualified\.io|byteboard|codescreen|canditech|criteria corp)\b/i;
// Recorded one-way interviews (HireVue) are taken on your own, like a test.
const ASSESSMENT_NOUN =
  /\b(online assessment|assessment|coding (?:challenge|test|exercise)|technical (?:challenge|test|exercise)|take[- ]home|code challenge|skills test|(?:digital|video|recorded|one[- ]way|on[- ]demand) interview)\b/i;
const ASSESSMENT_ASK =
  /\b(invit\w* (?:you )?to (?:take|complete|participate in|start)|(?:like|want) you to (?:take|complete|participate in)|(?:please|kindly) (?:complete|take|finish|start)|(?:complete|take) (?:the|an|your|this|our) (?:online |coding |technical |short )?(?:assessment|challenge|test|exercise)|(?:assessment|challenge|test) (?:invitation|invite|link)|invitation to (?:take|complete)|you(?:'ve| have) been invited|(?:link|invitation) (?:will )?expires?|must be completed|(?:due|complete it) (?:by|within|before))\b/i;

const INTERVIEW_ASK =
  /\b((?:schedule|book|pick|select|choose|find|reserve|grab) (?:a |an |your |the |some )?(?:time|times|slot|slots|interview|call|meeting)|(?:share|send|provide|let us know) (?:us |me )?(?:with )?your availability|your availability (?:for|to|over|this|next)|(?:what|which) (?:times?|days?) (?:work|works|would work)|scheduling link|self[- ]schedul\w*|invit\w* (?:you )?to (?:an? |the )?(?:interview|phone screen|technical screen|onsite|on-site|final round|virtual onsite|conversation)|like to (?:invite you|schedule|set up|move you forward|interview you|speak with you|talk with you|chat with you)|move (?:you )?forward (?:to|with) (?:an? |the )?(?:interview|next round|phone screen|technical)|next (?:step|round) (?:is|will be) (?:an? )?(?:interview|call|phone screen|technical)|calendly\.com|goodtime\.io)\b/i;

// A receipt for work already done is not a request.
const DONE = /\b(thank(?:s| you) for (?:taking|completing|submitting your (?:assessment|challenge|test))|(?:has|have) been (?:received|submitted|completed)|you(?:'ve| have) (?:completed|submitted|finished)|interview (?:is )?confirmed|confirmation of your interview|has been (?:scheduled|rescheduled|cancell?ed))\b/i;
// "If you are selected, we will invite you to interview" promises nothing.
const HYPOTHETICAL =
  /\b(if (?:you are |you're |we )?(?:selected|chosen|shortlisted|a (?:fit|match))|if (?:your|you have) (?:experience|background|qualifications|skills|profile)|should (?:you|your (?:background|qualifications|experience)) (?:be|match|meet)|will (?:be in touch|contact you|reach out)|may (?:invite|contact|reach out)|once we(?:'ve| have) (?:had a chance to )?review)\b/i;
// Digests, newsletters, job boards and course mail talk about interviews too.
const NOISE_SENDER =
  /(ziprecruiter|leetcode|substack|theathletic|glassdoor|medium\.com|jobright|dice\.com|wellfound|builtin|handshake(?:mail)?\.|linkedin|indeed\.com|monster|careerbuilder|simplify\.jobs|trueup|coursera|udemy|newsletter|marketing|news@|digest)/i;
const NOISE_SUBJECT = /\b(digest|newsletter|weekly|webinar|tips|advice|insights|jobs? (?:for you|alert|recommendations?)|may want to hire you|is hiring)\b/i;

const GENERIC_SUBJECT_WORD = /^(?:update|reminder|interview|application|next steps?|action required|important|your|follow[- ]up|invitation|assessment)\b/i;
const VENDOR_NAME =/\b(hackerrank|codesignal|codility|coderbyte|hirevue|karat|greenhouse|lever|ashby|workday|icims|smartrecruiters|gem|calendly|goodtime|notifications?|no[- ]?reply|do[- ]?not[- ]?reply)\b/i;

export function detectMailAlert(
  message: Pick<MailMessage, "subject" | "text" | "fromName" | "fromAddress" | "date" | "messageId">,
  options: { selfAddress?: string; applications?: MailApplication[] } = {}
): DetectedAlert | null {
  const from = message.fromAddress.toLowerCase();
  if (options.selfAddress && from === options.selfAddress.toLowerCase()) return null;
  if (NOISE_SENDER.test(from) || NOISE_SENDER.test(message.fromName) || NOISE_SUBJECT.test(message.subject)) return null;

  const content = `${message.subject}\n${message.text}`;
  // A decision ends the process; nothing left to do.
  const outcome = classifyMessage(message);
  if (outcome && (outcome.type === "rejection" || outcome.type === "offer")) return null;
  if (DONE.test(message.subject) || (DONE.test(content) && !ASSESSMENT_ASK.test(message.subject) && !INTERVIEW_ASK.test(message.subject))) return null;

  let kind: AlertKind | null = null;
  let phrase = "";
  const assessmentAsk = content.match(ASSESSMENT_ASK);
  if (assessmentAsk && (ASSESSMENT_TOOL.test(content) || ASSESSMENT_NOUN.test(content)) && !hypotheticalAround(content, assessmentAsk.index ?? 0)) {
    kind = "assessment";
    phrase = assessmentAsk[0];
  } else {
    const interviewAsk = content.match(INTERVIEW_ASK);
    if (interviewAsk && !hypotheticalAround(content, interviewAsk.index ?? 0)) {
      kind = "interview";
      phrase = interviewAsk[0];
    }
  }
  if (!kind) return null;

  const match = options.applications ? matchApplication(message as MailMessage, options.applications) : null;
  return {
    kind,
    phrase,
    employer: match?.certain || match?.bodyOnly === false ? match.application.employer : guessEmployer(message),
    applicationId: match && !match.bodyOnly ? match.application.id : undefined,
    deadlineAt: findDeadline(content, message.date),
  };
}

/** The sentence around the request, both sides: "we will reach out to schedule an interview ... if your experience fits". */
function hypotheticalAround(content: string, index: number) {
  return HYPOTHETICAL.test(content.slice(Math.max(0, index - 150), index + 120));
}

/** Who the alert is about when no logged application matches. */
export function guessEmployer(message: Pick<MailMessage, "subject" | "fromName" | "fromAddress"> & { text?: string }) {
  const subject = message.subject.replace(/^(?:(?:re|fwd?|reminder|action required|important):\s*)+/i, "");
  // "Harbor Labs - 1st Round Interview", "Acme | Next steps"
  const leading = subject.match(/^([A-Z][\w&.']*(?:\s+[A-Z0-9][\w&.']*){0,3})\s+[-|–—]\s+/)?.[1];
  const inviting = subject.match(/^([A-Z][\w&.'\- ]{1,40}?)\s+(?:invites|has invited|would like|wants)\b/)?.[1];
  const named = subject.match(/\b(?:from|at|with)\s+([A-Z][\w&.'\-]*(?:\s+[A-Z][\w&.'\-]*){0,3})/)?.[1];
  const name = message.fromName
    .replace(/\b(recruiting|recruitment|recruiter|hiring team|hiring|talent(?: acquisition)?(?: team)?|careers?|people(?: team| ops)?|hr|human resources|team|university programs?|early careers?)\b/gi, "")
    .replace(/[@|,-]\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  // "David Park" is a recruiter, not a company.
  // ("Harbor Labs Recruiting" is not: a role word was removed.)
  const person = name === message.fromName.trim() && /^[A-Z][a-z]+(?:\s+[A-Z]\.?)?\s+[A-Z][a-z'-]+$/.test(name);
  if (leading && !VENDOR_NAME.test(leading) && !GENERIC_SUBJECT_WORD.test(leading)) return leading;
  if (inviting) return inviting.trim();
  if (name && !person && !VENDOR_NAME.test(message.fromName)) return name;
  if (named) return named.trim();
  // Sent by an assessment or scheduling service: the body names the company.
  const onBehalf = message.text
    ?.slice(0, 1500)
    .match(/\b(?:on behalf of|your interest in|(?:position|role|opportunity|internship) (?:at|with))\s+([A-Z][\w&.'\-]*(?:\s+[A-Z][\w&.'\-]*){0,3})/)?.[1]
    ?.replace(/[.']+$/, "");
  if (onBehalf && !VENDOR_NAME.test(onBehalf)) return onBehalf;
  const domain = message.fromAddress.split("@")[1]?.split(".").slice(-2, -1)[0];
  return domain && !VENDOR_NAME.test(domain) ? domain.charAt(0).toUpperCase() + domain.slice(1) : message.fromName || message.fromAddress;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fourteen: 14 };

/** "within 5 days", "in 72 hours", "by December 8", "expires on 12/08/2026". */
export function findDeadline(content: string, receivedAt: number): number | undefined {
  const relative = content.match(/\b(?:within|in the next|in)\s+(\d{1,3}|one|two|three|four|five|six|seven|ten|fourteen)\s+(business days|days|hours)\b/i);
  if (relative) {
    const amount = Number(relative[1]) || NUMBER_WORDS[relative[1].toLowerCase()];
    const unit = relative[2].toLowerCase();
    if (amount) return receivedAt + amount * (unit === "hours" ? 3_600_000 : unit === "business days" ? DAY_MS * 1.4 : DAY_MS);
  }
  const lead = String.raw`(?:by|before|due|until|deadline(?: is)?:?|expires?(?: on)?|no later than)\s+(?:\w+day,?\s+)?`;
  const named = content.match(new RegExp(`${lead}(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, "i"));
  if (named) return dateNear(Number(named[3]) || undefined, MONTHS.indexOf(named[1].toLowerCase()), Number(named[2]), receivedAt);
  const numeric = content.match(new RegExp(`${lead}(\\d{1,2})/(\\d{1,2})(?:/(\\d{2,4}))?`, "i"));
  if (numeric) {
    const year = numeric[3] ? Number(numeric[3].length === 2 ? `20${numeric[3]}` : numeric[3]) : undefined;
    return dateNear(year, Number(numeric[1]) - 1, Number(numeric[2]), receivedAt);
  }
  return undefined;
}

/** End of that day; without a year, the first such date after the message arrived. */
function dateNear(year: number | undefined, month: number, day: number, receivedAt: number) {
  if (month < 0 || month > 11 || day < 1 || day > 31) return undefined;
  const received = new Date(receivedAt);
  let date = new Date(year ?? received.getFullYear(), month, day, 23, 59);
  if (!year && date.getTime() < receivedAt - DAY_MS) date = new Date(received.getFullYear() + 1, month, day, 23, 59);
  return Number.isFinite(date.getTime()) ? date.getTime() : undefined;
}

// ---------------------------------------------------------------------------
// Storage

export type MailAlert = {
  id: number;
  kind: AlertKind;
  employer: string;
  subject: string;
  sender: string;
  receivedAt: number;
  deadlineAt: number | null;
  phrase: string;
  status: AlertStatus;
  applicationId: number | null;
  /** Opens the message in Gmail; null for other providers. */
  link: string | null;
};

/**
 * Stores alerts for messages not seen before. Returns the new ones that are
 * recent enough to announce; older ones are kept as history without a toast.
 */
export function recordMailAlerts(
  messages: MailMessage[],
  options: { dryRun?: boolean; now?: number; selfAddress?: string; applications?: MailApplication[] } = {},
  database: Database.Database = getDb()
) {
  const now = options.now ?? Date.now();
  const seen = database.prepare("SELECT 1 FROM mail_alerts WHERE message_id = ?");
  const insert = database.prepare(
    `INSERT INTO mail_alerts (created_at, message_id, kind, employer, subject, sender, received_at, deadline_at, phrase, application_id, status, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(message_id) DO NOTHING`
  );
  const close = database.prepare("UPDATE mail_alerts SET status = 'done', resolved_at = ? WHERE id = ?");
  const extend = database.prepare("UPDATE mail_alerts SET deadline_at = ? WHERE id = ?");
  // Recent alerts, kept current as this batch adds and closes them: open ones
  // can be closed by a completion; any of them absorbs a reminder.
  type Known = { id: number; kind: AlertKind; employer: string; receivedAt: number; status: string; key: string };
  const known: Known[] = (
    database
      .prepare(
        `SELECT id, kind, employer, received_at AS receivedAt, status FROM mail_alerts
         WHERE status IN ('open', 'done') AND received_at >= ?`
      )
      .all(Math.min(now, ...messages.map((message) => message.date)) - 30 * DAY_MS) as Array<Omit<Known, "key">>
  ).map((row) => ({ ...row, key: normalizeEmployerKey(row.employer) }));
  let nextTempId = -1;

  const fresh: Array<DetectedAlert & { subject: string; receivedAt: number }> = [];
  let found = 0;
  let closed = 0;
  database.transaction(() => {
    for (const message of [...messages].sort((a, b) => a.date - b.date)) {
      if (!message.messageId || seen.get(message.messageId)) continue;
      const sender = (message.fromName || message.fromAddress).slice(0, 200);

      // "Assessment submitted for Acme" closes Acme's open assessment.
      if (isCompletion(message)) {
        const about = plainKey(`${message.subject} ${guessEmployer(message)}`);
        for (const alert of known.filter((entry) => entry.status === "open" && entry.key && about.includes(` ${entry.key} `))) {
          if (!options.dryRun && alert.id > 0) close.run(now, alert.id);
          alert.status = "done";
          closed += 1;
        }
        continue;
      }

      const alert = detectMailAlert(message, options);
      if (!alert) continue;
      const key = normalizeEmployerKey(alert.employer);
      const row = (status: string, resolved: number | null) =>
        options.dryRun
          ? 0
          : Number(
              insert.run(now, message.messageId, alert.kind, alert.employer.slice(0, 120), message.subject.slice(0, 300), sender, message.date,
                alert.deadlineAt ?? null, alert.phrase.slice(0, 200), alert.applicationId ?? null, status, resolved).lastInsertRowid
            );

      // A reminder about an alert already open: keep one alert, with the latest deadline.
      const earlier = known.find((entry) => entry.kind === alert.kind && entry.key === key && message.date - entry.receivedAt < 21 * DAY_MS);
      if (earlier) {
        row("reminder", now);
        if (alert.deadlineAt && !options.dryRun && earlier.id > 0) extend.run(alert.deadlineAt, earlier.id);
        continue;
      }

      found += 1;
      const recent = now - message.date <= NOTIFY_WITHIN_MS;
      // Still actionable: a stated deadline ahead, or no deadline and new.
      // Otherwise it is history, already handled or missed.
      const actionable = alert.deadlineAt !== undefined ? alert.deadlineAt >= now : recent;
      const status = actionable ? "open" : "done";
      const id = row(status, actionable ? null : now);
      known.push({ id: id || nextTempId--, kind: alert.kind, employer: alert.employer, receivedAt: message.date, status, key });
      // Only news is announced; an old invite still open is listed, not toasted.
      if (actionable && recent) fresh.push({ ...alert, subject: message.subject, receivedAt: message.date });
    }
  })();
  return { found, closed, fresh };
}

function isCompletion(message: Pick<MailMessage, "subject" | "text">) {
  return DONE.test(message.subject) || (DONE.test(message.text.slice(0, 600)) && !ASSESSMENT_ASK.test(message.subject) && !INTERVIEW_ASK.test(message.subject));
}

function plainKey(value: string) {
  return ` ${normalizeEmployerKey(value.replace(/[^\p{L}\p{N}&]+/gu, " "))} `;
}

export function listMailAlerts(options: { status?: AlertStatus; limit?: number } = {}, database: Database.Database = getDb()): MailAlert[] {
  const rows = database
    .prepare(
      `SELECT id, kind, employer, subject, sender, received_at AS receivedAt, deadline_at AS deadlineAt, phrase, status,
              application_id AS applicationId, message_id AS messageId
       FROM mail_alerts WHERE status = ?
       ORDER BY COALESCE(deadline_at, received_at + 7 * 86400000) ASC LIMIT ?`
    )
    .all(options.status ?? "open", options.limit ?? 50) as Array<Omit<MailAlert, "link"> & { messageId: string }>;
  const gmail = /gmail|googlemail/i.test(process.env.MAIL_IMAP_HOST || "imap.gmail.com");
  return rows.map(({ messageId, ...row }) => ({
    ...row,
    link: gmail ? `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`rfc822msgid:${messageId.replace(/^<|>$/g, "")}`)}` : null,
  }));
}

export function setMailAlertStatus(id: number, status: AlertStatus, database: Database.Database = getDb()) {
  const result = database.prepare("UPDATE mail_alerts SET status = ?, resolved_at = ? WHERE id = ?").run(status, status === "open" ? null : Date.now(), id);
  if (!result.changes) throw new Error("Alert not found");
}

/** One toast for everything new in a check. */
export function alertNotification(alerts: Array<DetectedAlert & { subject: string }>) {
  const assessments = alerts.filter((alert) => alert.kind === "assessment").length;
  const interviews = alerts.length - assessments;
  const parts = [
    assessments ? `${assessments} ${assessments === 1 ? "assessment" : "assessments"} to take` : "",
    interviews ? `${interviews} ${interviews === 1 ? "interview" : "interviews"} to schedule` : "",
  ].filter(Boolean);
  const lines = alerts.slice(0, 3).map((alert) => {
    const due = alert.deadlineAt ? `, due ${new Date(alert.deadlineAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : "";
    return `${alert.employer}: ${alert.kind === "assessment" ? "assessment" : "interview"}${due}`;
  });
  if (alerts.length > lines.length) lines.push(`and ${alerts.length - lines.length} more`);
  return { title: parts.join(" and ").replace(/^./, (letter) => letter.toUpperCase()), body: lines.join("\n") };
}
