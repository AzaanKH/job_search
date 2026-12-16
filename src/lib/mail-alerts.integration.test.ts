import os from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alertNotification, detectMailAlert, findDeadline, guessEmployer } from "./mail-alerts";
import type { MailMessage } from "./mail-outcomes";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-10T17:00:00Z");

let nextId = 1;
function mail(overrides: Partial<MailMessage>): MailMessage {
  return {
    messageId: `<a${nextId++}@mail.example.com>`,
    fromName: "Harbor Labs Recruiting",
    fromAddress: "talent@harborlabs.example",
    subject: "Next steps for your application",
    text: "",
    date: NOW - DAY / 2,
    ...overrides,
  };
}

const ASSESSMENT = mail({
  subject: "Your HackerRank Coding Challenge Invitation",
  text: "Hi Sam, thanks for your interest in Harbor Labs. We would like you to take our online coding challenge. Please complete it within 7 days.",
});
const INTERVIEW = mail({
  fromName: "Pier Systems Recruiting",
  fromAddress: "recruiting@piersystems.example",
  subject: "Pier Systems - Technical Interview",
  text: "We enjoyed reviewing your background. Please use this link to schedule a time for your technical interview: https://calendly.com/pier-recruiting/45min",
});

describe("spotting a request", () => {
  it("finds an online assessment and an interview to schedule", () => {
    expect(detectMailAlert(ASSESSMENT)).toMatchObject({ kind: "assessment", employer: "Harbor Labs", deadlineAt: ASSESSMENT.date + 7 * DAY });
    expect(detectMailAlert(INTERVIEW)).toMatchObject({ kind: "interview", employer: "Pier Systems" });
    expect(
      detectMailAlert(mail({ text: "Could you share your availability for a 30 minute call with the hiring manager next week?" }))
    ).toMatchObject({ kind: "interview" });
  });

  it("treats a recorded one-way interview as an assessment", () => {
    const video = mail({ subject: "Digital interview invitation", text: "You have been invited to complete a digital interview. Please complete it by December 1." });
    expect(detectMailAlert(video)).toMatchObject({ kind: "assessment", deadlineAt: new Date(2026, 11, 1, 23, 59).getTime() });
  });

  it("ignores promises, receipts, decisions and digests", () => {
    const receipt =
      "Thank you for applying. Our team will review your application, and if you are selected we will reach out to schedule an interview.";
    expect(detectMailAlert(mail({ subject: "Application received", text: receipt }))).toBeNull();
    expect(detectMailAlert(mail({ subject: "Thanks for taking the coding challenge", text: "We have received your submission." }))).toBeNull();
    expect(
      detectMailAlert(mail({ subject: "Your application", text: "We have decided not to move forward. We will not schedule an interview." }))
    ).toBeNull();
    expect(
      detectMailAlert(mail({ fromName: "Career Digest", fromAddress: "news@digest.example", subject: "5 tips to schedule a time with recruiters" }))
    ).toBeNull();
  });

  it("reads an application receipt as a receipt, unless it hands over a test", () => {
    const shortlist = mail({
      subject: "You have successfully submitted your job application",
      text: "Thank you for applying to Haven Labs. The next step is an interview for shortlisted applicants.",
    });
    expect(detectMailAlert(shortlist)).toBeNull();
    const process = mail({ subject: "Application received", text: "Thank you for applying to Haven Labs. The next step is an interview with the hiring manager." });
    expect(detectMailAlert(process)).toBeNull();
    const policy = mail({ subject: "Application received", text: "Thank you for applying. All applicants complete an online assessment as part of our process." });
    expect(detectMailAlert(policy)).toBeNull();

    const withTest = mail({
      subject: "Application received",
      text:
        "Thank you for applying to Haven Labs; your application has been received. As a next step, please complete the HackerRank assessment within 5 days: https://hackerrank.example/t/abc",
    });
    expect(detectMailAlert(withTest)).toMatchObject({ kind: "assessment", deadlineAt: withTest.date + 5 * DAY });
    // "Thanks for your interest" opens invitations too.
    const forward = mail({ subject: "Your application", text: "Thank you for your interest in Haven Labs. We're excited to move you forward to an interview." });
    expect(detectMailAlert(forward)).toMatchObject({ kind: "interview" });
    const chosen = mail({ text: "Congratulations, you are one of the selected candidates, so please book a time for your interview below." });
    expect(detectMailAlert(chosen)).toMatchObject({ kind: "interview" });
    // A receipt can still ask directly for a time.
    const book = mail({ subject: "Thanks for applying", text: "Thanks for applying to Haven Labs! Please book a time with our recruiter: https://calendly.com/haven/30min" });
    expect(detectMailAlert(book)).toMatchObject({ kind: "interview" });
  });

  it("keeps a request whose next sentence promises later contact", () => {
    const invite = mail({
      text: "Please complete the coding challenge within 7 days. If you are selected to move forward, we will reach out to schedule an interview.",
    });
    expect(detectMailAlert(invite)).toMatchObject({ kind: "assessment" });
    // Hard-wrapped plain text is one sentence across lines.
    const wrapped = mail({ subject: "Your application", text: "Our team will review it, and if you are selected we will reach out\nto schedule an interview." });
    expect(detectMailAlert(wrapped)).toBeNull();
    // An instruction about finishing is not a receipt for finishing.
    const instructions = mail({
      subject: "Haven Labs coding challenge",
      text: "We'd like you to take our coding challenge. Once you have completed the assessment, our team will review your results.",
    });
    expect(detectMailAlert(instructions)).toMatchObject({ kind: "assessment" });
  });

  it("waits for promised invitations while keeping concrete requests elsewhere in the email", () => {
    const subject = "Thanks for applying";
    const promise = "You will receive a HackerRank assessment invitation shortly.";
    expect(detectMailAlert(mail({ subject, text: promise }))).toBeNull();
    expect(detectMailAlert(mail({ subject, text: "You may receive an invitation to complete an online assessment in the next 7 days." }))).toBeNull();
    expect(detectMailAlert(mail({ subject, text: promise + " Please share your availability for an interview." }))).toMatchObject({ kind: "interview" });
  });

  it("finds the next round in a message that thanks you for the last one", () => {
    const next = mail({
      subject: "Next steps",
      text: "Thanks for completing the coding challenge! We'd like to invite you to a technical interview. Please share your availability for next week.",
    });
    expect(detectMailAlert(next)).toMatchObject({ kind: "interview" });
    const booked = mail({ subject: "Interview confirmed", text: "Your interview is confirmed. Need another time? Pick a time here: https://calendly.com/haven/30min" });
    expect(detectMailAlert(booked)).toBeNull();
  });

  it("ignores mail the user sent", () => {
    const own = mail({ fromAddress: "sam@example.com", text: "Happy to schedule a time for the interview." });
    expect(detectMailAlert(own, { selfAddress: "Sam@Example.com" })).toBeNull();
  });
});

