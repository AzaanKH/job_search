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

// Work already done. These close earlier requests of their kind and are not
// requests themselves: "thanks for taking the coding challenge" ends an
// assessment, never an interview.
const ASSESSMENT_WORK = String.raw`(?:online assessment|assessment|(?:coding |technical |code )?(?:challenge|test|exercise)|take[- ]home|assignment|(?:digital|video|recorded|one[- ]way|on[- ]demand) interview)`;
const ASSESSMENT_DONE = new RegExp(
  [
    String.raw`thank(?:s| you) for (?:taking|completing|submitting|finishing) (?:the |your |our |this )?(?:[\w&'-]+ ){0,6}?${ASSESSMENT_WORK}`,
    String.raw`${ASSESSMENT_WORK}(?: (?:results?|responses?|submission|answers))? (?:has|have) been (?:received|submitted|completed)`,
    String.raw`you(?:'ve| have) (?:successfully )?(?:completed|submitted|finished) (?:the |your |our |this )?(?:[\w&'-]+ ){0,6}?${ASSESSMENT_WORK}`,
    String.raw`(?:assessment|challenge|test) (?:completed|submitted)`,
  ]
    .map((pattern) => String.raw`\b${pattern}\b`)
    .join("|"),
  "gi"
);
// A time is set: the request to schedule is answered, and a reschedule link in
// the confirmation is not a new request.
const INTERVIEW_BOOKED =
  /\b(interview (?:is |has been )?(?:confirmed|scheduled|booked|rescheduled)|confirmation of your interview|(?:call|meeting|phone screen|conversation) (?:is |has been )(?:confirmed|scheduled|booked|rescheduled)|(?:thank(?:s| you) for (?:scheduling|booking|confirming)|you(?:'ve| have) (?:successfully )?(?:scheduled|booked)) (?:[\w'-]+ ){0,5}?(?:interview|call|meeting|phone screen|conversation|time|slot))\b/gi;
// The interview happened. It closes the request to schedule it, but the same
// message may ask for the next round.
const INTERVIEW_HELD = /\bthank(?:s| you) for (?:interviewing|(?:taking the time to )?(?:speak|meet|talk|interview)(?:ing)? with)\b/gi;
const PLEASE_TAKE = /\b(?:please|kindly) (?:complete|take|finish|start)\b/i;
// A completion receipt can also give explicit instructions for a second test.
const NEXT_ASSESSMENT = new RegExp(
  String.raw`${PLEASE_TAKE.source} (?:a |an |the |our |your )?(?:another|second|third|next|additional|final|follow[- ]up) ${ASSESSMENT_WORK}\b`,
  "i"
);
// "Once you have completed the assessment, we will review it" is an instruction, not a receipt.
const PROSPECTIVE_LEAD = /\b(?:once|when|after|if|until|before|as soon as)\b[^.!?\n]{0,40}$/i;

