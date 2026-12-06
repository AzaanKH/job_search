import { describe, expect, it } from "vitest";
import { mergeJobbieResults, parseJobbieListings, parseSimplifyListings } from "./feed-adapters";
import { atsApiUrl, checkListing, classifyListingResponse, workdayPostingApiUrl } from "./listing-verification";

const listing = {
  id: "b297094e-13b5-4f42-8a60-104b94d60d27",
  company_name: "Medra",
  title: "Robotics Software Engineer – Summer 2027 Internship",
  url: "https://jobs.ashbyhq.com/medraai/c2b13e20-4902-4980-a402-bae1d70abffa/application",
  locations: ["SF"],
  terms: ["Summer 2027"],
  active: true,
  is_visible: true,
  date_posted: 1770967108,
  date_updated: 1770967108,
  category: "Software",
  sponsorship: "Other",
  degrees: ["Bachelor's"],
};

describe("Simplify adapter", () => {
  it("preserves employer, locations, season, and the original record", () => {
    const result = parseSimplifyListings([listing], { seasons: ["summer 2027"] });
    expect(result.issues).toEqual([]);
    expect(result.jobs[0]).toMatchObject({
      externalJobId: listing.id,
      employer: "Medra",
      locations: ["SF"],
      seasons: ["Summer 2027"],
      sourceActive: true,
      sourceMetadata: listing,
    });
  });

  it("filters by configured seasons and reports malformed records", () => {
    const result = parseSimplifyListings(
      [
        listing,
        { ...listing, id: "x2", terms: ["Fall 2026"] },
        { ...listing, id: "x3", active: "yes" },
        { ...listing, id: listing.id },
        42,
      ],
      { seasons: ["Summer 2027"] }
    );
    expect(result.jobs).toHaveLength(1);
    expect(result.skipped).toEqual({ outOfSeason: 1 });
    expect(result.issues.map((issue) => issue.reason)).toEqual([
      "active must be a boolean",
      "Duplicate listing id in feed",
      "Record is not an object",
    ]);
  });
});

describe("Jobbie adapter", () => {
  it("accepts discover-search output and treats a null score as not assessed", () => {
    const result = parseJobbieListings({
      results: [{ company: "Acme", role: "Backend Engineer", url: "https://acme.com/jobs/1", gate: "ask", score: null, reasons: [] }],
    });
    expect(result.jobs[0].scoreReasons).toContain("Jobbie: not scored (gate ask)");
    expect(result.jobs[0].employer).toBe("Acme");
  });

  it("merges results back onto the original listing metadata", () => {
    const merged = mergeJobbieResults(
      [{ company: "Acme", role: "Backend Engineer", url: "https://acme.com/jobs/1", locations: ["Seattle, WA"], description: "Go" }],
      { results: [{ company: "Acme", role: "Backend Engineer", url: "https://acme.com/jobs/1", gate: "go", score: 82, reasons: ["fit"] }] }
    );
    expect(merged[0]).toMatchObject({ locations: ["Seattle, WA"], description: "Go", gate: "go", score: 82 });
  });

  it("reports records missing required fields", () => {
    const result = parseJobbieListings([{ company: "Acme", url: "https://acme.com/jobs/1" }]);
    expect(result.issues).toEqual([{ index: 0, reason: "Missing role" }]);
  });
});

describe("listing verification classifier", () => {
  const base = { requestedUrl: "https://acme.com/jobs/1", finalUrl: "https://acme.com/jobs/1" };

  it("closes only on explicit evidence", () => {
    expect(classifyListingResponse({ ...base, status: 404, body: "" }).result).toBe("closed");
    expect(
      classifyListingResponse({ ...base, status: 200, body: "<p>This position has been filled.</p>" }).result
    ).toBe("closed");
    expect(
      classifyListingResponse({
        ...base,
        status: 200,
        body: "",
        finalUrl: "https://boards.greenhouse.io/acme?error=true",
      }).result
    ).toBe("closed");
  });

  it("distinguishes blocked and inconclusive checks from closures", () => {
    expect(classifyListingResponse({ ...base, status: 403, body: "" }).result).toBe("blocked");
    expect(classifyListingResponse({ ...base, status: 200, body: "Please complete the CAPTCHA" }).result).toBe("blocked");
    expect(classifyListingResponse({ ...base, status: 503, body: "" }).result).toBe("inconclusive");
  });

  it("extracts the description from live JobPosting data", () => {
    const body = `<script type="application/ld+json">{"@type":"JobPosting","title":"SWE","description":"<p>Build APIs</p>","validThrough":"2099-01-01"}</script>`;
    const check = classifyListingResponse({ ...base, status: 200, body });
    expect(check).toMatchObject({ result: "open", description: "Build APIs" });
  });

  it("treats network failures as inconclusive, never closed", async () => {
    const failing: typeof fetch = async () => {
      throw new Error("ECONNRESET");
    };
    const check = await checkListing("https://acme.com/jobs/1", failing);
    expect(check.result).toBe("inconclusive");
    expect(check.evidence).toContain("ECONNRESET");
  });
});

