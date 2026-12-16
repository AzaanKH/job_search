import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rollbackAfterTest } from "@/test/rollback";
import type { AtsType } from "./types";

const HOUR = 3_600_000;

async function addBoard(name: string, atsType: AtsType, priority: number, lastCheckedAt: number | null) {
  const store = await import("./job-store");
  const { getDb } = await import("./db");
  const slug = name.toLowerCase().replace(/\W+/g, "");
  const { id } = store.upsertCompany({
    company: name,
    careersUrl: atsType === "workday" ? `https://${slug}.wd5.myworkdayjobs.com/External` : `https://boards.greenhouse.io/${slug}`,
    atsType,
    sourceCompanyKey: atsType === "workday" ? `${slug}/External` : slug,
    priority,
  });
  getDb().prepare("UPDATE monitored_companies SET last_checked_at = ? WHERE id = ?").run(lastCheckedAt, id);
  return id;
}

describe("due board selection", () => {
  beforeEach(rollbackAfterTest);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fills every slot, most overdue first, with the Workday cap applied before the limit", async () => {
    const store = await import("./job-store");
    const now = 2_000 * HOUR;
    // Seven priority 1 Workday boards checked 7 hours ago (6-hour interval): due 1 hour ago.
    for (let n = 0; n < 7; n += 1) await addBoard(`Alderwick ${n}`, "workday", 1, now - 7 * HOUR);
    // Never checked: the most overdue of all.
    await addBoard("Zephyr Looms", "workday", 2, null);
    // Priority 3 Greenhouse boards checked 13 hours ago (12-hour interval): also due 1 hour ago.
    await addBoard("Cobble Analytics", "greenhouse", 3, now - 13 * HOUR);
    await addBoard("Brindle Health", "greenhouse", 3, now - 13 * HOUR);

    const due = store.listDueSupportedCompanies(now, 7, { workdayLimit: 5 }).map((company) => company.company);

    // Equal due times fall back to priority, then name.
    expect(due).toEqual([
      "Zephyr Looms",
      "Alderwick 0",
      "Alderwick 1",
      "Alderwick 2",
      "Alderwick 3",
      "Brindle Health",
      "Cobble Analytics",
    ]);
  });

  it("orders by due time including failure backoff", async () => {
    const store = await import("./job-store");
    const { getDb } = await import("./db");
    const now = 3_000 * HOUR;
    // Due 1 hour ago.
    await addBoard("Aspen Ledger", "greenhouse", 1, now - 3 * HOUR);
    // Last success 20 hours ago, but two failures since, the last 5 hours ago:
    // the doubled wait (4 hours) puts it at 1 hour ago too, not 18.
    const failing = await addBoard("Birch Signal", "greenhouse", 1, now - 20 * HOUR);
    const insert = getDb().prepare(
      "INSERT INTO sync_runs (created_at, started_at, company_id, company, source_type, status) VALUES (?, ?, ?, 'Birch Signal', 'greenhouse', 'failed')"
    );
    insert.run(now - 6 * HOUR, now - 6 * HOUR, failing);
    insert.run(now - 5 * HOUR, now - 5 * HOUR, failing);
    // Priority 2 (6-hour interval) checked 8 hours ago: due 2 hours ago.
    await addBoard("Cedar Works", "greenhouse", 2, now - 8 * HOUR);
    // Not due yet.
    await addBoard("Dune Freight", "greenhouse", 1, now - HOUR);

    const due = store.listDueSupportedCompanies(now, 50).map((company) => company.company);

    expect(due).toEqual(["Cedar Works", "Aspen Ledger", "Birch Signal"]);
  });

  it("leaves Workday boards out during a cooldown so other due boards take their slots", async () => {
    const lane = await import("./workday-lane");
    const { syncDueCompanies } = await import("./job-board-sync");
    const { getDb } = await import("./db");
    const now = Date.now();
    await addBoard("Fennel Robotics", "workday", 1, null);
    await addBoard("Gorse Systems", "workday", 1, null);
    await addBoard("Heron Maps", "greenhouse", 3, now - 13 * HOUR);
    await addBoard("Ivy Payments", "greenhouse", 3, now - 13 * HOUR);

    const fetched: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetched.push(url);
        if (url.includes("myworkdayjobs.com")) return new Response("slow down", { status: 429 });
        return Response.json({ jobs: [] });
      })
    );
    await expect(lane.workdayFetch("https://fennelrobotics.wd5.myworkdayjobs.com/probe")).rejects.toBeInstanceOf(
      lane.WorkdayCoolingDown
    );
    fetched.length = 0;

    const result = await syncDueCompanies({ limit: 2 });

    expect(result.results.map((entry) => [entry.company, entry.ok])).toEqual([
      ["Heron Maps", true],
      ["Ivy Payments", true],
    ]);
    expect(fetched.some((url) => url.includes("myworkdayjobs.com"))).toBe(false);
    const workdayRuns = getDb()
      .prepare("SELECT COUNT(*) AS n FROM sync_runs WHERE company IN ('Fennel Robotics', 'Gorse Systems')")
      .get() as { n: number };
    expect(workdayRuns.n).toBe(0);
  });
});
