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

  it("lets the user mark one done or dismiss it", () => {
    alerts.recordMailAlerts([ASSESSMENT], { now: NOW });
    const [open] = alerts.listMailAlerts();
    alerts.setMailAlertStatus(open.id, "dismissed");
    expect(alerts.listMailAlerts()).toEqual([]);
    expect(() => alerts.setMailAlertStatus(99_999, "done")).toThrow("not found");
  });
});
