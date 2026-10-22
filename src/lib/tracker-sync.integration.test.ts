import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { MonitoredCompany } from "./types";

describe("durable job_tracker synchronization", () => {
  let store: typeof import("./job-store");
  let trackerSync: typeof import("./tracker-sync");
  let getDb: typeof import("./db").getDb;
  let company: MonitoredCompany;

  beforeAll(async () => {
    process.env.JOB_SEARCH_DB_PATH = path.join(
      os.tmpdir(),
      `job-search-tracker-test-${Date.now()}.sqlite`
    );
    process.env.JOB_TRACKER_API_URL = "https://tracker.example";
    process.env.JOB_TRACKER_API_KEY = "test-api-key";
    process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(os.tmpdir(), "missing-profile.json");

    ({ getDb } = await import("./db"));
    store = await import("./job-store");
    trackerSync = await import("./tracker-sync");
    const { id } = store.upsertCompany({
      company: "Tracker Test",
      careersUrl: "https://example.com/careers",
      atsType: "greenhouse",
      sourceCompanyKey: "tracker-test",
      priority: 1,
    });
    company = store.getCompanyForSync(id)!;
    store.storeCompanyJobs(
      company,
      [
        {
          externalJobId: "job-1",
          title: "Software Engineer",
          location: "Remote",
          url: "https://example.com/jobs/1",
          description: "Build reliable backend systems.",
          descriptionHash: "description-hash",
          score: 18,
          scoreReasons: ["Backend"],
        },
      ],
      1_000,
      { feedComplete: true }
    );
  });

  it("sends a job once and performs no remote write when its hash is unchanged", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      requests.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer test-api-key"
      );

      if (url.includes("/feedback")) {
        return Response.json({ changes: [], cursor: "cursor-0", hasMore: false });
      }
      return Response.json({
        inserted: 1,
        updated: 0,
        closed: 0,
        unchanged: 0,
        notFound: 0,
        duplicate: false,
      });
    };

    const first = await trackerSync.syncJobTracker({ fetchImpl });
    expect(first).toMatchObject({
      configured: true,
      queued: 1,
      batchesSent: 1,
      upsertsSent: 1,
      pending: 0,
    });
    const post = requests.find((request) => request.method === "POST");
    expect(post?.body).toMatchObject({
      batch: 0,
      upserts: [
        {
          atsType: "greenhouse",
          sourceCompanyKey: "tracker-test",
          externalJobId: "job-1",
          initialUserState: "new",
        },
      ],
      closures: [],
    });

    requests.length = 0;
    const second = await trackerSync.syncJobTracker({ fetchImpl });
    expect(second).toMatchObject({
      configured: true,
      queued: 0,
      batchesSent: 0,
      upsertsSent: 0,
      pending: 0,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toContain("after=cursor-0");
  });

  it("applies paginated tracker feedback without echoing it as a source update", async () => {
    let postCount = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      if ((init?.method ?? "GET") === "POST") {
        postCount += 1;
        return Response.json({});
      }
      expect(String(input)).toContain("after=cursor-0");
      return Response.json({
        changes: [
          {
            changeId: "change-1",
            atsType: "greenhouse",
            sourceCompanyKey: "tracker-test",
            externalJobId: "job-1",
            userState: "seen",
            changedAt: 2_000,
          },
        ],
        cursor: "cursor-1",
        hasMore: false,
      });
    };

    const result = await trackerSync.syncJobTracker({ fetchImpl });
    expect(result).toMatchObject({
      feedbackApplied: 1,
      queued: 0,
      batchesSent: 0,
    });
    expect(postCount).toBe(0);

    const job = getDb()
      .prepare("SELECT status FROM monitored_jobs WHERE external_job_id = ?")
      .get("job-1") as { status: string };
    const remoteState = getDb()
      .prepare("SELECT user_state FROM tracker_synced_jobs WHERE external_job_id = ?")
      .get("job-1") as { user_state: string };
    expect(job.status).toBe("seen");
    expect(remoteState.user_state).toBe("seen");
  });

  it("does not report a relevance change as a source closure", async () => {
    getDb()
      .prepare("UPDATE job_recommendations SET status = 'stale' WHERE external_job_id = 'job-1'")
      .run();
    const bodies: unknown[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      if ((init?.method ?? "GET") === "POST") {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({});
      }
      return Response.json({ changes: [], cursor: "cursor-2", hasMore: false });
    };
    const result = await trackerSync.syncJobTracker({ fetchImpl });
    expect(result).toMatchObject({ queued: 0, closuresSent: 0 });
    expect(bodies).toHaveLength(0);
  });

  it("records optional outcomes from feedback once per change", async () => {
    const change = {
      changeId: "change-outcome-1",
      atsType: "greenhouse",
      sourceCompanyKey: "tracker-test",
      externalJobId: "job-1",
      userState: "applied",
      changedAt: 3_000,
      outcome: { type: "interview", occurredAt: 5_000, notes: "Phone screen booked" },
    };
    let call = 0;
    const fetchImpl: typeof fetch = async (_input, init) => {
      if ((init?.method ?? "GET") === "POST") return Response.json({});
      call += 1;
      return Response.json({ changes: [change], cursor: `cursor-outcome-${call}`, hasMore: false });
    };
    await trackerSync.syncJobTracker({ fetchImpl });
    await trackerSync.syncJobTracker({ fetchImpl });
    const events = getDb()
      .prepare(
        `SELECT e.event_type, e.occurred_at, e.source FROM application_events e
         JOIN applications a ON a.id = e.application_id ORDER BY e.occurred_at`
      )
      .all();
    expect(events).toEqual([
      { event_type: "submitted", occurred_at: 3_000, source: "tracker" },
      { event_type: "interview", occurred_at: 5_000, source: "tracker" },
    ]);

    const invalid: typeof fetch = async () =>
      Response.json({ changes: [{ ...change, changeId: "bad", outcome: { type: "ghosted", occurredAt: 1 } }], cursor: "x", hasMore: false });
    await expect(trackerSync.syncJobTracker({ fetchImpl: invalid })).rejects.toThrow(/invalid feedback outcome/);
  });
});
