import { describe, expect, it } from "vitest";
import { parseHnPost, storeSignals, setLeadStatus, type SignalInput } from "./company-signals";
import {
  classifyHnLinks,
  describeHnHeadline,
  extractEmails,
  listHnPosts,
  listHnThreads,
  threadMonth,
  whereToApply,
} from "./hn-hiring";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-04T18:00:00Z");
const HN = "https://news.ycombinator.com/item?id=1";

describe("sorting a post's links", () => {
  it("puts hosted job boards first, then careers pages, forms, email and homepages", () => {
    const links = classifyHnLinks(
      [
        "https://harborlabs.example",
        "https://harborlabs.example/careers",
        "https://jobs.lever.co/harborlabs",
        "https://forms.gle/abc123",
        "mailto:Hiring@HarborLabs.example",
        "https://news.ycombinator.com/item?id=5",
        "https://harborlabs.example/blog/2026/12/why-we-build",
        "javascript:alert(1)",
      ],
      "Write to hiring@harborlabs.example or founders [at] harborlabs [dot] example"
    );
    expect(links.map((link) => link.kind)).toEqual(["board", "careers", "apply", "email", "email", "company", "other"]);
    expect(links.find((link) => link.kind === "board")?.url).toBe("https://jobs.lever.co/harborlabs");
    // The mailto link and the same address in the text are one entry.
    expect(links.filter((link) => link.kind === "email").map((link) => link.label)).toEqual([
      "hiring@harborlabs.example",
      "founders@harborlabs.example",
    ]);
  });

  it("finds plain and lightly disguised addresses", () => {
    expect(extractEmails("jobs@quay.example, ops (at) quay (dot) example and team at pier dot example").sort()).toEqual([
      "jobs@quay.example",
      "ops@quay.example",
      "team@pier.example",
    ]);
    expect(extractEmails("No address here, just a look at the roadmap.")).toEqual([]);
  });

  it("picks the first step: the board, an email, or the post itself", () => {
    expect(whereToApply(classifyHnLinks(["https://jobs.ashbyhq.com/quay"], ""), HN)).toMatchObject({ kind: "board" });
    expect(whereToApply(classifyHnLinks([], "Email jobs@quay.example"), HN)).toMatchObject({
      kind: "email",
      url: "mailto:jobs@quay.example",
    });
    expect(whereToApply([], HN)).toMatchObject({ kind: "post", url: HN });
  });
});

describe("reading a post's first line", () => {
  it("separates roles, pay, employment type and stage", () => {
    expect(
      describeHnHeadline("Harbor Labs (Series A) | Backend Engineer, New Grad | Seattle, WA | $140k-$170k + equity | Full-time, Internships")
    ).toEqual({
      roles: ["Backend Engineer, New Grad"],
      salary: "$140k-$170k + equity",
      employment: ["new-grad", "full-time", "internships"],
      stage: "Series A",
    });
  });

  it("names the thread by its month", () => {
    expect(threadMonth("Ask HN: Who is hiring? (December 2026)")).toBe("December 2026");
  });
});

describe("the Hacker News page", () => {
  it("keeps the whole post, its links, thread and author", () => {
    const signal = parseHnPost(
      {
        id: 202,
        created_at_i: Math.floor((NOW - DAY) / 1000),
        author: "harborfounder",
        text: 'Harbor Labs | Software Engineer | Seattle, WA<p>We build ship tracking.<p>Apply at <a href="https:&#x2F;&#x2F;jobs.lever.co&#x2F;harborlabs">our board</a> or email jobs@harborlabs.example',
      },
      "December 2026"
    );
    expect(signal).toMatchObject({ thread: "December 2026", author: "harborfounder" });
    expect(signal?.body).toMatch(/We build ship tracking\.\n+Apply at our board/);
    expect(signal?.links?.map((link) => [link.kind, link.url])).toEqual([
      ["board", "https://jobs.lever.co/harborlabs"],
      ["email", "mailto:jobs@harborlabs.example"],
    ]);
  });

  it("lists posts by thread, area and search, without staffing firms or dismissed companies", () => {
    const base = (overrides: Partial<SignalInput>): SignalInput => ({
      source: "hn",
      externalId: String(Math.random()),
      company: "Harbor Labs",
      signalAt: NOW - DAY,
      headline: "Harbor Labs | Engineer | Seattle, WA",
      local: true,
      remote: false,
      entryLevel: false,
      url: HN,
      thread: "December 2026",
      ...overrides,
    });
    storeSignals(
      [
        base({ externalId: "p1", body: "Rust and Postgres.", links: classifyHnLinks(["https://jobs.lever.co/harborlabs"], "") }),
        base({ externalId: "p2", company: "Quay Works", headline: "Quay Works | Engineer | REMOTE (US)", local: false, remote: true, entryLevel: true }),
        base({ externalId: "p3", company: "Faraway Inc", headline: "Faraway Inc | Engineer | Berlin", local: false }),
        base({ externalId: "p4", company: "Brightline Staffing", headline: "Brightline Staffing | Engineer | Seattle, WA" }),
        base({ externalId: "p5", company: "Pier Systems", thread: "November 2026", signalAt: NOW - 30 * DAY }),
        // Stored before full text was kept: only an excerpt and one link.
        base({ externalId: "p6", company: "Old Row Co", thread: undefined, detail: "Email jobs@oldrow.example", website: "https://oldrow.example" }),
      ],
      NOW
    );

    expect(listHnThreads().map((entry) => entry.thread)).toEqual(["December 2026", "November 2026"]);
    const december = listHnPosts({ thread: "December 2026", area: "local_remote" });
    expect(december.map((post) => post.company)).toEqual(["Harbor Labs", "Quay Works"]);
    expect(december[0]).toMatchObject({ body: "Rust and Postgres.", whereToApply: { kind: "board" } });
    expect(listHnPosts({ thread: "December 2026", area: "local" }).map((post) => post.company)).toEqual(["Harbor Labs"]);
    expect(listHnPosts({ thread: "December 2026", area: "all" }).map((post) => post.company)).toContain("Faraway Inc");
    expect(listHnPosts({ area: "all" }).map((post) => post.company)).not.toContain("Brightline Staffing");
    expect(listHnPosts({ area: "all", entryLevelOnly: true }).map((post) => post.company)).toEqual(["Quay Works"]);
    expect(listHnPosts({ area: "all", query: "postgres" }).map((post) => post.company)).toEqual(["Harbor Labs"]);

    const old = listHnPosts({ area: "all", query: "old row" })[0];
    expect(old.links.map((link) => link.kind)).toEqual(["email", "company"]);

    setLeadStatus(december[1].companyKey, "dismissed");
    expect(listHnPosts({ area: "all" }).map((post) => post.company)).not.toContain("Quay Works");
    expect(listHnPosts({ area: "all", includeDismissed: true }).map((post) => post.company)).toContain("Quay Works");
  });
});
