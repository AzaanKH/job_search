import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { MailApplication, MailMessage } from "./mail-outcomes";
import { findUnloggedApplication, receiptEmployer, roleTitle } from "./mail-unlogged";
import type { FetchedJob } from "./types";

const DAY = 86_400_000;
const START = Date.parse("2026-10-20T18:00:00Z");

let nextId = 1;
function mail(overrides: Partial<MailMessage>): MailMessage {
  return {
    messageId: `<u${nextId++}@mail.example.com>`,
    fromName: "Harbor Labs",
    fromAddress: "no-reply@us.greenhouse-mail.io",
    subject: "Thank you for applying to Harbor Labs!",
    text: "Thank you for your application for the Software Engineer, Payments role. Our team will review it soon.",
    date: START,
    ...overrides,
  };
}

const REJECTION =
  "Thank you for applying to the Software Engineer, Payments role. After careful review, we have decided not to move forward with your application.";

describe("reading a receipt", () => {
  it("finds the employer in the subject, the body, or the sender", () => {
    expect(receiptEmployer(mail({ subject: "Thank You From Harbor Labs - Data Analyst" }))).toBe("Harbor Labs");
    expect(receiptEmployer(mail({}))).toBe("Harbor Labs");
    expect(receiptEmployer(mail({ fromName: "Workable", subject: "Thanks for applying to Pier Systems" }))).toBe("Pier Systems");
    expect(
      receiptEmployer(mail({ subject: "Application received", text: "Thanks so much for your interest in Quillfield Robotics. We will be in touch." }))
    ).toBe("Quillfield Robotics");
    // "application for <your name>" names you, not the employer.
    expect(
      receiptEmployer(
        mail({
          fromName: "Quillfield Careers",
          fromAddress: "careers@quillfield.example",
          subject: "Successfully submitted application for Sam Rivera",
          text: "Your application was submitted.",
        })
      )
    ).toBe("Quillfield");
    // A hiring system alone is not an employer.
    expect(receiptEmployer(mail({ fromName: "Workable", subject: "Your application", text: "We received it." }))).toBeNull();
  });

  it("finds the role and drops the sentence around it", () => {
    expect(roleTitle({ subject: "Harbor Labs - Software Engineer (Entry Level) - Application Received", text: "" }, "Harbor Labs")).toBe(
      "Software Engineer (Entry Level)"
    );
    expect(roleTitle({ subject: "Received!", text: "Thank you so much for your interest in AI Backend Engineer at Pier Systems!" }, "Pier Systems")).toBe(
      "AI Backend Engineer"
    );
    expect(
      roleTitle(
        { subject: "Thank you", text: "Thank you for your application for the Jr. UI Developer (Remote), and we are delighted you applied." },
        "Harbor Labs"
      )
    ).toBe("Jr. UI Developer (Remote)");
    expect(roleTitle({ subject: "R-10423 Associate Data Engineer I | Harbor Labs", text: "" }, "Harbor Labs")).toBe("Associate Data Engineer I");
    expect(roleTitle({ subject: "Thanks for applying to Harbor Labs", text: "We received your application." }, "Harbor Labs")).toBe("");
  });

  it("ignores job alerts and mail about applications already logged", () => {
    expect(findUnloggedApplication(mail({ subject: "Harbor Labs - Here is a new job that might interest you!" }), [])).toBeNull();
    const logged: MailApplication = { id: 1, employer: "Harbor Labs", title: "Software Engineer, Payments", submittedAt: START - DAY, outcomes: [] };
    expect(findUnloggedApplication(mail({}), [logged])).toBeNull();
    // The same role in other words is still the logged one.
    const entryLevel = { ...logged, title: "Software Engineer, Payments (Entry Level)" };
    expect(findUnloggedApplication(mail({}), [entryLevel])).toBeNull();
    // Another role at a logged employer is a new application.
    const otherRole = mail({ subject: "Harbor Labs - Data Analyst - Application Received", text: "We received your application." });
    expect(findUnloggedApplication(otherRole, [logged])).toEqual({ kind: "applied", employer: "Harbor Labs", title: "Data Analyst" });
    expect(findUnloggedApplication(mail({}), [])).toEqual({ kind: "applied", employer: "Harbor Labs", title: "Software Engineer, Payments" });
    expect(findUnloggedApplication(mail({ subject: "Your application to Harbor Labs", text: REJECTION }), [])).toMatchObject({ kind: "rejected" });
  });
});