describe("Greenhouse redirects", () => {
  const description = "<p>" + "Build backend services in Go. ".repeat(10) + "</p>";
  // Board pages redirect to the client-rendered job board; only the API has the posting.
  const fakeFetch =
    (finalUrl: string, api: Record<string, number>): typeof fetch =>
    async (input) => {
      const url = String(input);
      if (url.startsWith("https://boards-api.greenhouse.io/")) {
        const status = api[url] ?? 404;
        return new Response(status === 200 ? JSON.stringify({ content: description }) : "{}", { status });
      }
      const response = new Response("<html><div id=\"root\"></div></html>", { status: 200 });
      Object.defineProperty(response, "url", { value: finalUrl });
      return response;
    };

  it.each([
    ["https://boards.greenhouse.io/acme/jobs/123?gh_jid=123", "https://boards-api.greenhouse.io/v1/boards/acme/jobs/123"],
    ["https://job-boards.greenhouse.io/acme/jobs/123", "https://boards-api.greenhouse.io/v1/boards/acme/jobs/123"],
    ["https://job-boards.greenhouse.io/embed/job_app?for=acme&token=456", "https://boards-api.greenhouse.io/v1/boards/acme/jobs/456"],
    ["https://boards.greenhouse.io/embed/job_app?token=456", null],
    ["https://evilgreenhouse.io/acme/jobs/123", null],
  ])("maps %s to its API URL", (url, api) => {
    expect(atsApiUrl(url)).toBe(api);
  });

  it("reads a redirected board link through the API and treats it as open", async () => {
    const check = await checkListing(
      "https://boards.greenhouse.io/acme/jobs/123?gh_jid=123",
      fakeFetch("https://job-boards.greenhouse.io/acme/jobs/123?gh_jid=123", {
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs/123": 200,
      })
    );
    expect(check.result).toBe("open");
    expect(check.description).toContain("Build backend services in Go.");
  });

  it("learns the board for embed links from the redirect", async () => {
    const check = await checkListing(
      "https://boards.greenhouse.io/embed/job_app?token=456",
      fakeFetch("https://job-boards.greenhouse.io/embed/job_app?for=acme&token=456", {
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs/456": 200,
      })
    );
    expect(check.result).toBe("open");
  });

  it("reads the API when the board page blocks us", async () => {
    const blockingFetch: typeof fetch = async (input) =>
      String(input).startsWith("https://boards-api.greenhouse.io/")
        ? new Response(JSON.stringify({ content: description }), { status: 200 })
        : new Response("Forbidden", { status: 403 });
    const check = await checkListing("https://job-boards.greenhouse.io/acme/jobs/123", blockingFetch);
    expect(check.result).toBe("open");
    expect(check.evidence).toContain("HTTP 403");
  });

  it("stays inconclusive when the API has no posting, never closed", async () => {
    const check = await checkListing(
      "https://boards.greenhouse.io/acme/jobs/123",
      fakeFetch("https://job-boards.greenhouse.io/acme/jobs/123", {})
    );
    expect(check.result).toBe("inconclusive");
  });
});

describe("Workday posting API", () => {
  it.each([
    [
      "https://harborlabs.wd5.myworkdayjobs.com/en-US/External/job/Seattle-WA/Software-Engineer_R123",
      "https://harborlabs.wd5.myworkdayjobs.com/wday/cxs/harborlabs/External/job/Seattle-WA/Software-Engineer_R123",
    ],
    [
      "https://harborlabs.wd1.myworkdayjobs.com/Careers/job/Remote/Developer_R9?source=x",
      "https://harborlabs.wd1.myworkdayjobs.com/wday/cxs/harborlabs/Careers/job/Remote/Developer_R9",
    ],
    ["https://harborlabs.wd5.myworkdayjobs.com/External", null],
    ["https://boards.greenhouse.io/harbor/jobs/1", null],
  ])("%s → %s", (url, api) => {
    expect(workdayPostingApiUrl(url)).toBe(api);
  });
});