describe("naming the employer", () => {
  it("prefers the subject, then the sender, then the domain", () => {
    expect(guessEmployer({ subject: "Quillfield | Next steps", fromName: "Jordan Lee", fromAddress: "jordan@quillfield.example" })).toBe("Quillfield");
    expect(guessEmployer({ subject: "Interview invitation", fromName: "Quillfield Talent Team", fromAddress: "no-reply@ashbyhq.com" })).toBe(
      "Quillfield"
    );
    // A recruiter's name is a person, not the company.
    expect(guessEmployer({ subject: "Checking in", fromName: "Jordan Lee", fromAddress: "jordan@quillfield.example" })).toBe("Quillfield");
    // An assessment vendor is not the employer; the body says who is.
    const vendor = { subject: "HackerRank - Coding Challenge", fromName: "HackerRank", fromAddress: "support@hackerrank.com" };
    expect(guessEmployer({ ...vendor, text: "You have been invited on behalf of Quillfield Robotics to take a test." })).toBe("Quillfield Robotics");
    // With nothing better, the sender is still shown.
    expect(guessEmployer(vendor)).toBe("HackerRank");
  });
});

describe("reading a deadline", () => {
  it("understands relative and calendar dates", () => {
    expect(findDeadline("Please complete it within 72 hours.", NOW)).toBe(NOW + 72 * 3_600_000);
    expect(findDeadline("Your link expires on 12/08/2026.", NOW)).toBe(new Date(2026, 11, 8, 23, 59).getTime());
    expect(findDeadline("Kindly finish before Jan 5.", NOW)).toBe(new Date(2027, 0, 5, 23, 59).getTime());
    expect(findDeadline("We look forward to hearing from you.", NOW)).toBeUndefined();
  });
});

