import os from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rollbackAfterTest } from "@/test/rollback";
import { EMPTY_PREFERENCES, rankMatch, titleWords, type TriagePreferences } from "./match-rank";
import type { FetchedJob } from "./types";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-16T12:00:00Z");

describe("match ranking", () => {
  const base = {
    score: 15,
    scoreReasons: ["Backend/service engineering"],
    title: "Software Engineer",
    description: "",
    eligibilityStatus: "eligible",
    postedAt: new Date(NOW - 2 * DAY).toISOString(),
  };

  it("separates roles that share a fit score", () => {
    const fresh = rankMatch(base, EMPTY_PREFERENCES, NOW);
    const old = rankMatch({ ...base, postedAt: new Date(NOW - 40 * DAY).toISOString() }, EMPTY_PREFERENCES, NOW);
    const earlyCareer = rankMatch({ ...base, scoreReasons: [...base.scoreReasons, "Early-career level"] }, EMPTY_PREFERENCES, NOW);
    const unconfirmed = rankMatch({ ...base, eligibilityStatus: "unknown" }, EMPTY_PREFERENCES, NOW);
    expect(fresh.components).toMatchObject({ fit: 20, freshness: 19, eligibility: 8, careerLevel: 0 });
    // Past a month a role keeps sinking, down to a floor at 90 days.
    const aged = (days: number) =>
      rankMatch({ ...base, postedAt: new Date(NOW - days * DAY).toISOString() }, EMPTY_PREFERENCES, NOW).components.freshness;
    expect(aged(30)).toBe(0);
    expect(old.components.freshness).toBe(-3);
    expect([aged(60), aged(90), aged(400)]).toEqual([-8, -15, -15]);
    expect(earlyCareer.rank).toBe(fresh.rank + 12);
    expect(unconfirmed.rank).toBe(fresh.rank - 8);
  });

  it("uses first seen when the board reports no posting date", () => {
    const seenToday = rankMatch({ ...base, postedAt: null, firstSeenAt: NOW }, EMPTY_PREFERENCES, NOW);
    expect(seenToday.components.freshness).toBe(20);
  });

  it("rewards technologies the resume evidence names", () => {
    const preferences: TriagePreferences = { ...EMPTY_PREFERENCES, evidenceTechnologies: new Set(["Python", "Kafka"]) };
    const ranked = rankMatch({ ...base, description: "Services in Python and Rust with Kafka." }, preferences, NOW);
    expect(ranked.components.stack).toBe(4);
    expect(ranked.notes).toEqual(["Names Python, Kafka from your resume"]);
  });

  it("lowers roles like the ones dismissed before, and says why", () => {
    const preferences: TriagePreferences = {
      ...EMPTY_PREFERENCES,
      declinedEmployers: new Set(["declined co"]),
      coolEmployers: new Map([["cool co", 4]]),
      dismissedTitleWords: new Map([["security", 3]]),
    };
    const declined = rankMatch({ ...base, employerKey: "declined co" }, preferences, NOW);
    const cool = rankMatch({ ...base, employerKey: "cool co" }, preferences, NOW);
    const security = rankMatch({ ...base, title: "Security Software Engineer" }, preferences, NOW);
    expect(declined.components.learned).toBe(-25);
    expect(cool.components.learned).toBe(-8);
    expect(cool.notes).toEqual(["You dismissed 4 roles here and applied to none"]);
    expect(security.components.learned).toBe(-6);
    expect(security.notes[0]).toContain('"security"');
  });

  it("raises roles where someone could refer you, and sinks ones your email says you applied to", () => {
    const plain = rankMatch(base, EMPTY_PREFERENCES, NOW);
    const known = rankMatch({ ...base, people: ["Rowan Vale"] }, EMPTY_PREFERENCES, NOW);
    expect(known.rank).toBe(plain.rank + 6);
    expect(known.notes).toEqual(["You could ask Rowan Vale for a referral"]);
    expect(rankMatch({ ...base, appliedInMail: true }, EMPTY_PREFERENCES, NOW).rank).toBeLessThan(plain.rank - 50);
  });

  it("ignores the words every engineering title shares", () => {
    expect([...titleWords("Software Engineer Intern, Payments Platform - Summer 2027")]).toEqual(["payments", "platform"]);
  });
});

