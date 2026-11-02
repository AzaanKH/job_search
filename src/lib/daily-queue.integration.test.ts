import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FetchedJob, MonitoredCompany } from "./types";

describe("daily top-match queue", () => {
  let store: typeof import("./job-store");
  let queue: typeof import("./daily-queue");
  let company: MonitoredCompany;
  const now = Date.parse("2026-10-10T16:00:00Z");

  afterEach(() => vi.unstubAllEnvs());

  beforeAll(async () => {
    process.env.JOB_SEARCH_DB_PATH = path.join(os.tmpdir(), `job-search-queue-test-${Date.now()}.sqlite`);
    process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(os.tmpdir(), "missing-profile.json");
    store = await import("./job-store");
    queue = await import("./daily-queue");
    company = store.getCompanyForSync(
      store.upsertCompany({
        company: "Queue Co",
        careersUrl: "https://queue.example.com/careers",
        atsType: "custom",
        sourceCompanyKey: "queue-co",
        priority: 1,
      }).id
    )!;
    const jobs: FetchedJob[] = Array.from({ length: 14 }, (_, index) => ({
      externalJobId: `q-${index}`,
      title: `Backend Software Engineer I ${index}`,
      location: "Seattle, WA",
      url: `https://queue.example.com/jobs/${index}`,
      description: "Build backend APIs and distributed services in Go on AWS. New graduates welcome.",
      descriptionHash: `hash-${index}`,
      score: 14 + index,
      scoreReasons: ["Backend/service engineering"],
      sourcePostedAt: new Date(now - index * 86_400_000).toISOString(),
    }));
    store.storeCompanyJobs(company, jobs, now, { feedComplete: false });
  });

  it.each(["", "   "])("uses the defaults when queue environment values are blank (%j)", (value) => {
    vi.stubEnv("QUEUE_TIMEZONE", value);
    vi.stubEnv("QUEUE_SIZE", value);
    const result = queue.getOrCreateDailyQueue({ date: value ? "2026-10-02" : "2026-10-01", now });
    expect(result.timezone).toBe("America/Los_Angeles");
    expect(result.size).toBe(10);
    expect(result.items).toHaveLength(10);
  });

  it("rejects an invalid configured queue size with a useful error", () => {
    vi.stubEnv("QUEUE_SIZE", "ten");
    expect(() => queue.getOrCreateDailyQueue({ date: "2026-10-03", timezone: "America/Los_Angeles", now }))
      .toThrow("Queue size must be a finite number");
  });

  it("returns the same queue when generated again for the same day", () => {
    const first = queue.getOrCreateDailyQueue({ date: "2026-10-10", timezone: "America/Los_Angeles", now });
    // New, higher-scoring work arriving later must not reshuffle today's queue.
    store.storeCompanyJobs(
      company,
      [{
        externalJobId: "late",
        title: "Backend Software Engineer I late",
        location: "Seattle, WA",
        url: "https://queue.example.com/jobs/late",
        description: "Build backend APIs in Go.",
        descriptionHash: "late",
        score: 40,
        scoreReasons: ["Backend/service engineering"],
      }],
      now + 3_600_000,
      { feedComplete: false }
    );
    const second = queue.getOrCreateDailyQueue({ date: "2026-10-10", timezone: "America/Los_Angeles", now: now + 3_600_000 });
    expect(second.id).toBe(first.id);
    expect(second.items.map((item) => item.canonicalJobId)).toEqual(first.items.map((item) => item.canonicalJobId));
    expect(first.items).toHaveLength(10);
    expect(first.items[0].explanation).toMatch(/^Fit \d+/);
    expect(first.items[0].explanation).toContain("eligible");
    // The reader view gets the posting itself, not only the explanation.
    expect(first.items[0].description).toContain("Build backend APIs");
    expect(first.items[0].scoreReasons.length).toBeGreaterThan(0);
  });

  it("drops applied jobs and returns deferred jobs on schedule", () => {
    const today = queue.getOrCreateDailyQueue({ date: "2026-10-10", timezone: "America/Los_Angeles", now });
    const [applied, deferred] = queue.visibleQueueItems(today);
    queue.applyQueueAction(applied.id, { type: "apply", context: { resumeVariantId: "v1" } });
    queue.applyQueueAction(deferred.id, { type: "defer", untilDate: "2026-10-12" });

    const visible = queue.visibleQueueItems(queue.readQueue(today.id)).map((item) => item.canonicalJobId);
    expect(visible).not.toContain(applied.canonicalJobId);
    expect(visible).not.toContain(deferred.canonicalJobId);

    const tomorrow = queue.getOrCreateDailyQueue({ date: "2026-10-11", timezone: "America/Los_Angeles", now: now + 86_400_000 });
    const tomorrowIds = tomorrow.items.map((item) => item.canonicalJobId);
    expect(tomorrowIds).not.toContain(applied.canonicalJobId);
    expect(tomorrowIds).not.toContain(deferred.canonicalJobId);

    const later = queue.getOrCreateDailyQueue({ date: "2026-10-12", timezone: "America/Los_Angeles", now: now + 2 * 86_400_000 });
    expect(later.items.map((item) => item.canonicalJobId)).toContain(deferred.canonicalJobId);
  });

  it("refills handled slots with the next-best roles until candidates run out", () => {
    const first = queue.getOrCreateDailyQueue({ date: "2026-10-20", timezone: "America/Los_Angeles", size: 4, now });
    expect(queue.visibleQueueItems(first)).toHaveLength(4);
    const originalIds = first.items.map((item) => item.canonicalJobId);

    const [a, b, c] = queue.visibleQueueItems(first);
    queue.applyQueueAction(a.id, { type: "dismiss" });
    queue.applyQueueAction(b.id, { type: "dismiss" });
    const refilled = queue.getOrCreateDailyQueue({ date: "2026-10-20", timezone: "America/Los_Angeles", now });
    expect(refilled.id).toBe(first.id);
    // Existing items keep their rank; two new roles are appended.
    expect(refilled.items.slice(0, 4).map((item) => item.canonicalJobId)).toEqual(originalIds);
    expect(refilled.items.map((item) => item.rank)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(queue.visibleQueueItems(refilled)).toHaveLength(4);

    // No daily cap: every handled role is replaced while candidates remain.
    queue.applyQueueAction(c.id, { type: "dismiss" });
    const again = queue.getOrCreateDailyQueue({ date: "2026-10-20", timezone: "America/Los_Angeles", now });
    expect(again.items).toHaveLength(7);
    expect(queue.visibleQueueItems(again)).toHaveLength(4);
  });

  it("removes a role that closed when it is opened", async () => {
    const today = queue.getOrCreateDailyQueue({ date: "2026-10-10", timezone: "America/Los_Angeles", now });
    const target = queue.visibleQueueItems(today)[0];
    const gone: typeof fetch = async () => new Response("", { status: 404 });
    const check = await queue.openQueueItem(target.id, gone);
    expect(check?.result).toBe("closed");

    const after = queue.readQueue(today.id).items.find((item) => item.id === target.id)!;
    expect(after.state).toBe("removed");
    expect(after.liveState).toBe("closed");
    expect(queue.visibleQueueItems(queue.readQueue(today.id)).map((item) => item.id)).not.toContain(target.id);
  });

  it("keeps notification state separate from application state", () => {
    const today = queue.getOrCreateDailyQueue({ date: "2026-10-10", timezone: "America/Los_Angeles", now });
    const target = queue.visibleQueueItems(today)[0];
    queue.applyQueueAction(target.id, { type: "notified" });
    const after = queue.readQueue(today.id).items.find((item) => item.id === target.id)!;
    expect(after.notifiedAt).toBeDefined();
    expect(after.state).toBe("queued");
    expect(after.liveState).toBe("available");
  });

  // Last: dismissing every role changes shared job state for later tests.
  it("keeps refilling until every eligible role has been handled", () => {
    const date = "2026-10-21";
    let current = queue.getOrCreateDailyQueue({ date, timezone: "America/Los_Angeles", size: 3, now });
    let handled = 0;
    for (let round = 0; round < 50 && queue.visibleQueueItems(current).length > 0; round++) {
      for (const item of queue.visibleQueueItems(current)) {
        queue.applyQueueAction(item.id, { type: "dismiss" });
        handled++;
      }
      current = queue.getOrCreateDailyQueue({ date, timezone: "America/Los_Angeles", now });
    }
    expect(handled).toBeGreaterThan(3);
    expect(queue.visibleQueueItems(current)).toHaveLength(0);
    expect(queue.getOrCreateDailyQueue({ date: "2026-10-22", timezone: "America/Los_Angeles", now }).items).toHaveLength(0);
  });
});
