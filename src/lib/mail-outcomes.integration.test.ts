import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { decodeBodyPart, findTextPart, mailConfigFromEnv } from "./mail-inbox";
import {
  classifyMessage,
  matchApplication,
  planMailOutcomes,
  type MailApplication,
  type MailMessage,
} from "./mail-outcomes";
import type { FetchedJob } from "./types";

const DAY = 86_400_000;
const APPLIED = Date.parse("2026-10-20T18:00:00Z");

let nextId = 1;
function mail(overrides: Partial<MailMessage>): MailMessage {
  return {
    messageId: `<m${nextId++}@mail.example.com>`,
    fromName: "Harbor Labs Recruiting",
    fromAddress: "no-reply@us.greenhouse-mail.io",
    subject: "Your application to Harbor Labs",
    text: "",
    date: APPLIED + 5 * DAY,
    ...overrides,
  };
}

const REJECTION_TEXT =
  "Thank you for applying to the Software Engineer I, Storage role. After careful review, we have decided not to move forward with your application at this time.";

describe("reading a reply", () => {
  it("recognizes a decision by its wording", () => {
    expect(classifyMessage({ subject: "Update on your application", text: REJECTION_TEXT })?.type).toBe("rejection");
    expect(
      classifyMessage({ subject: "Your candidacy", text: "We have chosen to move forward with other candidates for this position." })?.type
    ).toBe("rejection");
    expect(
      classifyMessage({ subject: "Next steps", text: "We would like to schedule a phone screen for the Software Engineer role." })?.type
    ).toBe("interview");
    expect(
      classifyMessage({ subject: "Your application", text: "Please complete the online assessment for this position within 7 days." })?.type
    ).toBe("screening");
    expect(classifyMessage({ subject: "Good news", text: "We are pleased to offer you the position of Software Engineer." })?.type).toBe(
      "offer"
    );
  });

  it("does not read a receipt as an interview", () => {
    const receipt =
      "Thank you for applying to Harbor Labs. We have received your application. If you are selected, a recruiter will reach out to schedule an interview.";
    expect(classifyMessage({ subject: "Application received", text: receipt })).toBeNull();
    expect(classifyMessage({ subject: "Thanks for applying", text: "We received your application and will review it." })).toBeNull();
  });

  it("ignores mail that is not about an application", () => {
    expect(classifyMessage({ subject: "Your order", text: "Unfortunately your package is delayed and is not moving forward today." })).toBeNull();
    expect(classifyMessage({ subject: "Weekly digest", text: "Ten new articles for you." })).toBeNull();
  });
});

