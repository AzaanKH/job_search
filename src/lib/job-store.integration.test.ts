import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { FetchedJob, MonitoredCompany } from "./types";

describe("job store synchronization safety", () => {
  let store: typeof import("./job-store");
  let getDb: typeof import("./db").getDb;
  let company: MonitoredCompany;

  beforeAll(async () => {
    process.env.JOB_SEARCH_DB_PATH = path.join(os.tmpdir(), `job-search-test-${Date.now()}.sqlite`);
    process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(os.tmpdir(), "missing-profile.json");
    ({ getDb } = await import("./db"));
    store = await import("./job-store");
    const { id } = store.upsertCompany({
      company: "Test Company",
      careersUrl: "https://example.com/careers",
      atsType: "custom",
      sourceCompanyKey: "test-company",
      priority: 1,
    });
    company = store.getCompanyForSync(id)!;
  });

  const complete = { feedComplete: true } as const;
  const partial = { feedComplete: false } as const;

  it("requires two consecutive complete-feed misses before closing a job", () => {
    store.storeCompanyJobs(company, [{
      externalJobId: "job-1",
      title: "Software Engineer I",
      location: "Seattle, WA",
      url: "https://example.com/jobs/1",
      score: 16,
      scoreReasons: ["Early-career level"],
    }], 1_000, complete);

    expect(store.storeCompanyJobs(company, [], 2_000, complete).closed).toBe(0);
    expect(store.listJobs({ status: "new", limit: 10, offset: 0 }).jobs[0].missingCount).toBe(1);
    expect(store.storeCompanyJobs(company, [], 3_000, complete).closed).toBe(1);
    expect(store.listJobs({ status: "closed", limit: 10, offset: 0 }).jobs).toHaveLength(1);

    const verification = getDb()
      .prepare("SELECT method, result, evidence FROM job_verifications ORDER BY id DESC LIMIT 1")
      .get() as { method: string; result: string; evidence: string };
    expect(verification).toMatchObject({ method: "complete_feed", result: "closed" });
    expect(verification.evidence).toContain("2 consecutive complete");
  });

  it("never counts misses from a partial feed or search results", () => {
    const { id } = store.upsertCompany({
      company: "Partial Co",
      careersUrl: "https://partial.example.com/careers",
      atsType: "custom",
      sourceCompanyKey: "partial-co",
      priority: 1,
    });
    const partialCompany = store.getCompanyForSync(id)!;
    store.storeCompanyJobs(partialCompany, [job("p-1", "https://partial.example.com/jobs/1")], 1_000, partial);
    for (const at of [2_000, 3_000, 4_000]) {
      expect(store.storeCompanyJobs(partialCompany, [], at, partial).closed).toBe(0);
    }
    const row = getDb()
      .prepare("SELECT closed_at, missing_count FROM monitored_jobs WHERE external_job_id = 'p-1'")
      .get() as { closed_at: number | null; missing_count: number };
    expect(row).toEqual({ closed_at: null, missing_count: 0 });
  });
});