describe("suggesting and logging", () => {
  let store: typeof import("./job-store");
  let unlogged: typeof import("./mail-unlogged");
  let applications: typeof import("./applications");
  let db: typeof import("./db");

  beforeAll(async () => {
    process.env.JOB_SEARCH_DB_PATH = path.join(os.tmpdir(), `job-search-unlogged-test-${Date.now()}.sqlite`);
    process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(os.tmpdir(), "missing-profile.json");
    db = await import("./db");
    store = await import("./job-store");
    unlogged = await import("./mail-unlogged");
    applications = await import("./applications");
    const job: FetchedJob = {
      externalJobId: "q1",
      title: "Robotics Software Engineer",
      location: "Seattle, WA",
      url: "https://quillfield.example.com/jobs/q1",
      description: "Build robot software in C++ and Python. New graduates welcome.",
      descriptionHash: "hash-q1",
      score: 20,
      scoreReasons: ["Robotics"],
    };
    const company = store.getCompanyForSync(
      store.upsertCompany({
        company: "Quillfield Robotics",
        careersUrl: "https://quillfield.example.com/careers",
        atsType: "custom",
        sourceCompanyKey: "quillfield",
        priority: 1,
      }).id
    )!;
    store.storeCompanyJobs(company, [job], Date.now(), { feedComplete: false });
  });

  it("keeps one suggestion per role, with the receipt and the rejection dates", () => {
    const receipt = mail({});
    const rejection = mail({ subject: "Update from Harbor Labs", text: REJECTION, date: START + 9 * DAY });
    // An update that names no role belongs to the one Harbor Labs role on file.
    const vague = mail({ subject: "Harbor Labs Application Update", text: "We are not moving forward with your candidacy.", date: START + 10 * DAY });

    expect(unlogged.recordUnloggedApplications([receipt, rejection], { dryRun: true })).toMatchObject({ found: 1, updated: 1 });
    expect(unlogged.listUnloggedApplications()).toEqual([]);

    expect(unlogged.recordUnloggedApplications([receipt, rejection, vague])).toMatchObject({ found: 1, updated: 2 });
    // The next check overlaps the last; nothing is counted twice.
    expect(unlogged.recordUnloggedApplications([receipt, rejection, vague])).toMatchObject({ found: 0, updated: 0 });
    expect(unlogged.listUnloggedApplications()).toMatchObject([
      { employer: "Harbor Labs", title: "Software Engineer, Payments", appliedAt: START, rejectedAt: START + 10 * DAY, posting: null, messages: 3 },
    ]);
  });

  it("logs onto a stored posting when there is one", () => {
    unlogged.recordUnloggedApplications([
      mail({
        fromName: "Quillfield Robotics",
        fromAddress: "jobs@quillfield.example.com",
        subject: "Thanks for applying to Quillfield Robotics",
        text: "Thank you for your application for the Robotics Software Engineer position.",
        date: START + DAY,
      }),
    ]);
    const suggestion = unlogged.listUnloggedApplications().find((item) => item.employer === "Quillfield Robotics")!;
    expect(suggestion.posting?.title).toBe("Robotics Software Engineer");

    const applicationId = unlogged.logUnloggedApplication(suggestion.id, { applicationChannel: "simplify" });
    expect(applications.getApplication(applicationId)?.applicationChannel).toBe("simplify");
    const application = applications.getApplication(applicationId)!;
    expect(application).toMatchObject({ canonicalJobId: suggestion.posting!.canonicalJobId, submittedAt: START + DAY });
    expect(application.events.map((event) => event.eventType)).toEqual(["submitted"]);
  });

  it("logs onto a placeholder posting that never shows among matches, with its rejection", () => {
    const [suggestion] = unlogged.listUnloggedApplications();
    expect(suggestion.employer).toBe("Harbor Labs");
    const application = applications.getApplication(unlogged.logUnloggedApplication(suggestion.id))!;
    expect(application).toMatchObject({ employer: "Harbor Labs", title: "Software Engineer, Payments", submittedAt: START });
    expect(application.events.map((event) => [event.eventType, event.occurredAt, event.source])).toEqual([
      ["submitted", START, expect.any(String)],
      ["rejection", START + 10 * DAY, "gmail"],
    ]);
    expect(store.getRecommendations({ status: "active", limit: 50 }).some((role) => role.employer === "Harbor Labs")).toBe(false);
    expect(unlogged.listUnloggedApplications()).toEqual([]);
    expect(() => unlogged.logUnloggedApplication(suggestion.id)).toThrow("not found");

    // Later mail about it is the outcome reader's job now.
    expect(unlogged.recordUnloggedApplications([mail({ subject: "Harbor Labs: next steps", date: START + 12 * DAY })])).toMatchObject({ found: 0 });
  });

  it("sets aside a suggestion that is not yours", () => {
    unlogged.recordUnloggedApplications([mail({ fromName: "Pier Systems", subject: "Thanks for applying to Pier Systems", text: "We got your application." })]);
    const [suggestion] = unlogged.listUnloggedApplications();
    unlogged.dismissUnloggedApplication(suggestion.id);
    expect(unlogged.listUnloggedApplications()).toEqual([]);
    const row = db.getDb().prepare("SELECT status FROM mail_application_suggestions WHERE id = ?").get(suggestion.id) as { status: string };
    expect(row.status).toBe("dismissed");
  });
});
