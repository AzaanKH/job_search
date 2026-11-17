import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { FetchedJob } from "./types";

describe("recommendations by home area", () => {
  let store: typeof import("./job-store");

  beforeAll(async () => {
    process.env.JOB_SEARCH_DB_PATH = path.join(os.tmpdir(), `job-search-area-test-${Date.now()}.sqlite`);
    process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(os.tmpdir(), "missing-profile.json");
    store = await import("./job-store");
    const company = store.getCompanyForSync(
      store.upsertCompany({
        company: "Area Co",
        careersUrl: "https://area.example.com/careers",
        atsType: "custom",
        sourceCompanyKey: "area-co",
        priority: 1,
      }).id
    )!;
    const job = (id: string, location: string, score: number): FetchedJob => ({
      externalJobId: id,
      title: `Backend Software Engineer I ${id}`,
      location,
      url: `https://area.example.com/jobs/${id}`,
      description: "Build backend APIs and distributed services in Go on AWS. New graduates welcome.",
      descriptionHash: `hash-${id}`,
      score,
      scoreReasons: ["Backend/service engineering"],
    });
    // The best fits are elsewhere; the local roles rank below them.
    store.storeCompanyJobs(
      company,
      [
        job("austin-1", "Austin, TX", 29),
        job("austin-2", "Austin, TX", 28),
        job("austin-3", "Austin, TX", 27),
        job("bellevue", "Bellevue, WA", 15),
        job("spokane", "Spokane, WA", 14),
      ],
      Date.now(),
      { feedComplete: false }
    );
  });

  it("filters by area before applying the limit", () => {
    const everywhere = store.getRecommendations({ status: "active", limit: 2 });
    expect(everywhere.map((role) => role.location)).toEqual(["Austin, TX", "Austin, TX"]);

    const washington = store.getRecommendations({ status: "active", limit: 2, area: "washington" });
    expect(washington.map((role) => role.location)).toEqual(["Bellevue, WA", "Spokane, WA"]);

    const seattle = store.getRecommendations({ status: "active", limit: 2, area: "seattle" });
    expect(seattle.map((role) => role.location)).toEqual(["Bellevue, WA"]);
  });

  it("hides postings older than the chosen age", () => {
    const later = Date.now() + 45 * 86_400_000;
    expect(store.getRecommendations({ status: "active", limit: 10, maxAgeDays: 60, now: later })).toHaveLength(5);
    expect(store.getRecommendations({ status: "active", limit: 10, maxAgeDays: 30, now: later })).toHaveLength(0);
    expect(store.getRecommendationAreaCounts({ maxAgeDays: 30, now: later })).toEqual({ all: 0, washington: 0, seattle: 0 });
  });

  it("reports matches that are new since the last digest, once", async () => {
    const { collectSyncDigest, digestMessage } = await import("./sync-digest");
    const start = Date.now() - 60_000;
    // The first run only sets the marker; the existing backlog is not news.
    expect(collectSyncDigest("washington", start).roles).toEqual([]);
    const digest = collectSyncDigest("washington", Date.now() + 1000);
    expect(digest.roles.map((role) => role.location)).toEqual(["Bellevue, WA", "Spokane, WA"]);
    expect(digestMessage(digest).title).toBe("2 new matches in Washington");
    expect(collectSyncDigest("washington", Date.now() + 2000).roles).toEqual([]);
  });

  it("counts every active recommendation per area", () => {
    expect(store.getRecommendationAreaCounts()).toEqual({ all: 5, washington: 2, seattle: 1 });
  });
});