describe("canonical jobs across sources", () => {
  let store: typeof import("./job-store");
  let getDb: typeof import("./db").getDb;
  let ats: MonitoredCompany;
  let simplify: MonitoredCompany;

  beforeAll(async () => {
    ({ getDb } = await import("./db"));
    store = await import("./job-store");
    ats = store.getCompanyForSync(
      store.upsertCompany({
        company: "Acme",
        careersUrl: "https://boards.greenhouse.io/acme",
        atsType: "greenhouse",
        sourceCompanyKey: "acme",
        priority: 1,
      }).id
    )!;
    simplify = store.getCompanyForSync(
      store.upsertCompany({
        company: "Simplify: test feed",
        careersUrl: "https://github.com/SimplifyJobs",
        atsType: "custom",
        sourceCompanyKey: "simplify-feed-test",
        priority: 2,
        active: false,
      }).id
    )!;
  });

  it("produces one recommendation for the same posting from two sources", () => {
    store.storeCompanyJobs(
      ats,
      [{ ...job("1001", "https://boards.greenhouse.io/acme/jobs/1001"), description: "Build backend APIs and distributed services in Go." }],
      10_000,
      { feedComplete: true, discoverySource: "greenhouse" }
    );
    store.storeCompanyJobs(
      simplify,
      [{
        ...job("simplify-uuid-1", "https://boards.greenhouse.io/acme/jobs/1001?gh_src=simplify"),
        employer: "Acme Inc.",
        sourceMetadata: { id: "simplify-uuid-1", company_name: "Acme Inc." },
      }],
      11_000,
      { feedComplete: false, discoverySource: "simplify" }
    );

    const canonical = getDb()
      .prepare("SELECT COUNT(DISTINCT canonical_job_id) AS count FROM monitored_jobs WHERE external_job_id IN ('1001', 'simplify-uuid-1')")
      .get() as { count: number };
    expect(canonical.count).toBe(1);
    const recommendations = getDb()
      .prepare(
        `SELECT COUNT(*) AS count FROM job_recommendations
         WHERE canonical_job_id IN (SELECT canonical_job_id FROM monitored_jobs WHERE external_job_id IN ('1001', 'simplify-uuid-1'))
            OR monitored_job_id IN (SELECT id FROM monitored_jobs WHERE external_job_id IN ('1001', 'simplify-uuid-1'))`
      )
      .get() as { count: number };
    expect(recommendations.count).toBe(1);

    const aggregator = getDb()
      .prepare("SELECT employer, company, discovery_source, source_metadata_json FROM monitored_jobs WHERE external_job_id = 'simplify-uuid-1'")
      .get() as Record<string, string>;
    expect(aggregator.employer).toBe("Acme Inc.");
    expect(aggregator.company).toBe("Simplify: test feed");
    expect(aggregator.discovery_source).toBe("simplify");
    expect(JSON.parse(aggregator.source_metadata_json)).toMatchObject({ company_name: "Acme Inc." });
  });

  it("keeps distinct requisitions separate", () => {
    store.storeCompanyJobs(
      ats,
      [
        { ...job("2001", "https://boards.greenhouse.io/acme/jobs/2001"), requisitionId: "REQ-111" },
        { ...job("2002", "https://boards.greenhouse.io/acme/jobs/2002"), requisitionId: "REQ-222" },
      ],
      12_000,
      { feedComplete: false, discoverySource: "greenhouse" }
    );
    const rows = getDb()
      .prepare("SELECT DISTINCT canonical_job_id FROM monitored_jobs WHERE external_job_id IN ('2001', '2002')")
      .all();
    expect(rows).toHaveLength(2);
  });

  it("merges one requisition posted in several locations", () => {
    store.storeCompanyJobs(
      ats,
      [
        { ...job("3001", "https://boards.greenhouse.io/acme/jobs/3001"), requisitionId: "REQ-333", location: "London, UK" },
        { ...job("3002", "https://boards.greenhouse.io/acme/jobs/3002"), requisitionId: "REQ-333", location: "Seattle, WA" },
      ],
      13_000,
      { feedComplete: false, discoverySource: "greenhouse" }
    );
    const rows = getDb()
      .prepare("SELECT DISTINCT canonical_job_id AS id FROM monitored_jobs WHERE external_job_id IN ('3001', '3002')")
      .all() as Array<{ id: number }>;
    expect(rows).toHaveLength(1);
    const canonical = getDb()
      .prepare("SELECT eligibility_status FROM canonical_jobs WHERE id = ?")
      .get(rows[0].id) as { eligibility_status: string };
    // Seattle is compatible even though London is not.
    expect(canonical.eligibility_status).toBe("eligible");
  });

  it("keeps different roles apart even when they share a requisition id", () => {
    store.storeCompanyJobs(
      ats,
      [
        { ...job("4001", "https://boards.greenhouse.io/acme/jobs/4001"), requisitionId: "REQ-444", title: "Senior Software Engineer, Backend" },
        { ...job("4002", "https://boards.greenhouse.io/acme/jobs/4002"), requisitionId: "REQ-444" },
        { ...job("4003", "https://boards.greenhouse.io/acme/jobs/4003"), requisitionId: "REQ-444", title: "Software Engineer I - Backend (Remote)" },
      ],
      13_500,
      { feedComplete: false, discoverySource: "greenhouse" }
    );
    const rows = getDb()
      .prepare("SELECT external_job_id AS id, canonical_job_id AS cid FROM monitored_jobs WHERE external_job_id IN ('4001', '4002', '4003')")
      .all() as Array<{ id: string; cid: number }>;
    const byId = Object.fromEntries(rows.map((row) => [row.id, row.cid]));
    expect(byId["4001"]).not.toBe(byId["4002"]);
    // Same role in another location still merges through the requisition.
    expect(byId["4003"]).toBe(byId["4002"]);
  });

  it("splits an existing requisition merge and keeps state on the posting the user saw", async () => {
    const canonical = await import("./canonical-jobs");
    store.storeCompanyJobs(
      ats,
      [
        { ...job("5001", "https://boards.greenhouse.io/acme/jobs/5001"), requisitionId: "REQ-555" },
        { ...job("5002", "https://boards.greenhouse.io/acme/jobs/5002"), requisitionId: "REQ-556", title: "Staff Software Engineer, Backend" },
      ],
      13_600,
      { feedComplete: false, discoverySource: "greenhouse" }
    );
    const ids = () =>
      Object.fromEntries(
        (getDb()
          .prepare("SELECT external_job_id AS id, canonical_job_id AS cid, status FROM monitored_jobs WHERE external_job_id IN ('5001', '5002')")
          .all() as Array<{ id: string; cid: number; status: string }>).map((row) => [row.id, row])
      );
    const before = ids();
    // Reproduce the old behaviour: the two postings ended up on one canonical.
    canonical.mergeCanonicalJobs(getDb(), before["5001"].cid, before["5002"].cid, 13_700);
    getDb().prepare("UPDATE canonical_jobs SET primary_source_job_id = (SELECT id FROM monitored_jobs WHERE external_job_id = '5001') WHERE id = ?").run(before["5001"].cid);
    canonical.setCanonicalUserState(getDb(), before["5001"].cid, "dismissed", 13_800);
    expect(ids()["5002"]).toMatchObject({ cid: before["5001"].cid, status: "dismissed" });

    const result = canonical.splitMisgroupedCanonicals(getDb(), 13_900);
    expect(result.detached).toBeGreaterThanOrEqual(1);
    const after = ids();
    expect(after["5001"]).toMatchObject({ cid: before["5001"].cid, status: "dismissed" });
    expect(after["5002"].cid).not.toBe(before["5001"].cid);
    expect(after["5002"].status).toBe("new");
    const split = getDb().prepare("SELECT user_state, title FROM canonical_jobs WHERE id = ?").get(after["5002"].cid) as { user_state: string; title: string };
    expect(split).toEqual({ user_state: "new", title: "Staff Software Engineer, Backend" });
    // Running it again changes nothing.
    expect(canonical.splitMisgroupedCanonicals(getDb(), 14_000).detached).toBe(0);
  });

  it("keeps applied state when a duplicate source arrives later", () => {
    store.storeCompanyJobs(
      simplify,
      [{ ...job("simplify-uuid-2", "https://jobs.lever.co/acme/0a838e66-1ab0-4fc4-b4d3-4671c0352278"), employer: "Acme" }],
      14_000,
      { feedComplete: false, discoverySource: "simplify" }
    );
    const source = getDb()
      .prepare("SELECT id, canonical_job_id FROM monitored_jobs WHERE external_job_id = 'simplify-uuid-2'")
      .get() as { id: number; canonical_job_id: number };
    store.setJobStatus(source.id, "applied", { resumeVariantId: "backend-v3" });

    const lever = store.getCompanyForSync(
      store.upsertCompany({
        company: "Acme",
        careersUrl: "https://jobs.lever.co/acme",
        atsType: "lever",
        sourceCompanyKey: "acme-lever",
        priority: 1,
      }).id
    )!;
    store.storeCompanyJobs(
      lever,
      [{ ...job("0a838e66-1ab0-4fc4-b4d3-4671c0352278", "https://jobs.lever.co/acme/0a838e66-1ab0-4fc4-b4d3-4671c0352278"), description: "Backend APIs in Go." }],
      15_000,
      { feedComplete: true, discoverySource: "lever" }
    );

    const leverRow = getDb()
      .prepare("SELECT canonical_job_id, status FROM monitored_jobs WHERE external_job_id = '0a838e66-1ab0-4fc4-b4d3-4671c0352278'")
      .get() as { canonical_job_id: number; status: string };
    expect(leverRow.canonical_job_id).toBe(source.canonical_job_id);
    const canonical = getDb()
      .prepare("SELECT user_state FROM canonical_jobs WHERE id = ?")
      .get(source.canonical_job_id) as { user_state: string };
    expect(canonical.user_state).toBe("applied");
    const recommendation = getDb()
      .prepare("SELECT status FROM job_recommendations WHERE canonical_job_id = ?")
      .get(source.canonical_job_id) as { status: string };
    expect(recommendation.status).toBe("applied");
    const application = getDb()
      .prepare("SELECT discovery_source, resume_variant_id FROM applications WHERE canonical_job_id = ?")
      .get(source.canonical_job_id) as { discovery_source: string; resume_variant_id: string };
    expect(application).toEqual({ discovery_source: "simplify", resume_variant_id: "backend-v3" });
  });

  it("flags same-title roles without a strong key for review instead of merging", () => {
    store.storeCompanyJobs(
      ats,
      [{ ...job("4001", "https://boards.greenhouse.io/acme/jobs/4001"), title: "Platform Engineer, New Grad", description: "Kubernetes and Go." }],
      16_000,
      { feedComplete: false, discoverySource: "greenhouse" }
    );
    store.storeCompanyJobs(
      simplify,
      [{ ...job("simplify-uuid-3", "https://acme.com/careers/platform-new-grad"), title: "Platform Engineer - New Grad", employer: "Acme" }],
      17_000,
      { feedComplete: false, discoverySource: "simplify" }
    );
    const ids = getDb()
      .prepare("SELECT canonical_job_id AS id FROM monitored_jobs WHERE external_job_id IN ('4001', 'simplify-uuid-3')")
      .all() as Array<{ id: number }>;
    expect(new Set(ids.map((row) => row.id)).size).toBe(2);
    const flagged = getDb()
      .prepare("SELECT status FROM job_duplicate_candidates WHERE left_canonical_job_id = ? AND right_canonical_job_id = ?")
      .get(Math.min(ids[0].id, ids[1].id), Math.max(ids[0].id, ids[1].id)) as { status: string } | undefined;
    expect(flagged?.status).toBe("pending");
  });

  it("keeps postings that share an apply URL on stable canonicals across syncs", () => {
    const shared = "https://careers.acme.com/us/en/job/JR100014-EG";
    const postings = [
      { ...job("6001", shared), title: "Data Engineer, New Grad" },
      { ...job("6002", shared), title: "Frontend Engineer, New Grad" },
    ];
    const canonicalOf = () =>
      Object.fromEntries(
        (getDb()
          .prepare("SELECT external_job_id AS id, canonical_job_id AS cid FROM monitored_jobs WHERE external_job_id IN ('6001', '6002')")
          .all() as Array<{ id: string; cid: number }>).map((row) => [row.id, row.cid])
      );
    const pendingFlags = () =>
      (getDb().prepare("SELECT COUNT(*) AS n FROM job_duplicate_candidates WHERE status = 'pending'").get() as { n: number }).n;

    store.storeCompanyJobs(ats, postings, 18_000, { feedComplete: false, discoverySource: "greenhouse" });
    const first = canonicalOf();
    const flagsAfterFirst = pendingFlags();
    expect(first["6001"]).not.toBe(first["6002"]);

    for (const at of [19_000, 20_000, 21_000]) {
      store.storeCompanyJobs(ats, postings, at, { feedComplete: false, discoverySource: "greenhouse" });
    }
    expect(canonicalOf()).toEqual(first);
    expect(pendingFlags()).toBe(flagsAfterFirst);
    const openWithoutSources = getDb()
      .prepare(
        `SELECT COUNT(*) AS n FROM canonical_jobs c
         WHERE c.merged_into_id IS NULL AND c.availability = 'open'
           AND NOT EXISTS (SELECT 1 FROM monitored_jobs j WHERE j.canonical_job_id = c.id)`
      )
      .get() as { n: number };
    expect(openWithoutSources.n).toBe(0);
  });

  it("merges one employer posting an aggregator lists under two portfolio companies", () => {
    const getro = store.getCompanyForSync(
      store.upsertCompany({
        company: "Getro: test collection",
        careersUrl: "https://api.getro.com/api/v2/collections/1",
        atsType: "custom",
        sourceCompanyKey: "getro-test",
        priority: 3,
        active: false,
      }).id
    )!;
    const url = "https://careers.example.com/jobs/JR357962/backend-engineer";
    const listings = [
      { ...job("getro-7001", url), title: "Backend Engineer, Platform", employer: "Portfolio One" },
      { ...job("getro-7002", url), title: "Backend Engineer, Platform", employer: "Portfolio Two" },
    ];
    for (const at of [22_000, 23_000]) {
      store.storeCompanyJobs(getro, listings, at, { feedComplete: false, discoverySource: "getro" });
    }

    const canonicals = getDb()
      .prepare("SELECT DISTINCT canonical_job_id AS id FROM monitored_jobs WHERE external_job_id IN ('getro-7001', 'getro-7002')")
      .all() as Array<{ id: number }>;
    expect(canonicals).toHaveLength(1);
    const pending = getDb()
      .prepare("SELECT COUNT(*) AS n FROM job_duplicate_candidates WHERE status = 'pending' AND (left_canonical_job_id = ? OR right_canonical_job_id = ?)")
      .get(canonicals[0].id, canonicals[0].id) as { n: number };
    expect(pending.n).toBe(0);
  });
});

