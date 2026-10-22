import { describe, expect, it } from "vitest";
import { extractPostingContacts, extractTeamPageContacts } from "./contacts";
import { buildFunnel, progressOf, rate } from "./funnel-analytics";
import type { ApplicationRecord } from "./applications";

describe("contact extraction", () => {
  it("finds recruiters explicitly named in a posting", () => {
    const text = [
      "About the role",
      "Recruiter: Dana Whitfield (dana.whitfield@acme.com)",
      "Questions about the process? Reach out to Sam Ortiz, our University Recruiter, at sam@acme.com.",
      "Send your portfolio to careers@acme.com.",
      "If you need an accommodation, email accommodations@acme.com.",
      "For privacy questions contact privacy-team@acme.com.",
      "Support & Rates: For assistance, reply HELP or contact us at coordinators@acme.com.",
    ].join("\n");
    const contacts = extractPostingContacts(text);
    expect(contacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Dana Whitfield", email: "dana.whitfield@acme.com", relevance: "recruiter", confidence: "confirmed" }),
        expect.objectContaining({ name: "Sam Ortiz", email: "sam@acme.com", relevance: "recruiter", confidence: "confirmed" }),
        expect.objectContaining({ email: "careers@acme.com", relevance: "recruiting_inbox", confidence: "confirmed" }),
      ])
    );
    // Compliance addresses are not outreach contacts.
    expect(contacts.map((contact) => contact.email)).not.toContain("accommodations@acme.com");
    expect(contacts.map((contact) => contact.email)).not.toContain("privacy-team@acme.com");
    expect(contacts).toHaveLength(3);
    // Every contact carries the sentence it came from.
    expect(contacts.find((contact) => contact.name === "Dana Whitfield")!.excerpt).toContain("Recruiter: Dana Whitfield");
  });

  it("never invents a name for an unnamed personal address", () => {
    const [contact] = extractPostingContacts("Send questions to jlee@acme.com before applying.");
    expect(contact).toMatchObject({ email: "jlee@acme.com", confidence: "uncertain" });
    expect(contact.name).toBeUndefined();
  });

  it("does not read label words as names", () => {
    expect(extractPostingContacts("Hiring Manager: The Platform Team")).toEqual([]);
  });

  it("lists recruiting staff from a team page as uncertain matches", () => {
    const page = ["Meet the team", "Priya Raman", "University Recruiting Lead", "Tom Becker - Senior Software Engineer", "Alex Kim, Technical Recruiter"].join("\n");
    const contacts = extractTeamPageContacts(page);
    expect(contacts.map((contact) => [contact.name, contact.relevance, contact.confidence])).toEqual([
      ["Priya Raman", "recruiter", "uncertain"],
      ["Alex Kim", "recruiter", "uncertain"],
    ]);
  });
});

describe("funnel analytics", () => {
  const DAY = 86_400_000;
  const now = Date.UTC(2026, 9, 1);
  const app = (overrides: Partial<ApplicationRecord>, events: Array<[string, number]>): ApplicationRecord => ({
    id: Math.floor(Math.random() * 1e9),
    canonicalJobId: 1,
    employer: "Acme",
    title: "Engineer",
    submittedAt: now - 60 * DAY,
    outreachThreads: 0,
    ...overrides,
    events: events.map(([eventType, dayOffset], index) => ({
      id: index,
      eventType: eventType as ApplicationRecord["events"][number]["eventType"],
      occurredAt: now - 60 * DAY + dayOffset * DAY,
      source: "user",
    })),
  });

  it("treats stages as cumulative and keeps open outcomes visible", () => {
    const progress = progressOf(app({}, [["submitted", 0], ["interview", 10]]), now);
    expect(progress).toMatchObject({ screening: true, interview: true, offer: false, outcome: "open", daysToInterview: 10 });
    expect(progressOf(app({}, [["submitted", 0]]), now).stale).toBe(true);
    expect(progressOf(app({}, [["submitted", 0], ["offer", 30], ["withdrawal", 35]]), now)).toMatchObject({ offer: true, outcome: "withdrawn" });
  });

  it("reports conversion and time to interview by group with sample sizes", () => {
    const applications = [
      app({ discoverySource: "greenhouse" }, [["submitted", 0], ["screening", 5], ["interview", 12], ["rejection", 20]]),
      app({ discoverySource: "greenhouse" }, [["submitted", 0], ["interview", 8]]),
      app({ discoverySource: "greenhouse" }, [["submitted", 0], ["rejection", 3]]),
      app({ discoverySource: "simplify" }, [["submitted", 0]]),
      app({}, [["submitted", 0]]),
    ];
    const { overall, groups } = buildFunnel(applications, "source", { now });
    expect(overall).toMatchObject({ submitted: 5, open: 3, rejected: 2 });
    const greenhouse = groups.find((group) => group.key === "greenhouse")!;
    expect(greenhouse).toMatchObject({ submitted: 3, open: 1, lowSample: true });
    expect(greenhouse.interview).toMatchObject({ count: 2, rate: 0.667 });
    expect(greenhouse.daysToInterview).toEqual({ median: 10, mean: 10, n: 2 });
    expect(groups.find((group) => group.label === "Not recorded")?.submitted).toBe(1);
  });

  it("gives small samples wide intervals", () => {
    const small = rate(1, 2);
    const large = rate(50, 100);
    expect(small.high - small.low).toBeGreaterThan(large.high - large.low);
    expect(rate(0, 0)).toEqual({ count: 0, rate: 0, low: 0, high: 0 });
  });
});
