import { afterEach, describe, expect, it, vi } from "vitest";

describe("Workday board sync", () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    (await import("./workday-lane")).clearWorkdayCooldowns();
  });

  it("reads every page although later pages report total 0, and names itself", async () => {
    const store = await import("./job-store");
    const { syncCompany } = await import("./job-board-sync");
    const { id } = store.upsertCompany({
      company: "Harbor Labs",
      careersUrl: "https://harborlabs.wd5.myworkdayjobs.com/External",
      atsType: "workday",
      sourceCompanyKey: "harborlabs/External",
      priority: 1,
    });

    const listOffsets: number[] = [];
    const userAgents = new Set<string | null>();
    const posting = (index: number) => ({
      title: `Software Engineer ${index}`,
      externalPath: `/job/Seattle-WA/Software-Engineer-${index}_R${index}`,
      locationsText: "Seattle, WA",
      postedOn: "Posted Today",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        userAgents.add(new Headers(init.headers).get("user-agent"));
        if (!url.endsWith("/jobs")) return Response.json({ jobPostingInfo: {} });
        const { offset } = JSON.parse(String(init.body)) as { offset: number };
        listOffsets.push(offset);
        const count = Math.max(0, Math.min(20, 45 - offset));
        return Response.json({
          // As Workday does: the real total on the first page only.
          total: offset === 0 ? 45 : 0,
          jobPostings: Array.from({ length: count }, (_, index) => posting(offset + index)),
        });
      })
    );

    const result = await syncCompany(id);

    expect(listOffsets).toEqual([0, 20, 40]);
    expect(result.totalFetched).toBe(45);
    expect([...userAgents].every((agent) => agent && !/^(node|undici)/i.test(agent))).toBe(true);
  }, 20_000);

  it("searches a large board by the careers URL's q, and keeps pages read before one fails", async () => {
    const store = await import("./job-store");
    const { syncCompany } = await import("./job-board-sync");
    const { id } = store.upsertCompany({
      company: "Quillfield",
      careersUrl: "https://quillfield.wd1.myworkdayjobs.com/Careers?q=software",
      atsType: "workday",
      sourceCompanyKey: "quillfield/Careers",
      priority: 1,
    });
    const searches: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        if (!url.endsWith("/jobs")) return Response.json({ jobPostingInfo: {} });
        const { offset, searchText } = JSON.parse(String(init.body)) as { offset: number; searchText: string };
        searches.push(searchText);
        if (offset > 0) return new Response("challenge", { status: 429 });
        return Response.json({
          total: 60,
          jobPostings: Array.from({ length: 20 }, (_, index) => ({
            title: `Software Engineer ${index}`,
            externalPath: `/job/Seattle-WA/Software-Engineer_Q${index}`,
            locationsText: "Seattle, WA",
          })),
        });
      })
    );

    const result = await syncCompany(id);

    expect(new Set(searches)).toEqual(new Set(["software"]));
    expect(result.totalFetched).toBe(20);
    expect(result.closed).toBe(0);
  }, 30_000);

  it("sends one Workday request at a time and pauses only the server group that refused", async () => {
    const lane = await import("./workday-lane");
    let inFlight = 0;
    let maxInFlight = 0;
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        if (url.includes("limited")) return new Response("slow down", { status: 429 });
        return Response.json({ ok: true });
      })
    );

    await Promise.all([1, 2, 3, 4].map((n) => lane.workdayFetch(`https://acme.wd5.myworkdayjobs.com/a${n}`)));
    expect(maxInFlight).toBe(1);

    await expect(lane.workdayFetch("https://acme.wd5.myworkdayjobs.com/limited")).rejects.toBeInstanceOf(lane.WorkdayCoolingDown);
    const before = calls;
    await expect(lane.workdayFetch("https://other.wd5.myworkdayjobs.com/b")).rejects.toBeInstanceOf(lane.WorkdayCoolingDown);
    // The pause is stored: no request was sent, to this tenant or any other on wd5.
    expect(calls).toBe(before);
    expect((await lane.workdayFetch("https://other.wd1.myworkdayjobs.com/b")).ok).toBe(true);
    expect(lane.listWorkdayCooldowns()).toMatchObject([{ pod: "wd5", refusals: 1, response: "HTTP 429" }]);
    expect(lane.workdayCooldown("https://acme.wd5.myworkdayjobs.com/a")?.until).toBeGreaterThan(
      Date.now() + lane.WORKDAY_COOLDOWN_MS - 60_000
    );
  });

  it("doubles the pause for refusals in a row, honors a longer Retry-After, and starts over after an answer", async () => {
    const lane = await import("./workday-lane");
    const { getDb } = await import("./db");
    const url = "https://acme.wd12.myworkdayjobs.com/a";
    const respond = (response: () => Response) => vi.stubGlobal("fetch", vi.fn(async () => response()));
    // Lets the pause lapse while keeping the count of refusals.
    const lapse = () =>
      getDb()
        .prepare("UPDATE app_metadata SET value = json_set(value, '$.until', 0) WHERE key = 'workday:cooldown:wd12'")
        .run();
    const refuse = async (headers?: Record<string, string>) => {
      respond(() => new Response("slow down", { status: 429, headers }));
      await expect(lane.workdayFetch(url)).rejects.toBeInstanceOf(lane.WorkdayCoolingDown);
      const cooldown = lane.workdayCooldown(url)!;
      lapse();
      return Math.round((cooldown.until - Date.now()) / 3_600_000);
    };

    expect(await refuse()).toBe(2);
    expect(await refuse()).toBe(4);
    expect(await refuse({ "Retry-After": String(30 * 3600) })).toBe(30);
    respond(() => Response.json({ ok: true }));
    await lane.workdayFetch(url);
    expect(await refuse()).toBe(2);
  });

  it("skips Workday boards during a cooldown without recording a failure, and takes five per run", async () => {
    const store = await import("./job-store");
    const sync = await import("./job-board-sync");
    const { getDb } = await import("./db");
    const ids = Array.from({ length: 7 }, (_, index) =>
      store.upsertCompany({
        company: `Tidewater ${index}`,
        careersUrl: `https://tidewater${index}.wd5.myworkdayjobs.com/External`,
        atsType: "workday",
        sourceCompanyKey: `tidewater${index}/External`,
        priority: 1,
      }).id
    );
    const runs = () =>
      (getDb().prepare(`SELECT COUNT(*) AS n FROM sync_runs WHERE company LIKE 'Tidewater %'`).get() as { n: number }).n;
    const tenants = new Set<string>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const tenant = new URL(url).hostname.split(".")[0];
        tenants.add(tenant);
        if (tenant === "tidewater0") return new Response("challenge", { status: 403, headers: { "cf-mitigated": "challenge" } });
        return Response.json({ total: 0, jobPostings: [] });
      })
    );

    // Other boards may be due too; only the Tidewater ones are counted.
    const result = await sync.syncDueCompanies({ limit: 250 });
    const tidewater = result.results.filter((entry) => entry.company.startsWith("Tidewater"));
    expect(tidewater.length).toBeLessThanOrEqual(sync.WORKDAY_BOARDS_PER_RUN);
    // The first board was refused, which is not its failure; the ones after it were deferred, not run.
    expect(tenants.size).toBe(1);
    expect(runs()).toBe(1);
    const refused = store.getSyncHealth().companies.find((entry) => entry.company === "Tidewater 0");
    expect(refused).toMatchObject({ lastStatus: "rate_limited", consecutiveFailures: 0 });
    expect(tidewater.every((entry) => !entry.ok && entry.deferred && /paused until/.test(entry.error))).toBe(true);
    // A manual sync during the cooldown is refused without recording a failed run.
    await expect(sync.syncCompany(ids[6])).rejects.toThrow(/paused until/);
    expect(runs()).toBe(1);
  });

  it("reuses stored descriptions instead of fetching each posting again", async () => {
    const store = await import("./job-store");
    const { syncCompany } = await import("./job-board-sync");
    const { id } = store.upsertCompany({
      company: "Brightwater",
      careersUrl: "https://brightwater.wd1.myworkdayjobs.com/Careers",
      atsType: "workday",
      sourceCompanyKey: "brightwater/Careers",
      priority: 1,
    });
    let detailCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/jobs")) {
          return Response.json({
            total: 2,
            jobPostings: ["Billing", "Search"].map((team) => ({
              title: `Software Engineer, ${team}`,
              externalPath: `/job/Seattle-WA/Software-Engineer_${team}`,
              locationsText: "Seattle, WA",
            })),
          });
        }
        detailCalls += 1;
        return Response.json({
          jobPostingInfo: {
            title: "Software Engineer",
            jobDescription: "<p>Build backend APIs and services on Azure. New graduates welcome.</p>",
            location: "Seattle, WA",
          },
        });
      })
    );

    await syncCompany(id);
    expect(detailCalls).toBe(2);
    await syncCompany(id);
    expect(detailCalls).toBe(2);
  });
});