describe("eligibility gating", () => {
  let store: typeof import("./job-store");
  let company: MonitoredCompany;

  beforeAll(async () => {
    store = await import("./job-store");
    company = store.getCompanyForSync(
      store.upsertCompany({
        company: "Eligibility Co",
        careersUrl: "https://elig.example.com/careers",
        atsType: "custom",
        sourceCompanyKey: "eligibility-co",
        priority: 1,
      }).id
    )!;
    store.updateCandidateProfile({
      education: {
        enrollmentStatus: "enrolled",
        degreeLevel: "bachelors",
        graduationDate: "2027-12",
        returningToSchool: true,
      },
      internship: { availableTerms: ["Summer 2027"] },
      location: {
        allowedCountries: ["US"],
        preferredRegions: ["WA"],
        preferredCities: [],
        willingToRelocate: true,
        workModes: ["remote", "onsite", "hybrid"],
      },
      workAuthorization: {
        usCitizen: true,
        authorizedCountries: ["US"],
        requiresSponsorship: false,
        hasSecurityClearance: false,
      },
      experience: { professionalYears: 1 },
    });
  });

  it("lets eligible internships appear, excludes incompatible ones, and labels unknowns", () => {
    const description = "Build backend services and APIs in Go on AWS. Must be currently enrolled in a degree program.";
    store.storeCompanyJobs(
      company,
      [
        { ...job("intern-ok", "https://elig.example.com/jobs/1"), title: "Software Engineer Intern, Summer 2027", description },
        { ...job("intern-london", "https://elig.example.com/jobs/2"), title: "Software Engineer Intern, Summer 2027", location: "London, UK", description },
        { ...job("intern-fall", "https://elig.example.com/jobs/3"), title: "Software Engineer Intern, Fall 2026", description },
        { ...job("remote-unknown", "https://elig.example.com/jobs/4"), title: "Backend Software Engineer I", location: "Remote", description: "Build backend APIs in Go." },
      ],
      20_000,
      { feedComplete: false }
    );
    const active = store.getRecommendations({ status: "active", limit: 100 });
    const ids = active.map((recommendation) => recommendation.externalJobId);
    expect(ids).toContain("intern-ok");
    expect(ids).not.toContain("intern-london");
    expect(ids).not.toContain("intern-fall");
    const unknown = active.find((recommendation) => recommendation.externalJobId === "remote-unknown");
    expect(unknown?.eligibilityStatus).toBe("unknown");
    expect(unknown?.eligibilityFindings?.[0].reason).toMatch(/could not be resolved/i);
  });
});

