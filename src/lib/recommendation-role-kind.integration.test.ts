import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { FetchedJob } from "./types";

describe("recommendations by role type", () => {
  let store: typeof import("./job-store");

  beforeAll(async () => {
    process.env.JOB_SEARCH_DB_PATH = path.join(os.tmpdir(), `job-search-role-kind-test-${Date.now()}.sqlite`);
    process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(os.tmpdir(), "missing-profile.json");
    store = await import("./job-store");
    const company = store.getCompanyForSync(
      store.upsertCompany({
        company: "Role Kind Co",
        careersUrl: "https://rolekind.example.com/careers",
        atsType: "custom",
        sourceCompanyKey: "role-kind-co",
        priority: 1,
      }).id
    )!;
    const job = (id: string, title: string, location: string, score: number): FetchedJob => ({
      externalJobId: id,
      title,
      location,
      url: `https://rolekind.example.com/jobs/${id}`,
      description: "Build backend APIs and distributed services in Go on AWS.",
      descriptionHash: `hash-${id}`,
      score,
      scoreReasons: ["Backend/service engineering"],
    });
    // Full-time roles outrank the internships, so an unfiltered top 2 has none.
    store.storeCompanyJobs(
      company,
      [
        job("ft-1", "Backend Software Engineer I", "Austin, TX", 29),
        job("ft-2", "Platform Software Engineer I", "Bellevue, WA", 28),
        job("intern-1", "Software Engineering Intern", "Seattle, WA", 15),
        job("coop-1", "Backend Software Engineer Co-op", "Austin, TX", 14),
      ],
      Date.now(),
      { feedComplete: false }
    );
  });

  it("filters by role type before applying the limit, counting co-ops as internships", () => {
    expect(store.getRecommendations({ status: "active", limit: 2 }).map((role) => role.externalJobId)).toEqual([
      "ft-1",
      "ft-2",
    ]);
    const internships = store.getRecommendations({ status: "active", limit: 2, roleKind: "internship" });
    expect(internships.map((role) => role.externalJobId).sort()).toEqual(["coop-1", "intern-1"]);
    const fullTime = store.getRecommendations({ status: "active", limit: 10, roleKind: "full_time" });
    expect(fullTime.map((role) => role.externalJobId).sort()).toEqual(["ft-1", "ft-2"]);
  });

  it("counts each filter within the other's current choice", () => {
    expect(store.getRecommendationRoleCounts()).toEqual({ all: 4, internship: 2, full_time: 2 });
    expect(store.getRecommendationRoleCounts({ area: "washington" })).toEqual({ all: 2, internship: 1, full_time: 1 });
    expect(store.getRecommendationAreaCounts({ roleKind: "internship" })).toEqual({ all: 2, washington: 1, seattle: 1 });
  });
});