// "If you are selected, we will invite you to interview" promises nothing. A
// condition anywhere in the request's sentence makes it hypothetical.
const CONDITION =
  /\b(if (?:you are |you're |we )?(?:selected|chosen|shortlisted|a (?:fit|match))|if (?:your|you have) (?:experience|background|qualifications|skills|profile)|should (?:you|your (?:background|qualifications|experience)) (?:be|match|meet)|(?:for|to|only) (?:shortlisted|selected|qualified|successful) (?:applicants|candidates)|(?:shortlisted|selected|qualified|successful) (?:applicants|candidates) will|(?:may|might|could) be (?:invited|asked|contacted))\b/i;
// A promise of later contact makes it hypothetical only when it leads up to the
// request ("we will reach out to schedule an interview"), not when it follows
// one ("please complete it within 7 days and we will reach out").
const FUTURE_LEAD =
  /\b(will (?:be in touch|contact you|reach out)|(?:may|might) (?:invite|contact|reach out)|you(?:'ll| will| may| might| could) (?:soon |shortly )?receive|once we(?:'ve| have) (?:had a chance to )?review)\b/i;
// A receipt for an application describes the process ("the next step is an
// interview"); only a direct request in it counts. "Thanks for your interest"
// is not a receipt: it opens invitations as often.
const APPLICATION_RECEIPT =
  /\b((?:received|have received|we got) your application|application (?:has been |was )?(?:received|submitted)|successfully (?:applied|submitted)|thank(?:s| you) for (?:applying|submitting your application|your application))\b/i;
// "Move you forward" is a decision about you; "move forward" describes the process.
const PROCESS_STEP = /^(?:next (?:step|round)|move forward)/i;
// A reminder of a request already open, not a new one.
const REMINDER =
  /\b(reminder|remind(?:ing)? you|checking in|following up on|(?:have not|haven't|not yet) (?:yet )?(?:completed|started|taken|finished|scheduled|booked|responded|picked|chosen|submitted)|still (?:waiting|pending|need)|expires? (?:soon|tomorrow|today|tonight)|(?:last|final) (?:chance|reminder|call)|time is running out|(?:hours?|days?) left)\b/i;
// Digests, newsletters, job boards and course mail talk about interviews too.
const NOISE_SENDER =
  /(ziprecruiter|leetcode|substack|theathletic|glassdoor|medium\.com|jobright|dice\.com|wellfound|builtin|handshake(?:mail)?\.|linkedin|indeed\.com|monster|careerbuilder|simplify\.jobs|trueup|coursera|udemy|newsletter|marketing|news@|digest)/i;
const NOISE_SUBJECT = /\b(digest|newsletter|weekly|webinar|tips|advice|insights|jobs? (?:for you|alert|recommendations?)|may want to hire you|is hiring)\b/i;

const GENERIC_SUBJECT_WORD = /^(?:update|reminder|interview|application|next steps?|action required|important|your|follow[- ]up|invitation|assessment)\b/i;
const VENDOR_NAME =/\b(hackerrank|codesignal|codility|coderbyte|hirevue|karat|greenhouse|lever|ashby|workday|icims|smartrecruiters|gem|calendly|goodtime|notifications?|no[- ]?reply|do[- ]?not[- ]?reply)\b/i;

export function detectMailAlert(
  message: MailMessage,
  options: { selfAddress?: string; applications?: MailApplication[] } = {}
): DetectedAlert | null {
  if (isIgnoredSender(message, options.selfAddress)) return null;
  return requestedWork(message, completedWork(message), options.applications);
}

function requestedWork(message: MailMessage, done: Set<CompletedWork>, applications?: MailApplication[]): DetectedAlert | null {
  const content = `${message.subject}\n\n${message.text}`;
  // A decision ends the process; nothing left to do.
  const outcome = classifyMessage(message);
  if (outcome && (outcome.type === "rejection" || outcome.type === "offer")) return null;
  const receipt = APPLICATION_RECEIPT.test(`${message.subject}\n${message.text.slice(0, 1500)}`);

  let kind: AlertKind | null = null;
  let phrase = "";
  const assessmentPattern = done.has("assessment") ? NEXT_ASSESSMENT : ASSESSMENT_ASK;
  const assessmentAsk = ASSESSMENT_TOOL.test(content) || ASSESSMENT_NOUN.test(content)
    ? firstRequest(content, assessmentPattern, (ask) => !receipt || concreteAssessment(content, ask, message.date))
    : null;
  if (assessmentAsk) {
    kind = "assessment";
    phrase = assessmentAsk[0];
  } else if (!done.has("interview booked")) {
    const interviewAsk = firstRequest(content, INTERVIEW_ASK, (ask) => !receipt || !PROCESS_STEP.test(ask[0]));
    if (interviewAsk) {
      kind = "interview";
      phrase = interviewAsk[0];
    }
  }
  if (!kind) return null;

  const match = applications ? matchApplication(message, applications) : null;
  return {
    kind,
    phrase,
    employer: match?.certain || match?.bodyOnly === false ? match.application.employer : guessEmployer(message),
    applicationId: match?.certain ? match.application.id : undefined,
    deadlineAt: findDeadline(content, message.date),
  };
}

function isIgnoredSender(message: Pick<MailMessage, "subject" | "fromName" | "fromAddress">, selfAddress?: string) {
  const from = message.fromAddress.toLowerCase();
  if (selfAddress && from === selfAddress.toLowerCase()) return true;
  return NOISE_SENDER.test(from) || NOISE_SENDER.test(message.fromName) || NOISE_SUBJECT.test(message.subject);
}

/** The first request that is not hypothetical and passes `accept`. */
function firstRequest(content: string, pattern: RegExp, accept: (ask: RegExpExecArray) => boolean) {
  for (const ask of content.matchAll(new RegExp(pattern.source, "gi"))) {
    if (!hypothetical(content, ask) && accept(ask)) return ask;
  }
  return null;
}

/**
 * The sentence that holds the request. Plain-text mail is hard-wrapped, so a
 * single line break does not end a sentence; a blank line does.
 */
function sentenceAround(content: string, ask: RegExpExecArray) {
  const before = content.slice(0, ask.index);
  const start = Math.max(...[/[.!?]\s/g, /\n\s*\n/g].map((boundary) => {
    let last = 0;
    for (const found of before.matchAll(boundary)) last = (found.index ?? 0) + found[0].length;
    return last;
  }));
  const rest = content.slice(ask.index + ask[0].length);
  const end = rest.search(/[.!?](?:\s|$)|\n\s*\n/);
  return { lead: content.slice(start, ask.index), sentence: content.slice(start, ask.index + ask[0].length + (end < 0 ? rest.length : end + 1)) };
}

/** "If you are selected, we will reach out to schedule an interview." */
function hypothetical(content: string, ask: RegExpExecArray) {
  const { lead, sentence } = sentenceAround(content, ask);
  return CONDITION.test(sentence) || FUTURE_LEAD.test(lead);
}

/**
 * In an application receipt, an assessment counts when the request comes with
 * something to act on: a link, a test platform, a deadline, or a "please".
 * "All applicants complete an online assessment" alone describes the process.
 */
function concreteAssessment(content: string, ask: RegExpExecArray, receivedAt: number) {
  const { sentence } = sentenceAround(content, ask);
  const around = `${sentence} ${content.slice(ask.index + ask[0].length, ask.index + ask[0].length + 200)}`;
  return /https?:\/\//i.test(around) || PLEASE_TAKE.test(around) || ASSESSMENT_TOOL.test(around) || findDeadline(around, receivedAt) !== undefined;
}

type CompletedWork = "assessment" | "interview booked" | "interview held";

/**
 * What a message reports as already done. A phrase in the subject counts; one
 * in the body counts unless it is an instruction ("once you have completed the
 * assessment") or the message also asks for that kind of work.
 */
function completedWork(message: Pick<MailMessage, "subject" | "text">): Set<CompletedWork> {
  const { subject } = message;
  const body = message.text.slice(0, 1000);
  const done = new Set<CompletedWork>();
  // "Thanks for taking the time to complete our assessment. Please complete it within 7 days" asks for it.
  const requestsTest = ASSESSMENT_ASK.test(subject) || PLEASE_TAKE.test(body);
  if (reported(subject, ASSESSMENT_DONE) || (reported(body, ASSESSMENT_DONE) && (!requestsTest || NEXT_ASSESSMENT.test(body)))) {
    done.add("assessment");
  }
  if (reported(subject, INTERVIEW_BOOKED) || (reported(body, INTERVIEW_BOOKED) && !INTERVIEW_ASK.test(subject))) done.add("interview booked");
  if (reported(`${subject}\n${body}`, INTERVIEW_HELD)) done.add("interview held");
  return done;
}

function reported(text: string, pattern: RegExp) {
  for (const found of text.matchAll(pattern)) {
    if (!PROSPECTIVE_LEAD.test(text.slice(Math.max(0, (found.index ?? 0) - 40), found.index))) return true;
  }
  return false;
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
  const relative = content.match(/\b(?:within|in the next|in)\s+(\d{1,3}|one|two|three|four|five|six|seven|ten|fourteen)\s+(business days?|days?|hours?)\b/i);
  if (relative) {
    const amount = Number(relative[1]) || NUMBER_WORDS[relative[1].toLowerCase()];
    const unit = relative[2].toLowerCase();
    if (amount) return unit.startsWith("hour") ? receivedAt + amount * 3_600_000 : addDays(receivedAt, amount, unit.startsWith("business"));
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

/**
 * The same time of day `days` calendar days later, or `days` weekdays later
 * for business days: Friday 10 AM plus two business days is Tuesday 10 AM.
 * Local dates, so a daylight-saving change does not shift the hour.
 */
function addDays(from: number, days: number, businessDays: boolean) {
  const date = new Date(from);
  if (!businessDays) {
    date.setDate(date.getDate() + days);
    return date.getTime();
  }
  for (let left = days; left > 0; ) {
    date.setDate(date.getDate() + 1);
    if (date.getDay() !== 0 && date.getDay() !== 6) left -= 1;
  }
  return date.getTime();
}

/**
 * End of that day; without a year, the first such date after the message
 * arrived. A date that is not on the calendar ("February 30") is no deadline,
 * rather than a guess at the day it would roll over to.
 */
function dateNear(year: number | undefined, month: number, day: number, receivedAt: number) {
  const endOfDay = (inYear: number) => {
    const date = new Date(inYear, month, day, 23, 59);
    return date.getFullYear() === inYear && date.getMonth() === month && date.getDate() === day ? date.getTime() : undefined;
  };
  if (month < 0 || month > 11 || day < 1 || day > 31) return undefined;
  if (year !== undefined) return endOfDay(year);
  const thisYear = new Date(receivedAt).getFullYear();
  const deadline = endOfDay(thisYear);
  return deadline !== undefined && deadline >= receivedAt - DAY_MS ? deadline : endOfDay(thisYear + 1);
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

type KnownAlert = Pick<MailAlert, "id" | "kind" | "receivedAt" | "status" | "subject" | "applicationId" | "deadlineAt"> & {
  key: string;
};

/**
 * Stores alerts for messages not seen before. Returns the new ones that are
 * recent enough to announce; older ones are kept as history without a toast.
 *
 * A completion email closes the one open request it answers: same kind, same
 * employer, received before it, and not tied to a different application.
 * When it could answer several, none is closed; a stale alert is cheaper than
 * a missed one.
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
  // Recent open alerts, kept current as this batch adds and closes them: a
  // completion can close one; a reminder folds into one.
  const known: KnownAlert[] = (
    database
      .prepare(
        `SELECT id, kind, employer, received_at AS receivedAt, status, subject, application_id AS applicationId, deadline_at AS deadlineAt
         FROM mail_alerts WHERE status = 'open' AND received_at >= ? ORDER BY received_at`
      )
      .all(Math.min(now, ...messages.map((message) => message.date)) - 30 * DAY_MS) as Array<Omit<KnownAlert, "key"> & { employer: string }>
  ).map(({ employer, ...row }) => ({ ...row, key: normalizeEmployerKey(employer) }));
  let nextTempId = -1;

  const announced: Array<{ alert: DetectedAlert & { subject: string; receivedAt: number }; entry: KnownAlert }> = [];
  let found = 0;
  let closed = 0;
  const processed = new Set<string>();
  database.transaction(() => {
    for (const message of [...messages].sort((a, b) => a.date - b.date)) {
      if (!message.messageId || processed.has(message.messageId) || seen.get(message.messageId)) continue;
      processed.add(message.messageId);
      if (isIgnoredSender(message, options.selfAddress)) continue;
      const sender = (message.fromName || message.fromAddress).slice(0, 200);

      // "Thanks for taking the Acme coding challenge" closes Acme's open assessment, not its interview.
      const done = completedWork(message);
      if (done.size) {
        const about = plainKey(`${message.subject} ${guessEmployer(message)}`);
        const identity = options.applications ? certainApplication(message, options.applications) : undefined;
        for (const kind of ALERT_KINDS) {
          if (!(kind === "assessment" ? done.has("assessment") : done.has("interview booked") || done.has("interview held"))) continue;
          const answered = answeredBy(known, kind, message.date, about, identity);
          if (!answered) continue;
          if (!options.dryRun && answered.id > 0) close.run(now, answered.id);
          answered.status = "done";
          closed += 1;
        }
      }

      const alert = requestedWork(message, done, options.applications);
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
      const earlier = remindedOf(known, alert, key, message);
      if (earlier) {
        row("reminder", now);
        if (alert.deadlineAt) {
          if (!options.dryRun && earlier.id > 0) extend.run(alert.deadlineAt, earlier.id);
          earlier.deadlineAt = alert.deadlineAt;
        }
        continue;
      }

      found += 1;
      const recent = now - message.date <= NOTIFY_WITHIN_MS;
      // Still actionable: a stated deadline ahead, or no deadline and new.
      // Otherwise it is history, already handled or missed.
      const actionable = alert.deadlineAt !== undefined ? alert.deadlineAt >= now : recent;
      if (!actionable) {
        row("done", now);
        continue;
      }
      const id = row("open", null);
      const entry: KnownAlert = {
        id: id || nextTempId--,
        kind: alert.kind,
        receivedAt: message.date,
        status: "open",
        key,
        subject: message.subject,
        applicationId: alert.applicationId ?? null,
        deadlineAt: alert.deadlineAt ?? null,
      };
      known.push(entry);
      // Only news is announced; an old invite still open is listed, not toasted.
      if (recent) announced.push({ alert: { ...alert, subject: message.subject, receivedAt: message.date }, entry });
    }
  })();
  // A request answered later in the same batch is not news.
  const fresh = announced
    .filter(({ entry }) => entry.status === "open")
    .map(({ alert, entry }) => ({ ...alert, deadlineAt: entry.deadlineAt ?? undefined }));
  return { found, closed, fresh };
}

const ALERT_KINDS: readonly AlertKind[] = ["assessment", "interview"];

/** The application a message is surely about, when the match is certain. */
function certainApplication(message: MailMessage, applications: MailApplication[]) {
  const match = matchApplication(message, applications);
  return match?.certain ? match.application.id : undefined;
}

/** Alerts tied to two different applications are two different requests. */
function otherApplication(entry: KnownAlert, applicationId: number | undefined) {
  return entry.applicationId !== null && applicationId !== undefined && entry.applicationId !== applicationId;
}

/** The open request a completion answers, when exactly one fits. */
function answeredBy(
  known: KnownAlert[],
  kind: AlertKind,
  completedAt: number,
  about: string,
  identity: number | undefined
): KnownAlert | undefined {
  let candidates = known.filter(
    (entry) =>
      entry.status === "open" &&
      entry.kind === kind &&
      // An older completion email, read again by an overlapping check, cannot answer a newer request.
      entry.receivedAt <= completedAt &&
      ((entry.key && about.includes(` ${entry.key} `)) || (identity !== undefined && entry.applicationId === identity)) &&
      !otherApplication(entry, identity)
  );
  if (candidates.length > 1 && identity !== undefined) {
    const same = candidates.filter((entry) => entry.applicationId === identity);
    if (same.length === 1) candidates = same;
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * The open alert a message reminds you of. The same employer and kind is not
 * enough: a second round or another role's test is a new request. It takes
 * reminder wording, or a reply in the same thread, and no sign of a different
 * application.
 */
function remindedOf(
  known: KnownAlert[],
  alert: DetectedAlert,
  key: string,
  message: MailMessage
): KnownAlert | undefined {
  const reminder = REMINDER.test(`${message.subject}\n${message.text.slice(0, 1000)}`);
  const reply = /^\s*(?:re|aw|sv)\s*:/i.test(message.subject);
  if (!reminder && !reply) return undefined;
  const candidates = known.filter(
    (entry) =>
      entry.status === "open" &&
      entry.kind === alert.kind &&
      (entry.key === key || (alert.applicationId !== undefined && entry.applicationId === alert.applicationId)) &&
      !otherApplication(entry, alert.applicationId) &&
      entry.receivedAt <= message.date &&
      message.date - entry.receivedAt < 21 * DAY_MS
  );
  const subject = threadSubject(message.subject);
  const thread = candidates.filter((entry) => threadSubject(entry.subject) === subject);
  if (thread.length === 1) return thread[0];
  // An ambiguous reminder gets its own alert, preserving every existing deadline.
  return reminder && candidates.length === 1 ? candidates[0] : undefined;
}

/** "Re: Fwd: Acme interview" and "Acme interview" are one thread. */
function threadSubject(subject: string) {
  return subject
    .replace(/^(?:\s*(?:re|fwd?|aw|sv|reminder)\s*:\s*)+/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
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