describe("Simplify feed ingestion", () => {
  let store: typeof import("./job-store");
  let adapters: typeof import("./feed-adapters");
  let getDb: typeof import("./db").getDb;
  let feedCompany: MonitoredCompany;

  beforeAll(async () => {
    ({ getDb } = await import("./db"));
    store = await import("./job-store");
    adapters = await import("./feed-adapters");
    feedCompany = store.getCompanyForSync(
      store.upsertCompany({
        company: "Simplify: Summer 2027",
        careersUrl: "https://github.com/SimplifyJobs/Summer2027-Internships",
        atsType: "custom",
        sourceCompanyKey: "simplify-feed-summer-2027",
        priority: 2,
        active: false,
      }).id
    )!;
  });

  const listings = [
    {
      id: "aaaa-1",
      company_name: "Globex",
      title: "Software Engineering Intern",
      url: "https://jobs.ashbyhq.com/globex/c2f8fe4f-07c1-4d43-ae5c-05f057842e57/application",
      locations: ["Seattle, WA", "Remote in USA"],
      terms: ["Summer 2027"],
      active: true,
      is_visible: true,
      date_posted: 1_790_000_000,
      date_updated: 1_790_000_100,
      source: "Simplify",
      sponsorship: "Other",
      degrees: ["Bachelor's"],
    },
    { id: "bbbb-2", company_name: "", title: "Broken", url: "nope", locations: [], active: true },
  ];

  it("imports idempotently and reports malformed records", () => {
    const first = adapters.parseSimplifyListings(listings, { seasons: ["Summer 2027"] });
    expect(first.issues).toEqual([{ index: 1, id: "bbbb-2", reason: "Missing company_name" }]);
    store.storeCompanyJobs(feedCompany, first.jobs, 30_000, { feedComplete: false, discoverySource: "simplify" });
    const second = adapters.parseSimplifyListings(listings, { seasons: ["Summer 2027"] });
    const result = store.storeCompanyJobs(feedCompany, second.jobs, 31_000, { feedComplete: false, discoverySource: "simplify" });
    expect(result).toMatchObject({ inserted: 0, updated: 1 });

    const rows = getDb()
      .prepare("SELECT employer, locations_json, seasons_json, discovery_source, source_posted_at FROM monitored_jobs WHERE external_job_id = 'aaaa-1'")
      .all() as Array<Record<string, string>>;
    expect(rows).toHaveLength(1);
    expect(rows[0].employer).toBe("Globex");
    expect(JSON.parse(rows[0].locations_json)).toEqual(["Seattle, WA", "Remote in USA"]);
    expect(JSON.parse(rows[0].seasons_json)).toEqual(["Summer 2027"]);
    expect(rows[0].discovery_source).toBe("simplify");
    expect(rows[0].source_posted_at).toBe(new Date(1_790_000_000 * 1000).toISOString());

    const queued = getDb()
      .prepare(
        `SELECT COUNT(*) AS count FROM description_enrichment_queue q
         INNER JOIN monitored_jobs j ON j.id = q.monitored_job_id WHERE j.external_job_id = 'aaaa-1'`
      )
      .get() as { count: number };
    expect(queued.count).toBe(1);
  });

  it("closes a known listing the source marks inactive", () => {
    const inactive = adapters.parseSimplifyListings([{ ...listings[0], active: false }], { seasons: ["Summer 2027"] });
    expect(store.storeCompanyJobs(feedCompany, inactive.jobs, 32_000, { feedComplete: false, discoverySource: "simplify" }).closed).toBe(1);
    const row = getDb()
      .prepare("SELECT verification_state, verification_evidence FROM monitored_jobs WHERE external_job_id = 'aaaa-1'")
      .get() as { verification_state: string; verification_evidence: string };
    expect(row.verification_state).toBe("closed");
    expect(row.verification_evidence).toContain("inactive");
  });
});