describe("matching a reply to an application", () => {
  const storage: MailApplication = { id: 1, employer: "Harbor Labs", title: "Software Engineer I, Storage", submittedAt: APPLIED, outcomes: [] };
  const billing: MailApplication = { id: 2, employer: "Harbor Labs", title: "Software Engineer I, Billing", submittedAt: APPLIED, outcomes: [] };
  const pier: MailApplication = { id: 3, employer: "Pier Systems, Inc.", title: "Software Engineer Intern", submittedAt: APPLIED, outcomes: [] };

  it("finds the employer in the sender, its domain, or the subject", () => {
    expect(matchApplication(mail({}), [storage, pier])).toMatchObject({ application: storage, certain: true });
    const fromDomain = mail({ fromName: "Talent Team", fromAddress: "careers@piersystems.example", subject: "An update" });
    expect(matchApplication(fromDomain, [storage, pier])).toMatchObject({ application: pier, certain: true });
    const stranger = mail({ fromName: "Quay Works", fromAddress: "jobs@quayworks.example", subject: "Your application to Quay Works" });
    expect(matchApplication(stranger, [storage, pier])).toBeNull();
  });

  it("asks first when the subject names a role other than the only application at that employer", () => {
    const other = mail({ subject: "Harbor Labs | Update regarding your application for the Data Platform Engineer Intern role" });
    expect(matchApplication(other, [storage, pier])).toMatchObject({ application: storage, certain: false });
    const same = mail({ subject: "Harbor Labs | Your application for Software Engineer I, Storage" });
    expect(matchApplication(same, [storage, pier])).toMatchObject({ application: storage, certain: true });
  });

  it("uses the role named in the message to choose between applications at one employer", () => {
    expect(matchApplication(mail({ text: REJECTION_TEXT }), [storage, billing])).toMatchObject({ application: storage, certain: true });
    const vague = matchApplication(mail({ text: "We have decided not to move forward with your application." }), [storage, billing]);
    expect(vague?.certain).toBe(false);
    expect(vague?.note).toContain("2 applications");
  });

  it("quotes of the full title pick the right one among similar roles", () => {
    const intern: MailApplication = { id: 4, employer: "Harbor Labs", title: "Software Engineer Intern", submittedAt: APPLIED, outcomes: [] };
    const robotics: MailApplication = { ...intern, id: 5, title: "Software Engineer Intern, Robotics - 2027" };
    const text = "Thank you for applying to Software Engineer Intern, Robotics - 2027. We will not be moving forward.";
    expect(matchApplication(mail({ text }), [intern, robotics])).toMatchObject({ application: robotics, certain: true });
  });

  it("does not take a hiring system's own name as the employer", () => {
    const workday: MailApplication = { id: 6, employer: "Workday", title: "Software Engineer", submittedAt: APPLIED, outcomes: [] };
    const relayed = mail({
      fromName: "Workday",
      fromAddress: "donotreply@myworkday.com",
      subject: "Application update",
      text: `Thank you for your interest in Harbor Labs. ${REJECTION_TEXT}`,
    });
    expect(matchApplication(relayed, [workday, storage])).toMatchObject({ application: storage, certain: false, bodyOnly: true });
    // Mail that names Workday as the employer still matches it.
    const direct = mail({ fromName: "Workday", fromAddress: "donotreply@myworkday.com", subject: "Your application to Workday" });
    expect(matchApplication(direct, [workday, storage])).toMatchObject({ application: workday, certain: true });
  });

  it("drops a job alert that mentions an employer and interviews in passing", () => {
    const alert = mail({
      fromName: "Job Alerts",
      fromAddress: "alerts@jobboard.example",
      subject: "New roles for you",
      text: "Harbor Labs is hiring. Apply to a new role today and schedule an interview.",
    });
    expect(planMailOutcomes([alert], [storage])).toEqual([]);
  });

  it("is unsure when the employer is named only in the body, and ignores mail older than the application", () => {
    const bodyOnly = mail({ fromName: "Staffing Partners", subject: "An update", text: "Regarding your application with Harbor Labs." });
    expect(matchApplication(bodyOnly, [storage])).toMatchObject({ certain: false });
    expect(matchApplication(mail({ date: APPLIED - 10 * DAY }), [storage])).toBeNull();
  });

  it("records only a clear rejection without asking", () => {
    const findings = planMailOutcomes(
      [
        mail({ text: REJECTION_TEXT }),
        mail({
          fromName: "Pier Systems",
          subject: "Interview with Pier Systems",
          text: "We would like to schedule a phone screen for the intern role.",
        }),
        mail({ subject: "Application received", text: "Thank you for applying. We received your application." }),
      ],
      [storage, billing, pier]
    );
    expect(findings.map((finding) => [finding.type, finding.application.id, finding.action])).toEqual([
      ["rejection", 1, "record"],
      ["interview", 3, "review"],
    ]);
  });

  it("does not reject an application twice", () => {
    const findings = planMailOutcomes([mail({ text: REJECTION_TEXT }), mail({ text: REJECTION_TEXT, date: APPLIED + 9 * DAY })], [storage]);
    expect(findings).toHaveLength(1);
    expect(planMailOutcomes([mail({ text: REJECTION_TEXT })], [{ ...storage, outcomes: ["rejection"] }])).toEqual([]);
  });
});

