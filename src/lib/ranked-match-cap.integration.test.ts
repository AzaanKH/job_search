import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rollbackAfterTest } from "@/test/rollback";
import { getDb } from "./db";
import type { FetchedJob } from "./types";

// The Matches page shows at most 250 roles. The sync digest and target
// summaries select and group matches themselves, so a full page of
// higher-ranked roles at one employer must not hide roles ranked below it.

const HOUR = 3_600_000;
const T0 = Date.now() - 24 * HOUR;

describe("matches beyond one page", () => {
  let store: typeof import("./job-store");
  let digest: typeof import("./sync-digest");
  let targets: typeof import("./targets");

  const job = (slug: string, id: string, location: string, score: number): FetchedJob => ({
    externalJobId: `${slug}-${id}`,
    title: `Software Engineer I ${slug} ${id}`,
    location,
    url: `https://${slug}.example.com/jobs/${id}`,
    description: "Build backend APIs and distributed services in Go on AWS. New graduates welcome.",
    descriptionHash: `hash-${slug}-${id}`,
    score,
    scoreReasons: ["Backend/service engineering"],
  });

  const addCompany = (name: string) => {
    const slug = name.toLowerCase().replace(/\W+/g, "-");
    return store.getCompanyForSync(
      store.upsertCompany({
        company: name,
        careersUrl: `https://${slug}.example.com/careers`,
        atsType: "custom",
        sourceCompanyKey: slug,
        priority: 1,
      }).id
    )!;
  };

  const many = (slug: string, count: number, score: number, location = "Seattle, WA") =>
    Array.from({ length: count }, (_, index) => job(slug, String(index), location, score));

  beforeAll(async () => {
    store = await import("./job-store");
    digest = await import("./sync-digest");
    targets = await import("./targets");
    store.storeCompanyJobs(addCompany("Alder Works"), many("alder", 250, 29), T0, { feedComplete: false });
    store.storeCompanyJobs(addCompany("Birch Labs"), [job("birch", "1", "Seattle, WA", 15)], T0 + 2, { feedComplete: false });
    targets.addTarget("Alder Works");
    targets.addTarget("Birch Labs");
  });

  beforeEach(rollbackAfterTest);

  it("reports a new role ranked below 250 older ones, and only once", () => {
    expect(digest.collectSyncDigest("washington", T0 + 1).since).toBeNull();
    expect(store.getRecommendations({ status: "active", limit: 250 }).some((role) => role.employer === "Birch Labs")).toBe(false);

    const report = digest.collectSyncDigest("washington", T0 + 3);
    expect(report.roles).toEqual([{ title: "Software Engineer I birch 1", employer: "Birch Labs", location: "Seattle, WA" }]);
    // The marker moved: the same role is not announced twice.
    expect(digest.collectSyncDigest("washington", T0 + 4).roles).toEqual([]);
  });

  it("reports every new role when more than 250 arrive, in triage order and within the area", () => {
    digest.collectSyncDigest("washington", T0 + 4);
    const cedar = addCompany("Cedar Grid");
    store.storeCompanyJobs(
      cedar,
      [...many("cedar", 259, 15), job("cedar", "top", "Tacoma, WA", 29), job("cedar", "far", "Austin, TX", 29)],
      T0 + 5,
      { feedComplete: false }
    );
    const report = digest.collectSyncDigest("washington", T0 + 6);
    expect(report.roles).toHaveLength(260);
    expect(report.roles[0].title).toBe("Software Engineer I cedar top");
    expect(report.roles.some((role) => role.location === "Austin, TX")).toBe(false);
    expect(digest.digestMessage(report).title).toBe("260 new matches in Washington");
  });

  it("gives each target its own count and top matches when another target fills a page", () => {
    const byEmployer = new Map(targets.listTargets().map((summary) => [summary.employer, summary]));
    expect(byEmployer.get("Alder Works")).toMatchObject({ activeMatches: 250 });
    expect(byEmployer.get("Alder Works")?.topMatches).toHaveLength(3);
    expect(byEmployer.get("Birch Labs")).toMatchObject({
      activeMatches: 1,
      topMatches: [{ title: "Software Engineer I birch 1", location: "Seattle, WA" }],
    });
  });

  it("counts a target's matches by the same rules as its top matches", () => {
    // Matches hide a role found ineligible; so do the target's count and list.
    const birch = store.listActiveRecommendations().find((role) => role.employer === "Birch Labs")!;
    getDb().prepare("UPDATE canonical_jobs SET eligibility_status = 'ineligible' WHERE id = ?").run(birch.canonicalJobId);
    const summary = targets.listTargets().find((target) => target.employer === "Birch Labs")!;
    expect(summary.activeMatches).toBe(0);
    expect(summary.topMatches).toEqual([]);
    // The page limit still applies to the Matches API.
    expect(store.getRecommendations({ status: "active", limit: 1000 })).toHaveLength(250);
  });
});