describe("roles without a description", () => {
  let store: typeof import("./job-store");
  let getDb: typeof import("./db").getDb;
  let company: MonitoredCompany;

  beforeAll(async () => {
    ({ getDb } = await import("./db"));
    store = await import("./job-store");
    company = store.getCompanyForSync(
      store.upsertCompany({
        company: "Sparse Co",
        careersUrl: "https://sparse.example.com/careers",
        atsType: "custom",
        sourceCompanyKey: "sparse-co",
        priority: 1,
      }).id
    )!;
  });

  const recommendation = (externalJobId: string) =>
    getDb()
      .prepare("SELECT status, description FROM job_recommendations WHERE external_job_id = ?")
      .get(externalJobId) as { status: string; description: string } | undefined;

  it("recommends a qualifying role before its description arrives", () => {
    const sparse = { ...job("sparse-1", "https://sparse.example.com/jobs/1"), description: undefined, descriptionHash: undefined };
    store.storeCompanyJobs(company, [sparse], 20_000, { feedComplete: false });
    expect(recommendation("sparse-1")).toMatchObject({ status: "active", description: "" });

    const queued = getDb()
      .prepare("SELECT status FROM description_enrichment_queue WHERE monitored_job_id = (SELECT id FROM monitored_jobs WHERE external_job_id = 'sparse-1')")
      .get() as { status: string } | undefined;
    expect(queued?.status).toBe("pending");
  });

  it("keeps an existing description when a later sync has none", () => {
    const full = job("sparse-2", "https://sparse.example.com/jobs/2");
    store.storeCompanyJobs(company, [full], 21_000, { feedComplete: false });
    store.storeCompanyJobs(company, [{ ...full, description: undefined, descriptionHash: undefined }], 22_000, { feedComplete: false });
    expect(recommendation("sparse-2")?.description).toBe(full.description);
  });

  it("keeps judging eligibility on the stored posting when a later sync has no text", () => {
    // The requirement sits past the 800-character snippet.
    const description = `${"Build backend APIs and distributed services in Go on AWS. ".repeat(20)}Minimum qualifications: 8+ years of professional software engineering experience.`;
    const full = { ...job("sparse-3", "https://sparse.example.com/jobs/3"), description };
    const status = () =>
      getDb()
        .prepare("SELECT eligibility_status AS status FROM monitored_jobs WHERE external_job_id = 'sparse-3'")
        .get() as { status: string };
    store.storeCompanyJobs(company, [full], 23_000, { feedComplete: false });
    const first = status().status;
    store.storeCompanyJobs(company, [{ ...full, description: undefined }], 24_000, { feedComplete: false });
    expect(first).toBe("ineligible");
    expect(status().status).toBe("ineligible");
  });
});

