import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { LARGE_EMPLOYER_POSTINGS, parseEmployerSize } from "./employer-size";
import type { FetchedJob } from "./types";

describe("parseEmployerSize", () => {
  it("defaults to all and rejects unknown values", () => {
    expect(parseEmployerSize(null)).toBe("all");
    expect(parseEmployerSize("smaller")).toBe("smaller");
    expect(() => parseEmployerSize("tiny")).toThrow("Invalid company size");
  });
});

describe("smaller-company filter on stored matches", () => {
  let store: typeof import("./job-store");

  const job = (company: string, id: number): FetchedJob => ({
    externalJobId: `${company}-${id}`,
    title: `Software Engineer I, Team ${id}`,
    location: "Seattle, WA",
    url: `https://${company}.example.com/jobs/${id}`,
    description: "Build backend APIs and distributed services in Go on AWS. New graduates welcome.",
    descriptionHash: `hash-${company}-${id}`,
    score: 20,
    scoreReasons: ["Backend/service engineering"],
  });

  const addCompany = (name: string, jobs: FetchedJob[]) => {
    const key = name.toLowerCase().replace(/\W+/g, "-");
    const company = store.getCompanyForSync(
      store.upsertCompany({
        company: name,
        careersUrl: `https://${key}.example.com/careers`,
        atsType: "custom",
        sourceCompanyKey: key,
        priority: 1,
      }).id
    )!;
    store.storeCompanyJobs(company, jobs, Date.now(), { feedComplete: false });
  };

  beforeAll(async () => {
    process.env.JOB_SEARCH_DB_PATH = path.join(os.tmpdir(), `job-search-size-test-${Date.now()}.sqlite`);
    process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(os.tmpdir(), "missing-profile.json");
    store = await import("./job-store");
    addCompany(
      "Giant Works",
      Array.from({ length: LARGE_EMPLOYER_POSTINGS }, (_, index) => job("giant", index))
    );
    addCompany("Small Shop", [job("small", 1), job("small", 2)]);
  });

  it("hides employers with hundreds of postings and counts both views", () => {
    const smaller = store.getRecommendations({ status: "active", limit: 250, employerSize: "smaller" });
    expect(new Set(smaller.map((role) => role.employer ?? role.company))).toEqual(new Set(["Small Shop"]));
    expect(store.getRecommendations({ status: "active", limit: 250 }).length).toBe(250);
    expect(store.getRecommendationSizeCounts()).toEqual({ all: LARGE_EMPLOYER_POSTINGS + 2, smaller: 2 });
    expect(store.getRecommendationRoleCounts({ employerSize: "smaller" }).all).toBe(2);
  });
});