describe("mailbox plumbing", () => {
  it("reads settings only when both are present, ignoring spaces in the app password", () => {
    expect(mailConfigFromEnv({ GMAIL_USER: "person@example.com" })).toBeNull();
    expect(mailConfigFromEnv({ GMAIL_USER: " person@example.com ", GMAIL_APP_PASSWORD: "abcd efgh ijkl mnop" })).toEqual({
      user: "person@example.com",
      password: "abcdefghijklmnop",
      host: "imap.gmail.com",
      port: 993,
    });
  });

  it("prefers the plain-text part and skips attachments", () => {
    const structure = {
      type: "multipart/mixed",
      childNodes: [
        {
          type: "multipart/alternative",
          part: "1",
          childNodes: [
            { type: "text/plain", part: "1.1", encoding: "QUOTED-PRINTABLE", parameters: { charset: "iso-8859-1" } },
            { type: "text/html", part: "1.2" },
          ],
        },
        { type: "text/plain", part: "2", disposition: "attachment" },
      ],
    };
    expect(findTextPart(structure)).toEqual({ part: "1.1", html: false, encoding: "quoted-printable", charset: "iso-8859-1" });
    expect(findTextPart({ type: "text/html" })).toEqual({ part: "1", html: true, encoding: "7bit", charset: "utf-8" });
    expect(findTextPart({ type: "image/png", part: "1" })).toBeNull();
  });

  it("decodes part bytes fetched still encoded, even when cut off", () => {
    const text = "We won’t be moving forward with your application.";
    const base64 = Buffer.from(text).toString("base64").replace(/(.{20})/g, "$1\r\n");
    expect(decodeBodyPart(Buffer.from(base64), "base64", "utf-8")).toBe(text);
    // Cut mid-way through a base64 quantum: the readable start survives.
    expect(decodeBodyPart(Buffer.from(base64.slice(0, 31)), "base64", "UTF-8")).toMatch(/^We won’t/);

    const qp = Buffer.from("Caf=E9 team: we are not =\r\nable to move forward=2E =3");
    expect(decodeBodyPart(qp, "quoted-printable", "ISO-8859-1")).toBe("Café team: we are not able to move forward. =3");
    expect(decodeBodyPart(Buffer.from("plain"), "7bit", "x-unknown-charset")).toBe("plain");
  });
});