function job(externalJobId: string, url: string): FetchedJob {
  return {
    externalJobId,
    title: "Software Engineer I, Backend",
    location: "Seattle, WA",
    url,
    description: "Build backend APIs and distributed services in Go on AWS.",
    descriptionHash: `hash-${externalJobId}`,
    score: 18,
    scoreReasons: ["Backend/service engineering"],
  };
}

describe("sync history retention", () => {
  it("prunes old runs but keeps what the health page counts", async () => {
    const store = await import("./job-store");
    const { getDb } = await import("./db");
    const day = 86_400_000;
    const now = 100 * day;
    const insert = getDb().prepare(
      "INSERT INTO sync_runs (created_at, started_at, company_id, company, source_type, status) VALUES (?, ?, ?, 'x', 'greenhouse', ?)"
    );
    const runs: Array<[number, number | null, string]> = [
      [10 * day, 1, "success"],
      [20 * day, 1, "success"],
      [30 * day, 1, "failed"],
      [95 * day, 1, "success"],
      [10 * day, 2, "success"],
      [20 * day, 2, "failed"],
      [21 * day, 2, "failed"],
      [10 * day, 3, "failed"],
      [10 * day, null, "success"],
    ];
    const ids = [1, 2, 3].map(
      (n) => store.upsertCompany({ company: `Retention ${n}`, careersUrl: `https://boards.greenhouse.io/retention${n}`, atsType: "greenhouse", sourceCompanyKey: `retention${n}`, priority: 1 }).id
    );
    for (const [at, companyId, status] of runs) insert.run(at, at, companyId && ids[companyId - 1], status);

    expect(store.pruneSyncHistory(now, 30)).toBe(4);
    const left = getDb()
      .prepare("SELECT company_id AS id, started_at / ? AS d, status FROM sync_runs WHERE company_id IN (?, ?, ?) OR company_id IS NULL ORDER BY company_id, d")
      .all(day, ...ids)
      .map((row) => {
        const { id, ...rest } = row as { id: number; d: number; status: string };
        return { c: ids.indexOf(id) + 1, ...rest };
      });
    expect(left).toEqual([
      { c: 1, d: 95, status: "success" },
      // Failures since the last success still count as consecutive.
      { c: 2, d: 10, status: "success" },
      { c: 2, d: 20, status: "failed" },
      { c: 2, d: 21, status: "failed" },
      { c: 3, d: 10, status: "failed" },
    ]);
  });
});

