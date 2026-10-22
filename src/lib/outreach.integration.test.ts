import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const RESUME = `Jordan Lee
jordan@example.com | github.com/jordanlee

EXPERIENCE
Software Engineer Intern | Contoso | Seattle, WA  Jun 2025 - Sep 2025
• Built REST APIs in Go and PostgreSQL serving 2,000+ requests per second.
• Cut deployment time by 40% by moving CI/CD to GitHub Actions with Docker images.

PROJECTS
Raft KV Store | Go
• Implemented Raft leader election and log replication across 5 nodes.

EDUCATION
State University | B.S. Computer Science | Seattle, WA  May 2026

SKILLS
Languages: Go, Python, SQL
`;

const JOB_DESCRIPTION = `Backend Engineer, New Grad

Requirements:
- Experience building REST APIs with Go or Python
- Familiarity with PostgreSQL

Questions? Reach out to Dana Whitfield, our Technical Recruiter, at dana@payments.example.com.
For accommodations email accommodations@payments.example.com.`;

describe("contacts, outreach, and funnel analytics", () => {
  let contacts: typeof import("./contacts");
  let outreach: typeof import("./outreach");
  let applications: typeof import("./applications");
  let analytics: typeof import("./funnel-analytics");
  let store: typeof import("./job-store");
  let db: typeof import("./db");
  let canonicalJobId: number;
  let otherJobId: number;

  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "job-search-outreach-"));
    process.env.JOB_SEARCH_DB_PATH = path.join(dir, "test.sqlite");
    process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(dir, "missing.json");
    contacts = await import("./contacts");
    outreach = await import("./outreach");
    applications = await import("./applications");
    analytics = await import("./funnel-analytics");
    store = await import("./job-store");
    db = await import("./db");
    const documents = await import("./resume-documents");
    const bank = await import("./evidence-bank");

    const company = store.getCompanyForSync(
      store.upsertCompany({
        company: "Payments Co",
        careersUrl: "https://payments.example.com/careers",
        atsType: "custom",
        sourceCompanyKey: "payments-co",
        priority: 1,
      }).id
    )!;
    const job = (id: string, title: string, description: string) => ({
      externalJobId: id,
      title,
      location: "Seattle, WA",
      url: `https://payments.example.com/jobs/${id}`,
      description,
      descriptionHash: id,
      score: 20,
      scoreReasons: ["Backend/service engineering"],
    });
    store.storeCompanyJobs(
      company,
      [job("be-1", "Backend Engineer, New Grad", JOB_DESCRIPTION), job("be-2", "Platform Engineer", "Requirements:\n- Go services")],
      Date.now(),
      { feedComplete: false }
    );
    const idFor = (externalId: string) =>
      (db.getDb().prepare("SELECT canonical_job_id AS id FROM monitored_jobs WHERE external_job_id = ?").get(externalId) as { id: number }).id;
    canonicalJobId = idFor("be-1");
    otherJobId = idFor("be-2");

    const document = await documents.ingestResumeFile(Buffer.from(RESUME), "resume.txt");
    documents.reviewResumeDocument(document.id, "approved");
    await documents.proposeDocumentEvidence(document.id);
    for (const record of bank.listEvidence({ documentId: document.id })) bank.reviewEvidence(record.id, "approved");
  });

  it("attaches posting contacts with traceable sources and flags employer-level ones", async () => {
    expect(contacts.discoverContactsForJob(canonicalJobId)).toEqual({ created: 1, seen: 0 });
    // Idempotent.
    expect(contacts.discoverContactsForJob(canonicalJobId)).toEqual({ created: 0, seen: 1 });

    const page = "<h2>Our team</h2><p>Priya Raman</p><p>University Recruiting Lead</p>";
    const fetchImpl = (async () => new Response(page, { status: 200 })) as typeof fetch;
    await contacts.discoverContactsFromPage({ url: "https://payments.example.com/team", employer: "Payments Co" }, fetchImpl);

    const forJob = contacts.listContactsForJob(canonicalJobId);
    const dana = forJob.find((contact) => contact.name === "Dana Whitfield")!;
    expect(dana).toMatchObject({
      email: "dana@payments.example.com",
      relevance: "recruiter",
      roleMatch: "named_in_posting",
      uncertain: false,
      sourceKind: "posting",
      sourceUrl: "https://payments.example.com/jobs/be-1",
    });
    expect(dana.sourceExcerpt).toContain("Reach out to Dana Whitfield");
    expect(dana.verifiedAt).toBeGreaterThan(0);
    const priya = forJob.find((contact) => contact.name === "Priya Raman")!;
    expect(priya).toMatchObject({ roleMatch: "employer", uncertain: true, sourceKind: "team_page" });
    // Dana is named for be-1 only; on another role at the employer she is an uncertain match.
    expect(contacts.listContactsForJob(otherJobId).find((contact) => contact.name === "Dana Whitfield")).toMatchObject({
      roleMatch: "employer",
      uncertain: true,
    });
    expect(forJob.map((contact) => contact.email)).not.toContain("accommodations@payments.example.com");
  });

  it("requires a source for user-added contacts", () => {
    expect(() => contacts.addUserContact({ canonicalJobId, name: "Chris Park" })).toThrow(/where this contact came from/);
    const chris = contacts.addUserContact({ canonicalJobId, name: "Chris Park", title: "Engineering Manager", note: "Met at career fair, Oct 2026" });
    expect(chris).toMatchObject({ relevance: "hiring_manager", sourceKind: "user", sourceExcerpt: "Met at career fair, Oct 2026" });
    expect(contacts.listContactsForJob(canonicalJobId).find((contact) => contact.id === chris.id)).toMatchObject({
      roleMatch: "added_for_role",
      uncertain: false,
    });
  });

  it("drafts outreach from the role and approved evidence, keeping history", () => {
    const dana = contacts.listContactsForJob(canonicalJobId).find((contact) => contact.name === "Dana Whitfield")!;
    const thread = outreach.startOutreach(dana.id, canonicalJobId);
    const draft = thread.messages[0];
    expect(draft.subject).toBe("Backend Engineer, New Grad role at Payments Co");
    expect(draft.body).toMatch(/^Hi Dana,/);
    expect(draft.body).toContain("Built REST APIs in Go and PostgreSQL serving 2,000+ requests per second.");
    expect(draft.body).toContain("Most recently I was a Software Engineer Intern at Contoso.");
    expect(draft.body.trim().endsWith("Jordan Lee")).toBe(true);
    expect(draft.validation.issueCount).toBe(0);
    expect(draft.claims.length).toBeGreaterThanOrEqual(2);
    for (const claim of draft.claims) expect(claim.citations.length).toBeGreaterThan(0);

    // An edit that adds an unsupported claim is caught and blocks sending.
    const edited = outreach.saveDraftEdit(thread.id, {
      subject: draft.subject,
      body: `${draft.body.replace("Thanks,", "I also led a team of 12 engineers building Kafka pipelines.\n\nThanks,")}`,
    });
    const latest = edited.messages.at(-1)!;
    expect(edited.messages.map((message) => [message.version, message.status])).toEqual([
      [1, "superseded"],
      [2, "draft"],
    ]);
    expect(latest.validation.issues.map((issue) => issue.type)).toEqual(
      expect.arrayContaining(["unsupported_technology", "unsupported_metric", "unsupported_claim"])
    );
    expect(() => outreach.markSent(thread.id)).toThrow(/unsupported claim/);

    const regenerated = outreach.generateDraft(thread.id, "initial");
    expect(regenerated.messages).toHaveLength(3);
    expect(regenerated.messages.at(-1)!.validation.issueCount).toBe(0);
  });

  it("tracks sends, follow-ups, and replies against the application", () => {
    const thread = outreach.getOutreachForJob(canonicalJobId).threads[0];
    const sentAt = Date.now() - 10 * 86_400_000;
    const sent = outreach.markSent(thread.id, { sentAt });
    expect(sent).toMatchObject({ status: "sent", followUpAt: sentAt + 7 * 86_400_000, followUpDue: true });
    expect(sent.application).toBeUndefined();
    expect(outreach.listOutreachThreads({ due: true }).map((entry) => entry.id)).toContain(thread.id);

    // Applying afterwards links the existing outreach to the application.
    const application = applications.logApplication(canonicalJobId, {
      submittedAt: sentAt + 86_400_000,
      applicationChannel: "referral",
    });
    expect(application.submittedAt).toBe(sentAt + 86_400_000);
    const replied = outreach.recordOutreachEvent(thread.id, { type: "reply", notes: "Dana will forward my resume" });
    expect(replied).toMatchObject({ status: "replied", followUpDue: false, application: { id: application.id } });
    expect(replied.events.map((event) => event.eventType)).toEqual(["sent", "reply"]);
  });

  it("records outcome events and reports the funnel", () => {
    const application = applications.listApplications().find((entry) => entry.canonicalJobId === canonicalJobId)!;
    expect(() =>
      applications.recordApplicationEvent(application.id, { type: "screening", occurredAt: application.submittedAt! - 1 })
    ).toThrow(/before the application/);
    applications.recordApplicationEvent(application.id, { type: "screening", occurredAt: application.submittedAt! + 2 * 86_400_000 });
    applications.recordApplicationEvent(application.id, { type: "interview", occurredAt: application.submittedAt! + 6 * 86_400_000 });
    // External events are recorded once per id.
    const first = applications.recordApplicationEvent(application.id, { type: "offer", source: "tracker", externalId: "chg-1", occurredAt: Date.now() - 1000 });
    const again = applications.recordApplicationEvent(application.id, { type: "offer", source: "tracker", externalId: "chg-1", occurredAt: Date.now() });
    expect(first.created).toBe(true);
    expect(again.created).toBe(false);

    applications.logApplication(otherJobId, {});

    const bySource = analytics.getFunnelReport({ dimension: "source" });
    expect(bySource.overall).toMatchObject({ submitted: 2, open: 1 });
    expect(bySource.overall.interview.count).toBe(1);
    expect(bySource.overall.daysToInterview).toMatchObject({ median: 6, n: 1 });
    expect(bySource.groups.map((group) => group.label)).toEqual(["custom"]);
    expect(bySource.notes.join(" ")).toMatch(/no final outcome yet/);

    const byOutreach = analytics.getFunnelReport({ dimension: "outreach" });
    expect(byOutreach.groups.map((group) => [group.key, group.submitted, group.offer.count])).toEqual(
      expect.arrayContaining([
        ["contacted", 1, 1],
        ["not_contacted", 1, 0],
      ])
    );
    // An application without a known submission date is excluded from timing until it is set.
    const undated = applications.listApplications().find((entry) => entry.canonicalJobId === otherJobId)!;
    db.getDb().prepare("UPDATE applications SET submitted_at = NULL WHERE id = ?").run(undated.id);
    applications.recordApplicationEvent(undated.id, { type: "interview", occurredAt: Date.now() });
    expect(analytics.getFunnelReport({ dimension: "source" }).overall.daysToInterview.n).toBe(1);
    expect(analytics.getFunnelReport({ dimension: "source" }).notes.join(" ")).toMatch(/no known submission date/);
    expect(() => applications.setSubmissionDate(undated.id, Date.now() + 86_400_000)).toThrow(/past/);
    applications.setSubmissionDate(undated.id, Date.now() - 3 * 86_400_000);
    expect(analytics.getFunnelReport({ dimension: "source" }).overall.daysToInterview.n).toBe(2);

    const byChannel = analytics.getFunnelReport({ dimension: "channel" });
    expect(byChannel.groups.find((group) => group.key === "referral")?.submitted).toBe(1);
  });
});