describe("recording outcomes from mail", () => {
  let store: typeof import("./job-store");
  let outcomes: typeof import("./mail-outcomes");
  let applications: typeof import("./applications");
  let inbox: typeof import("./mail-inbox");
  let submitted = 0;

  const eventsFor = (employer: string) =>
    applications
      .listApplications()
      .filter((application) => application.employer === employer)
      .flatMap((application) => application.events.filter((event) => event.eventType !== "submitted"));

  beforeAll(async () => {
    process.env.JOB_SEARCH_DB_PATH = path.join(os.tmpdir(), `job-search-mail-test-${Date.now()}.sqlite`);
    process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(os.tmpdir(), "missing-profile.json");
    store = await import("./job-store");
    outcomes = await import("./mail-outcomes");
    applications = await import("./applications");
    inbox = await import("./mail-inbox");
    const job = (id: string, title: string): FetchedJob => ({
      externalJobId: id,
      title,
      location: "Seattle, WA",
      url: `https://mail.example.com/jobs/${id}`,
      description: "Build backend APIs and distributed services in Go on AWS. New graduates welcome.",
      descriptionHash: `hash-${id}`,
      score: 20,
      scoreReasons: ["Backend/service engineering"],
    });
    const add = (name: string, jobs: FetchedJob[]) => {
      const key = name.toLowerCase().replace(/\W+/g, "-");
      const company = store.getCompanyForSync(
        store.upsertCompany({ company: name, careersUrl: `https://${key}.example.com/careers`, atsType: "custom", sourceCompanyKey: key, priority: 1 }).id
      )!;
      store.storeCompanyJobs(company, jobs, Date.now(), { feedComplete: false });
    };
    add("Harbor Labs", [job("h1", "Software Engineer I, Storage")]);
    add("Pier Systems", [job("p1", "Software Engineer Intern")]);
    for (const role of store.getRecommendations({ status: "active", limit: 10 })) store.setJobStatus(role.monitoredJobId, "applied");
    submitted = Date.now();
  });

  it("records a clear rejection once and holds an interview for confirmation", () => {
    const messages = [
      mail({ text: REJECTION_TEXT, date: submitted + DAY }),
      mail({
        fromName: "Pier Systems",
        subject: "Interview with Pier Systems",
        text: "We would like to schedule a phone screen for the intern role.",
        date: submitted + 2 * DAY,
      }),
    ];

    const preview = outcomes.processMailMessages(messages, { dryRun: true });
    expect([preview.recorded.length, preview.suggested.length]).toEqual([1, 1]);
    expect(eventsFor("Harbor Labs")).toEqual([]);
    expect(outcomes.listMailSuggestions()).toEqual([]);

    const first = outcomes.processMailMessages(messages);
    expect(first.recorded.map((item) => [item.type, item.employer])).toEqual([["rejection", "Harbor Labs"]]);
    expect(eventsFor("Harbor Labs")).toMatchObject([{ eventType: "rejection", source: "gmail", occurredAt: submitted + DAY }]);
    expect(eventsFor("Pier Systems")).toEqual([]);

    // The same mail read again changes nothing.
    const again = outcomes.processMailMessages(messages);
    expect([again.alreadyHandled, again.recorded.length, again.suggested.length]).toEqual([2, 0, 0]);
    expect(eventsFor("Harbor Labs")).toHaveLength(1);
  });

  it("records a suggestion when accepted, as the outcome the user picks", () => {
    const [suggestion] = outcomes.listMailSuggestions();
    expect(suggestion).toMatchObject({
      employer: "Pier Systems",
      type: "interview",
      sender: "Pier Systems",
      subject: "Interview with Pier Systems",
      alternatives: [],
    });
    outcomes.resolveMailSuggestion(suggestion.id, { action: "accept", type: "screening" });
    expect(eventsFor("Pier Systems")).toMatchObject([{ eventType: "screening", source: "gmail" }]);
    expect(outcomes.listMailSuggestions()).toEqual([]);
    expect(() => outcomes.resolveMailSuggestion(suggestion.id, { action: "dismiss" })).toThrow("already handled");
  });

  it("does not suggest a dismissed message again", () => {
    const offer = mail({
      fromName: "Pier Systems",
      subject: "Offer from Pier Systems",
      text: "We are pleased to offer you the intern position.",
      date: submitted + 3 * DAY,
    });
    outcomes.processMailMessages([offer]);
    const [suggestion] = outcomes.listMailSuggestions();
    expect(suggestion.type).toBe("offer");
    outcomes.resolveMailSuggestion(suggestion.id, { action: "dismiss" });
    expect(outcomes.processMailMessages([offer]).alreadyHandled).toBe(1);
    expect(outcomes.listMailSuggestions()).toEqual([]);
    expect(eventsFor("Pier Systems")).toHaveLength(1);
  });

  it("starts from the first application, then from just before the last check", async () => {
    const firstStart = outcomes.mailCheckStart()!;
    expect(Math.abs(firstStart - submitted)).toBeLessThan(60_000);

    const config = { user: "person@example.com", password: "x", host: "imap.example.com", port: 993 };
    let askedSince = 0;
    const fetchMail = async (_config: typeof config, since: Date) => {
      askedSince = since.getTime();
      return [] as MailMessage[];
    };
    // A dry run does not move the marker.
    await inbox.checkMailForOutcomes({ dryRun: true, config, fetchMail });
    expect(outcomes.mailCheckStart()).toBe(firstStart);

    const result = await inbox.checkMailForOutcomes({ config, fetchMail });
    expect(askedSince).toBe(firstStart);
    expect(result).toMatchObject({ scanned: 0, dryRun: false });
    const next = outcomes.mailCheckStart()!;
    expect(Date.now() - next).toBeGreaterThan(2.9 * DAY);
    expect(Date.now() - next).toBeLessThan(3.1 * DAY);
  });

  it("refuses to run without mailbox settings", async () => {
    delete process.env.GMAIL_USER;
    delete process.env.GMAIL_APP_PASSWORD;
    await expect(inbox.checkMailForOutcomes()).rejects.toThrow("GMAIL_USER");
  });
});