describe("failing board backoff", () => {
  it("doubles the wait after each failure and resets on success", async () => {
    const store = await import("./job-store");
    const { getDb } = await import("./db");
    const hour = 3_600_000;
    const start = 1_000 * hour;
    const id = store.upsertCompany({
      company: "Backoff Co",
      careersUrl: "https://boards.greenhouse.io/backoffco",
      atsType: "greenhouse",
      sourceCompanyKey: "backoffco",
      priority: 1,
    }).id;
    const insert = getDb().prepare(
      "INSERT INTO sync_runs (created_at, started_at, company_id, company, source_type, status) VALUES (?, ?, ?, 'Backoff Co', 'greenhouse', ?)"
    );
    const due = (now: number) => store.listDueSupportedCompanies(now, 250).some((company) => company._id === id);

    expect(due(start)).toBe(true);
    insert.run(start, start, id, "failed");
    // One failure waits the board's normal 2-hour interval.
    expect(due(start + hour)).toBe(false);
    expect(due(start + 2 * hour)).toBe(true);

    insert.run(start + 2 * hour, start + 2 * hour, id, "anomaly");
    insert.run(start + 6 * hour, start + 6 * hour, id, "failed");
    // Three failures: 8 hours from the last attempt.
    expect(due(start + 13 * hour)).toBe(false);
    expect(due(start + 14 * hour)).toBe(true);

    for (let n = 0; n < 12; n += 1) insert.run(start + (7 + n) * hour, start + (7 + n) * hour, id, "failed");
    const last = start + 18 * hour;
    expect(due(last + store.MAX_FAILURE_BACKOFF_MS - 1)).toBe(false);
    expect(due(last + store.MAX_FAILURE_BACKOFF_MS)).toBe(true);

    insert.run(last + hour, last + hour, id, "success");
    expect(store.listFailureStreaks().has(id)).toBe(false);
  });
});