describe("business days and impossible dates", () => {
  it("skips the weekend and keeps the time of day", () => {
    const fridayMorning = new Date(2026, 11, 11, 10, 0).getTime();
    expect(findDeadline("Please complete it within 2 business days.", fridayMorning)).toBe(new Date(2026, 11, 15, 10, 0).getTime());
    expect(findDeadline("Please complete it within 5 business days.", fridayMorning)).toBe(new Date(2026, 11, 18, 10, 0).getTime());
    const saturday = new Date(2026, 11, 12, 9, 30).getTime();
    expect(findDeadline("Reply within one business day.", saturday)).toBe(new Date(2026, 11, 14, 9, 30).getTime());
  });

  it("does not roll a date that is not on the calendar into the next month", () => {
    expect(findDeadline("Please finish by February 30.", NOW)).toBeUndefined();
    expect(findDeadline("Your link expires on 02/30/2027.", NOW)).toBeUndefined();
    expect(findDeadline("Your link expires on 13/01/2027.", NOW)).toBeUndefined();
    expect(findDeadline("Complete it by Feb 29.", NOW)).toBeUndefined();
    expect(findDeadline("Complete it by Feb 29.", new Date(2027, 11, 1).getTime())).toBe(new Date(2028, 1, 29, 23, 59).getTime());
  });
});

describe("the notification", () => {
  it("counts each kind and lists the first few", () => {
    const message = alertNotification([
      { kind: "assessment", employer: "Harbor Labs", phrase: "", subject: "", deadlineAt: new Date(2026, 10, 17, 23, 59).getTime() },
      { kind: "interview", employer: "Pier Systems", phrase: "", subject: "" },
    ]);
    expect(message.title).toBe("1 assessment to take and 1 interview to schedule");
    expect(message.body).toContain("Harbor Labs: assessment, due Nov 17");
    expect(message.body).toContain("Pier Systems: interview");
  });
});