describe("triage on stored matches", () => {
  beforeEach(rollbackAfterTest);

  let store: typeof import("./job-store");
  let rank: typeof import("./match-rank");

  const job = (id: string, title: string, score = 20): FetchedJob => ({
    externalJobId: id,
    title,
    location: "Seattle, WA",
    url: `https://triage.example.com/jobs/${id}`,
    description: "Build backend APIs and distributed services in Go on AWS. New graduates welcome.",
    descriptionHash: `hash-${id}`,
    score,
    scoreReasons: ["Backend/service engineering"],
  });

  const addCompany = (name: string, jobs: FetchedJob[]) => {
    const company = store.getCompanyForSync(
      store.upsertCompany({
        company: name,
        careersUrl: `https://${name.toLowerCase().replace(/\W+/g, "-")}.example.com/careers`,
        atsType: "custom",
        sourceCompanyKey: name.toLowerCase().replace(/\W+/g, "-"),
        priority: 1,
      }).id
    )!;
    store.storeCompanyJobs(company, jobs, Date.now(), { feedComplete: false });
  };
  const active = () => store.getRecommendations({ status: "active", limit: 100 });
  const byTitle = (title: string) => active().find((role) => role.title === title)!;

  beforeAll(async () => {
    process.env.JOB_SEARCH_DB_PATH = path.join(os.tmpdir(), `job-search-triage-test-${Date.now()}.sqlite`);
    process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(os.tmpdir(), "missing-profile.json");
    store = await import("./job-store");
    rank = await import("./match-rank");
    addCompany("Harbor Labs", [
      job("h1", "Software Engineer I, Storage"),
      job("h2", "Software Engineer I, Compliance Tooling"),
      job("h3", "Software Engineer I, Compliance Reporting"),
      job("h4", "Software Engineer I, Compliance Audit"),
    ]);
    addCompany("Pier Systems", [job("p1", "Software Engineer I, Billing"), job("p2", "Software Engineer I, Search")]);
  });

  it("learns from a stated reason and forgets it when the dismissal is undone", () => {
    const billing = byTitle("Software Engineer I, Billing");
    store.setJobStatus(billing.monitoredJobId, "dismissed", { dismissReason: "company" });
    expect([...rank.loadTriagePreferences().declinedEmployers]).toEqual(["pier systems"]);
    const search = byTitle("Software Engineer I, Search");
    expect(search.rankNotes).toContain("You said you are not interested in this company");
    // The declined employer's remaining role drops below every other match.
    expect(active().at(-1)?.title).toBe("Software Engineer I, Search");

    store.setJobStatus(billing.monitoredJobId, "new");
    expect(rank.loadTriagePreferences().declinedEmployers.size).toBe(0);
    expect(byTitle("Software Engineer I, Search").rankNotes).toEqual([]);
  });

  it("picks up a word that keeps appearing in dismissed titles", () => {
    store.setJobStatus(byTitle("Software Engineer I, Compliance Tooling").monitoredJobId, "dismissed", { dismissReason: "focus" });
    store.setJobStatus(byTitle("Software Engineer I, Compliance Reporting").monitoredJobId, "dismissed", { dismissReason: "focus" });
    const preferences = rank.loadTriagePreferences();
    expect(preferences.dismissedTitleWords.get("compliance")).toBe(4);
    // "tooling" and "reporting" each appeared once: not enough to generalize.
    expect(preferences.dismissedTitleWords.has("tooling")).toBe(false);
    expect(byTitle("Software Engineer I, Compliance Audit").rankNotes?.[0]).toContain('"compliance"');
    expect(byTitle("Software Engineer I, Storage").rankNotes).toEqual([]);
  });

  it("dismisses an employer's matches in one step and restores exactly those", () => {
    expect(() => store.countBulkDismiss({})).toThrow("Choose what to dismiss");
    expect(store.countBulkDismiss({ employer: "Pier Systems" })).toBe(2);
    const ids = store.bulkDismiss({ employer: "Pier Systems" });
    expect(ids).toHaveLength(2);
    expect(active().some((role) => role.employer === "Pier Systems")).toBe(false);
    expect(rank.loadTriagePreferences().declinedEmployers.has("pier systems")).toBe(true);

    expect(store.restoreDismissed(ids)).toBe(2);
    expect(active().filter((role) => role.employer === "Pier Systems")).toHaveLength(2);
    // Restoring twice changes nothing.
    expect(store.restoreDismissed(ids)).toBe(0);
  });

  it("dismisses postings past an age and leaves newer ones", () => {
    const later = Date.now() + 40 * DAY;
    expect(store.countBulkDismiss({ olderThanDays: 30 })).toBe(0);
    expect(store.countBulkDismiss({ olderThanDays: 30 }, later)).toBe(active().length);
  });

  it("groups one employer's repeats of a title without dropping any, and counts them as one dismissal", () => {
    addCompany("Tern Robotics", [
      job("t1", "Firmware Engineer I"),
      job("t2", "Firmware Engineer I"),
      job("t3", "Firmware Engineer I"),
      job("t4", "Perception Engineer I"),
    ]);
    const tern = (groupRepeats: boolean) =>
      store.getRecommendations({ status: "active", limit: 100, groupRepeats }).filter((role) => role.employer === "Tern Robotics");
    expect(tern(false)).toHaveLength(4);
    const grouped = tern(true);
    expect(grouped).toHaveLength(2);
    const firmware = grouped.find((role) => role.title === "Firmware Engineer I")!;
    expect(firmware.openings).toHaveLength(2);
    expect(grouped.find((role) => role.title === "Perception Engineer I")?.openings).toBeUndefined();

    const ids = [firmware.monitoredJobId, ...firmware.openings!.map((opening) => opening.monitoredJobId)];
    expect(new Set(ids).size).toBe(3);
    expect(store.bulkDismiss({ monitoredJobIds: ids }).sort()).toEqual([...ids].sort());
    expect(tern(false).map((role) => role.title)).toEqual(["Perception Engineer I"]);
    const preferences = rank.loadTriagePreferences();
    expect(preferences.coolEmployers.has("tern robotics")).toBe(false);
    expect(preferences.declinedEmployers.has("tern robotics")).toBe(false);
    expect(preferences.dismissedTitleWords.has("firmware")).toBe(false);
  });

  it("summarizes the day", async () => {
    const { getTodaySummary } = await import("./today-summary");
    const now = Date.now();
    const before = getTodaySummary({ now, timezone: "America/Los_Angeles", dailyGoal: 3 });
    expect(before).toMatchObject({ appliedToday: 0, dailyGoal: 3, quietApplications: 0, followUpsDue: 0, mailToConfirm: 0, resumeFacts: 0 });
    expect(before.activeMatches).toBe(active().length);
    expect(before.newMatches).toBe(before.activeMatches);

    store.setJobStatus(byTitle("Software Engineer I, Storage").monitoredJobId, "applied");
    const after = getTodaySummary({ now: Date.now(), timezone: "America/Los_Angeles", dailyGoal: 3 });
    expect(after.appliedToday).toBe(1);
    expect(after.activeMatches).toBe(before.activeMatches - 1);
    // Two weeks on with no outcome, the application counts as quiet.
    expect(getTodaySummary({ now: Date.now() + 15 * DAY, timezone: "America/Los_Angeles" }).quietApplications).toBe(1);
  });
});
