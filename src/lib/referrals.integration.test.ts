import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rollbackAfterTest } from "@/test/rollback";
import { CONNECTION_NOTE_LIMIT, connectionNote } from "./connection-note";

const DAY = 86_400_000;

describe("referral plan", () => {
  let store: typeof import("./job-store");
  let contacts: typeof import("./contacts");
  let outreach: typeof import("./outreach");
  let targets: typeof import("./targets");
  let referrals: typeof import("./referrals");

  beforeAll(async () => {
    store = await import("./job-store");
    contacts = await import("./contacts");
    outreach = await import("./outreach");
    targets = await import("./targets");
    referrals = await import("./referrals");
    const { getDb } = await import("./db");
    // One approved fact, so drafts can be written.
    getDb()
      .prepare(
        `INSERT INTO evidence_records (created_at, updated_at, evidence_key, version, kind, statement, fields_json, excerpt, origin, review_status)
         VALUES (1, 1, 'fact-1', 1, 'accomplishment', 'Built REST APIs in Go', '{}', 'Built REST APIs in Go', 'user', 'approved')`
      )
      .run();
    for (const [name, score] of [["Harbor Labs", 30], ["Pier Systems", 20], ["Quillfield", 15]] as const) {
      const key = name.toLowerCase().replace(" ", "");
      const { id } = store.upsertCompany({
        company: name,
        careersUrl: `https://boards.greenhouse.io/${key}`,
        atsType: "greenhouse",
        sourceCompanyKey: key,
        priority: 1,
      });
      store.storeCompanyJobs(
        store.getCompanyForSync(id)!,
        [
          {
            externalJobId: `${key}-1`,
            title: "Software Engineer I",
            location: "Seattle, WA",
            url: `https://boards.greenhouse.io/${key}/jobs/${7000 + score}`,
            description: "Build REST APIs in Go. New graduates welcome.",
            descriptionHash: key,
            score,
            scoreReasons: ["Early-career level"],
          },
        ],
        Date.now(),
        { feedComplete: true }
      );
    }
  });
  beforeEach(rollbackAfterTest);

  const steps = (now?: number) => referrals.getReferralPlan({ now }).companies.map((company) => [company.employer, company.step]);
  const jobAt = (employer: string) => store.listActiveRecommendations().find((role) => role.employer === employer)!.canonicalJobId!;
  const save = (employer: string, name: string) =>
    contacts.addUserContact({ employer, name, title: "Software Engineer", profileUrl: "https://example.com/profile" });

  it("uses the best matches' employers until a target has an open match", () => {
    const plan = referrals.getReferralPlan();
    expect(plan).toMatchObject({ fromTargets: false, sentThisWeek: 0 });
    expect(steps()).toEqual([["Harbor Labs", "find"], ["Pier Systems", "find"], ["Quillfield", "find"]]);
    expect(plan.companies[0].peopleSearches[0].url).toContain("linkedin.com/search/results/people");

    targets.addTarget("Quillfield");
    expect(referrals.getReferralPlan().fromTargets).toBe(true);
    expect(steps()).toEqual([["Quillfield", "find"]]);
  });

  it("walks one company from finding a person to a reply", () => {
    targets.addTarget("Harbor Labs");
    targets.addTarget("Pier Systems");
    const rowan = save("Pier Systems", "Rowan Vale");
    expect(steps()).toEqual([["Pier Systems", "message"], ["Harbor Labs", "find"]]);

    const jobId = jobAt("Pier Systems");
    const thread = outreach.startOutreach(rowan.id, jobId);
    const draft = thread.messages[0];
    expect(draft.body).toContain("Would you be open to referring me?");
    expect(draft.validation.issueCount).toBe(0);
    expect(steps()[0]).toEqual(["Pier Systems", "message"]);

    outreach.markSent(thread.id);
    expect(referrals.getReferralPlan().sentThisWeek).toBe(1);
    // Waiting goes last until the follow-up is due, then first.
    expect(steps()).toEqual([["Harbor Labs", "find"], ["Pier Systems", "waiting"]]);
    const later = Date.now() + 8 * DAY;
    expect(steps(later)[0]).toEqual(["Pier Systems", "follow_up"]);
    expect(referrals.getReferralPlan({ now: later }).sentThisWeek).toBe(0);

    outreach.recordOutreachEvent(thread.id, { type: "reply" });
    expect(steps()[0]).toEqual(["Pier Systems", "replied"]);
    // Applying settles it; the next person there would be a new search.
    store.setJobStatus(store.listActiveRecommendations().find((role) => role.employer === "Pier Systems")!.monitoredJobId, "applied");
    expect(steps()).toEqual([["Harbor Labs", "find"]]);
  });

  it("looks for someone else when the only person did not answer", () => {
    targets.addTarget("Harbor Labs");
    const thread = outreach.startOutreach(save("Harbor Labs", "Casey Reed").id, jobAt("Harbor Labs"));
    outreach.markSent(thread.id);
    outreach.recordOutreachEvent(thread.id, { type: "no_response" });
    expect(steps()).toEqual([["Harbor Labs", "find"]]);
    save("Harbor Labs", "Morgan Hale");
    expect(steps()).toEqual([["Harbor Labs", "message"]]);
  });

  it("reads the weekly goal, falling back on nonsense", () => {
    expect(referrals.weeklyGoalFromEnv("8")).toBe(8);
    expect(referrals.weeklyGoalFromEnv("lots")).toBe(referrals.DEFAULT_WEEKLY_OUTREACH_GOAL);
  });
});

describe("connection note", () => {
  const base = { name: "Rowan Vale", relevance: "team_member", title: "Backend Engineer", employer: "Harbor Labs", applied: false } as const;

  it("names the role and asks one question", () => {
    expect(connectionNote(base)).toBe(
      "Hi Rowan, I'm applying for the Backend Engineer role at Harbor Labs. Could I ask you a quick question about working there?"
    );
    expect(connectionNote({ ...base, relevance: "recruiter", applied: true })).toContain("I applied for");
  });

  it("stays within LinkedIn's limit for any title or employer", () => {
    const long = "Software Development Engineer, Early Career, ".repeat(5);
    expect(connectionNote({ ...base, title: long })).toBe(
      "Hi Rowan, I'm applying for a role at Harbor Labs. Could I ask you a quick question about working there?"
    );
    expect(connectionNote({ ...base, title: long, employer: long, name: long }).length).toBeLessThanOrEqual(CONNECTION_NOTE_LIMIT);
  });
});