describe("recording alerts", () => {
  let alerts: typeof import("./mail-alerts");
  let db: typeof import("./db");

  beforeAll(async () => {
    process.env.JOB_SEARCH_DB_PATH = path.join(os.tmpdir(), `job-search-alerts-test-${Date.now()}.sqlite`);
    db = await import("./db");
    alerts = await import("./mail-alerts");
  });

  beforeEach(() => {
    db.getDb().prepare("DELETE FROM mail_alerts").run();
  });

  it("announces a new request once and keeps it open", () => {
    const first = alerts.recordMailAlerts([ASSESSMENT, INTERVIEW], { now: NOW });
    expect(first).toMatchObject({ found: 2, closed: 0 });
    expect(first.fresh.map((alert) => alert.employer).sort()).toEqual(["Harbor Labs", "Pier Systems"]);
    expect(alerts.listMailAlerts().map((alert) => alert.employer)).toEqual(["Harbor Labs", "Pier Systems"]);
    expect(alerts.listMailAlerts()[0].link).toContain("rfc822msgid");

    // The next check overlaps the last; the same messages are not news again.
    expect(alerts.recordMailAlerts([ASSESSMENT, INTERVIEW], { now: NOW + DAY })).toMatchObject({ found: 0, fresh: [] });
  });

  it("writes nothing on a dry run", () => {
    expect(alerts.recordMailAlerts([ASSESSMENT], { now: NOW, dryRun: true }).fresh).toHaveLength(1);
    expect(alerts.listMailAlerts()).toEqual([]);
  });

  it("folds a reminder into the first alert and takes its later deadline", () => {
    alerts.recordMailAlerts([ASSESSMENT], { now: NOW });
    const reminder = mail({
      subject: "Reminder: your HackerRank Coding Challenge",
      text: "This is a reminder to complete the Harbor Labs coding challenge. The link expires on 11/20/2026.",
      date: NOW + 2 * DAY,
    });
    expect(alerts.recordMailAlerts([reminder], { now: NOW + 2 * DAY })).toMatchObject({ found: 0, fresh: [] });
    const [open] = alerts.listMailAlerts();
    expect(open.deadlineAt).toBe(new Date(2026, 10, 20, 23, 59).getTime());
  });

  it("closes an assessment when a completion email arrives", () => {
    alerts.recordMailAlerts([ASSESSMENT], { now: NOW });
    const thanks = mail({ subject: "Thanks for taking the Harbor Labs Coding Challenge", text: "Your results have been received.", date: NOW + DAY });
    expect(alerts.recordMailAlerts([thanks], { now: NOW + DAY })).toMatchObject({ closed: 1 });
    expect(alerts.listMailAlerts()).toEqual([]);
    expect(alerts.listMailAlerts({ status: "done" })).toHaveLength(1);
  });

  it("keeps old requests as history without announcing them", () => {
    const old = { ...ASSESSMENT, messageId: "<old@mail.example.com>", date: NOW - 30 * DAY };
    const stillDue = mail({ ...INTERVIEW, messageId: "<due@mail.example.com>", date: NOW - 6 * DAY, text: `${INTERVIEW.text} Please book by November 20.` });
    const result = alerts.recordMailAlerts([old, stillDue], { now: NOW });
    expect(result.fresh).toEqual([]);
    // Past its deadline: done. Deadline ahead: listed, though not toasted.
    expect(alerts.listMailAlerts().map((alert) => alert.employer)).toEqual(["Pier Systems"]);
    expect(alerts.listMailAlerts({ status: "done" }).map((alert) => alert.employer)).toEqual(["Harbor Labs"]);
  });

  const HARBOR_INTERVIEW = mail({
    subject: "Harbor Labs - Technical Interview",
    text: "Please use this link to schedule a time for your technical interview: https://calendly.com/harbor/45min",
  });
  const HARBOR_THANKS = mail({ subject: "Thanks for taking the Harbor Labs coding challenge", text: "We have received your submission.", date: NOW + DAY });

  it("closes only the kind of request a completion answers", () => {
    alerts.recordMailAlerts([ASSESSMENT, HARBOR_INTERVIEW], { now: NOW });
    expect(alerts.recordMailAlerts([HARBOR_THANKS], { now: NOW + DAY })).toMatchObject({ closed: 1 });
    expect(alerts.listMailAlerts().map((alert) => alert.kind)).toEqual(["interview"]);
  });

  it("needs a booking to close an interview, even when the sender confirms something else", () => {
    const receipt = mail({ subject: "Thanks for confirming your email address", date: NOW });
    const booking = mail({ subject: "Thanks for booking your technical interview", date: NOW + DAY });
    expect(alerts.recordMailAlerts([HARBOR_INTERVIEW, receipt], { now: NOW })).toMatchObject({ closed: 0 });
    expect(alerts.recordMailAlerts([booking], { now: NOW + DAY })).toMatchObject({ closed: 1 });
    expect(alerts.listMailAlerts()).toEqual([]);
  });

  it("does not close a request on a receipt or on your own mail", () => {
    alerts.recordMailAlerts([ASSESSMENT], { now: NOW });
    const receipt = mail({
      subject: "Your application has been submitted",
      text: "Thank you for applying to Harbor Labs. Your application has been received.",
      date: NOW + DAY,
    });
    const own = mail({ ...HARBOR_THANKS, messageId: "<own@mail.example.com>", fromName: "Sam", fromAddress: "sam@example.com", subject: `Re: ${HARBOR_THANKS.subject}` });
    expect(alerts.recordMailAlerts([receipt, own], { now: NOW + DAY, selfAddress: "sam@example.com" })).toMatchObject({ closed: 0 });
    expect(alerts.listMailAlerts()).toHaveLength(1);
  });

  it("does not let an older completion, read again, close a newer request", () => {
    alerts.recordMailAlerts([ASSESSMENT, HARBOR_THANKS], { now: NOW + DAY });
    const secondTest = mail({
      subject: "Harbor Labs - System design exercise",
      text: "We'd like you to complete a take-home exercise. It must be completed within 5 days.",
      date: NOW + 3 * DAY,
    });
    expect(alerts.recordMailAlerts([secondTest], { now: NOW + 3 * DAY })).toMatchObject({ found: 1 });
    // The next check overlaps the last and sees the thank-you again.
    expect(alerts.recordMailAlerts([HARBOR_THANKS, secondTest], { now: NOW + 3 * DAY })).toMatchObject({ closed: 0 });
    expect(alerts.listMailAlerts().map((alert) => alert.subject)).toEqual([secondTest.subject]);
  });

  it("closes nothing when a completion could answer either of two requests", () => {
    const secondTest = mail({
      subject: "Harbor Labs - System design exercise",
      text: "We'd like you to complete a take-home exercise. It must be completed within 5 days.",
    });
    alerts.recordMailAlerts([ASSESSMENT, secondTest], { now: NOW });
    expect(alerts.recordMailAlerts([HARBOR_THANKS], { now: NOW + DAY })).toMatchObject({ closed: 0 });
    expect(alerts.listMailAlerts()).toHaveLength(2);
  });

  it("does not announce a request already answered in the same check", () => {
    const batch = [ASSESSMENT, ASSESSMENT, HARBOR_THANKS];
    const preview = alerts.recordMailAlerts(batch, { now: NOW + DAY, dryRun: true });
    expect(alerts.listMailAlerts()).toEqual([]);
    const result = alerts.recordMailAlerts(batch, { now: NOW + DAY });
    expect(result).toMatchObject({ found: 1, closed: 1, fresh: [] });
    expect(preview).toEqual(result);
  });

  it("keeps a new assessment in the same message that confirms the first one", () => {
    const next = mail({
      subject: "Thanks for completing the coding challenge",
      text: "Please take your second online assessment within 3 days.",
      date: NOW,
    });
    const result = alerts.recordMailAlerts([ASSESSMENT, next], { now: NOW });
    expect(result).toMatchObject({ found: 2, closed: 1, fresh: [{ kind: "assessment", deadlineAt: NOW + 3 * DAY }] });
    expect(alerts.listMailAlerts().map((alert) => alert.subject)).toEqual([next.subject]);
    expect(alerts.recordMailAlerts([ASSESSMENT, next], { now: NOW })).toMatchObject({ found: 0, closed: 0 });
  });

  it("leaves both deadlines intact when a reminder could be about either assessment", () => {
    const second = mail({ subject: "Systems exercise", text: "Please take our online assessment within 5 days.", date: NOW });
    const reminder = mail({ subject: "Reminder", text: "Please complete your online assessment within 2 days.", date: NOW + DAY });
    alerts.recordMailAlerts([ASSESSMENT, second, reminder], { now: NOW + DAY });
    const open = alerts.listMailAlerts();
    expect(open.find((alert) => alert.subject === ASSESSMENT.subject)?.deadlineAt).toBe(ASSESSMENT.date + 7 * DAY);
    expect(open.find((alert) => alert.subject === second.subject)?.deadlineAt).toBe(NOW + 5 * DAY);
    expect(open.find((alert) => alert.subject === reminder.subject)?.deadlineAt).toBe(NOW + 3 * DAY);
  });

  it("treats the next round from the same employer as a new request", () => {
    alerts.recordMailAlerts([INTERVIEW], { now: NOW });
    const onsite = mail({
      ...INTERVIEW,
      messageId: "<onsite@mail.example.com>",
      subject: "Pier Systems - Onsite Interview",
      text: "We'd like to invite you to an onsite interview. Please share your availability for next week.",
      date: NOW + 2 * DAY,
    });
    expect(alerts.recordMailAlerts([onsite], { now: NOW + 2 * DAY })).toMatchObject({ found: 1 });
    expect(alerts.listMailAlerts()).toHaveLength(2);

    // A reply in the thread is the same request.
    const nudge = mail({ ...onsite, messageId: "<nudge@mail.example.com>", subject: `Re: ${onsite.subject}`, text: "Could you share your availability for next week?", date: NOW + 3 * DAY });
    expect(alerts.recordMailAlerts([nudge], { now: NOW + 3 * DAY })).toMatchObject({ found: 0 });
    expect(alerts.listMailAlerts()).toHaveLength(2);
  });

  it("announces a reminder for a request that was only filed as history", () => {
    const old = { ...ASSESSMENT, messageId: "<old-invite@mail.example.com>", date: NOW - 10 * DAY };
    // Its 7 days ran out before the first check read it.
    alerts.recordMailAlerts([old], { now: NOW - 2 * DAY });
    expect(alerts.listMailAlerts()).toEqual([]);
    const reminder = mail({
      subject: "Reminder: your HackerRank Coding Challenge",
      text: "This is a reminder to complete the Harbor Labs coding challenge. The link expires on 11/20/2026.",
    });
    expect(alerts.recordMailAlerts([reminder], { now: NOW }).fresh).toHaveLength(1);
  });

  it("keeps requests for two applications at one employer apart", () => {
    const applications = [
      { id: 101, employer: "Harbor Labs", title: "Backend Engineer Intern", submittedAt: NOW - 20 * DAY, outcomes: [] },
      { id: 102, employer: "Harbor Labs", title: "Data Engineer Intern", submittedAt: NOW - 20 * DAY, outcomes: [] },
    ];
    const backend = mail({ subject: "Harbor Labs Backend Engineer Intern: coding challenge", text: ASSESSMENT.text, date: NOW - DAY });
    const data = mail({
      subject: "Reminder: Harbor Labs Data Engineer Intern coding challenge",
      text: "Please complete the Data Engineer Intern coding challenge within 3 days.",
    });
    const done = mail({ subject: "Thanks for completing the Harbor Labs Data Engineer Intern coding challenge", date: NOW + DAY / 4 });
    // Dry run: alerts are not stored, so made-up application ids need no rows.
    const result = alerts.recordMailAlerts([backend, data, done], { now: NOW + DAY / 4, dryRun: true, applications });
    expect(result).toMatchObject({ found: 2, closed: 1 });
    expect(result.fresh.map((alert) => alert.applicationId)).toEqual([101]);
  });

  it("lets the user mark one done or dismiss it", () => {
    alerts.recordMailAlerts([ASSESSMENT], { now: NOW });
    const [open] = alerts.listMailAlerts();
    alerts.setMailAlertStatus(open.id, "dismissed");
    expect(alerts.listMailAlerts()).toEqual([]);
    expect(() => alerts.setMailAlertStatus(99_999, "done")).toThrow("not found");
  });
});
