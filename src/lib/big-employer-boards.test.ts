import { describe, expect, it } from "vitest";
import {
  detectBigEmployer,
  fetchBigEmployerJobs,
  microsoftPositionToJob,
  parseAppleDetailPage,
  parseAppleSearchPage,
  parseGoogleCareersPage,
  parseMicrosoftSearch,
} from "./big-employer-boards";

const respond = (body: string, status = 200) => ({ ok: status < 400, status, text: async () => body });

function googlePage(rows: unknown[][], total: number) {
  const other = `AF_initDataCallback({key: 'ds:0', hash: '1', data:[["Example Labs"],["Example Air"]], sideChannel: {}});</script>`;
  const jobs = `AF_initDataCallback({key: 'ds:1', hash: '2', data:${JSON.stringify([rows, null, total, 20])}, sideChannel: {}});</script>`;
  return `<html><script>${other}<script>${jobs}</html>`;
}

function googleRow(id: string, title: string) {
  const row: unknown[] = new Array(13).fill(null);
  row[0] = id;
  row[1] = title;
  row[3] = [null, "<ul><li>Build services.</li></ul>"];
  row[4] = [null, "<h3>Minimum qualifications:</h3><ul><li>Bachelor's degree.</li></ul>"];
  row[9] = [["Kirkland, WA, USA", ["Kirkland, WA, USA"], "Kirkland", null, "WA", "US"]];
  row[10] = [null, "<p>About the job.</p>"];
  row[12] = [1_793_603_262, 0];
  return row;
}

function applePage(results: unknown[], total: number) {
  const data = JSON.stringify({ loaderData: { search: { searchResults: results, totalRecords: total } } });
  return `<script>window.__staticRouterHydrationData = JSON.parse(${JSON.stringify(data)});</script>`;
}

const appleResult = (positionId: string, postingTitle: string) => ({
  positionId,
  postingTitle,
  transformedPostingTitle: postingTitle.toLowerCase().replace(/\W+/g, "-"),
  jobSummary: "Build \"quoted\" things.",
  postDateInGMT: "2026-11-10T12:00:00.000Z",
  team: { teamName: "Software and Services", teamCode: "SFTWR" },
  locations: [{ name: "Seattle", stateProvince: "", countryName: "United States of America" }],
});

describe("big employer careers sites", () => {
  it("recognizes each site by its search URL", () => {
    expect(detectBigEmployer("https://apply.careers.microsoft.com/careers?query=software")).toBe("microsoft");
    expect(detectBigEmployer("https://www.google.com/about/careers/applications/jobs/results?location=Seattle")).toBe("google");
    expect(detectBigEmployer("https://jobs.apple.com/en-us/search?location=seattle-SEA")).toBe("apple");
    expect(detectBigEmployer("https://www.google.com/search?q=jobs")).toBeNull();
    expect(detectBigEmployer("https://careers.example.com/jobs")).toBeNull();
  });

  it("reads Google's embedded results and ignores other data blocks", () => {
    const page = parseGoogleCareersPage(googlePage([googleRow("123456789012", "Software Engineer, Early Career")], 21));
    expect(page?.total).toBe(21);
    expect(page?.jobs[0]).toMatchObject({
      id: "123456789012",
      title: "Software Engineer, Early Career",
      url: "https://www.google.com/about/careers/applications/jobs/results/123456789012",
      locations: ["Kirkland, WA, USA"],
      published_at: "2026-11-02T07:07:42.000Z",
    });
    expect(page?.jobs[0].description).toContain("About the job.");
    expect(page?.jobs[0].description).toContain("Minimum qualifications");
    expect(parseGoogleCareersPage("<html>no data here</html>")).toBeNull();
  });

  it("pages through Google results until the total is reached", async () => {
    const pages = new Map([
      ["1", googlePage([googleRow("100000000001", "Software Engineer I")], 2)],
      ["2", googlePage([googleRow("100000000002", "Software Engineering Intern")], 2)],
    ]);
    const requested: string[] = [];
    const jobs = await fetchBigEmployerJobs("google", "https://www.google.com/about/careers/applications/jobs/results?location=Seattle%2C%20WA%2C%20USA", {
      detailFetchLimit: 0,
      pauseMs: 0,
      fetchPage: async (url) => {
        requested.push(url);
        return respond(pages.get(new URL(url).searchParams.get("page") ?? "") ?? "");
      },
    });
    expect(jobs.map((job) => job.id)).toEqual(["100000000001", "100000000002"]);
    expect(requested).toHaveLength(2);
    expect(requested[0]).toContain("location=Seattle%2C+WA%2C+USA");
  });

  it("fails instead of returning nothing when a page loses its data block", async () => {
    const options = { detailFetchLimit: 0, pauseMs: 0, fetchPage: async () => respond("<html>redesigned</html>") };
    await expect(fetchBigEmployerJobs("google", "https://www.google.com/about/careers/applications/jobs/results", options)).rejects.toThrow(/format/);
    await expect(fetchBigEmployerJobs("apple", "https://jobs.apple.com/en-us/search", options)).rejects.toThrow(/format/);
  });

  it("reads Apple's hydration data", () => {
    const page = parseAppleSearchPage(applePage([appleResult("200123456", "Software Engineer, Cloud")], 40));
    expect(page?.total).toBe(40);
    expect(page?.jobs[0]).toEqual({
      id: "200123456",
      title: "Software Engineer, Cloud",
      url: "https://jobs.apple.com/en-us/details/200123456/software-engineer-cloud?team=SFTWR",
      department: ["Software and Services"],
      locations: ["Seattle, United States of America"],
      description: "",
      published_at: "2026-11-10T12:00:00.000Z",
    });
  });

  it("reads Apple's full posting only for titles worth scoring", async () => {
    const detail = (minimum: string) => {
      const data = JSON.stringify({ loaderData: { jobDetails: { jobsData: { jobSummary: "Summary.", minimumQualifications: minimum } } } });
      return `<script>window.__staticRouterHydrationData = JSON.parse(${JSON.stringify(data)});</script>`;
    };
    const full = "Summary.\n\nMinimum qualifications:\n2+ years of experience.";
    expect(parseAppleDetailPage(detail("2+ years of experience."))).toBe(full);
    expect(parseAppleDetailPage("<html></html>")).toBeNull();

    const requested: string[] = [];
    const jobs = await fetchBigEmployerJobs("apple", "https://jobs.apple.com/en-us/search?location=seattle-SEA", {
      detailFetchLimit: 5,
      pauseMs: 0,
      fetchPage: async (url) => {
        requested.push(url);
        return respond(
          url.includes("/details/")
            ? detail("2+ years of experience.")
            : applePage([appleResult("200000001", "Software Engineer, Cloud"), appleResult("200000002", "Senior Software Engineer")], 2)
        );
      },
    });
    expect(jobs.map((job) => job.description)).toEqual([full, ""]);
    expect(requested.filter((url) => url.includes("/details/"))).toHaveLength(1);
    expect(requested[0]).toContain("sort=newest");

    // A posting already stored in full is not fetched again and returns no text.
    requested.length = 0;
    const again = await fetchBigEmployerJobs("apple", "https://jobs.apple.com/en-us/search?location=seattle-SEA", {
      detailFetchLimit: 5,
      pauseMs: 0,
      hasStoredDetail: (id) => id === "200000001",
      fetchPage: async (url) => {
        requested.push(url);
        return respond(applePage([appleResult("200000001", "Software Engineer, Cloud")], 1));
      },
    });
    expect(again[0].description).toBe("");
    expect(requested).toHaveLength(1);
  });

  it("maps a Microsoft position and fetches details only for titles worth scoring", async () => {
    const position = (id: number, name: string) => ({
      id,
      name,
      department: "Software Engineering",
      standardizedLocations: ["Redmond, WA, US"],
      postedTs: 1_793_654_464,
    });
    expect(microsoftPositionToJob(position(11, "Software Engineer"))).toMatchObject({
      id: "11",
      url: "https://apply.careers.microsoft.com/careers/job/11",
      locations: ["Redmond, WA, US"],
      published_at: "2026-11-02T21:21:04.000Z",
    });
    expect(parseMicrosoftSearch("<html>blocked</html>")).toBeNull();

    const requested: string[] = [];
    const jobs = await fetchBigEmployerJobs("microsoft", "https://apply.careers.microsoft.com/careers?query=software&location=Redmond%2C%20WA", {
      detailFetchLimit: 5,
      pauseMs: 0,
      fetchPage: async (url) => {
        requested.push(url);
        if (url.includes("position_details")) {
          return respond(JSON.stringify({ data: { jobDescription: "<b>Overview</b> Build backend services." } }));
        }
        return respond(
          JSON.stringify({ data: { count: 2, positions: [position(11, "Software Engineer"), position(12, "Principal Software Engineer")] } })
        );
      },
    });
    expect(jobs.map((job) => [job.id, job.description])).toEqual([
      ["11", "<b>Overview</b> Build backend services."],
      ["12", ""],
    ]);
    expect(requested[0]).toContain("domain=microsoft.com");
    expect(requested[0]).toContain("sort_by=timestamp");
    // One search page, and a detail request only for the role the title does not exclude.
    expect(requested.filter((url) => url.includes("position_details"))).toHaveLength(1);
    expect(requested).toHaveLength(2);
  });

  it("reads Starbucks through the same API, on its own host", async () => {
    expect(detectBigEmployer("https://apply.starbucks.com/careers?query=engineer")).toBe("starbucks");
    const requested: string[] = [];
    const jobs = await fetchBigEmployerJobs("starbucks", "https://apply.starbucks.com/careers?query=engineer&location=Seattle%2C%20WA", {
      detailFetchLimit: 0,
      pauseMs: 0,
      fetchPage: async (url) => {
        requested.push(url);
        return respond(JSON.stringify({ data: { count: 1, positions: [{ id: 21, name: "engineer I - Store Technology", department: null }] } }));
      },
    });
    expect(requested[0]).toContain("https://apply.starbucks.com/api/pcsx/search?");
    expect(requested[0]).toContain("domain=starbucks.com");
    // The added department lets the scorer treat "engineer I" as an engineering role.
    expect(jobs).toMatchObject([{ id: "21", url: "https://apply.starbucks.com/careers/job/21", department: ["Technology"] }]);
  });

  it("retries a throttled Microsoft request and gives up after repeated 429s", async () => {
    const url = "https://apply.careers.microsoft.com/careers?query=software";
    let calls = 0;
    const jobs = await fetchBigEmployerJobs("microsoft", url, {
      detailFetchLimit: 0,
      pauseMs: 0,
      throttleWaitMs: 0,
      fetchPage: async () => {
        calls += 1;
        return calls < 3 ? respond("Please try again later", 429) : respond(JSON.stringify({ data: { count: 0, positions: [] } }));
      },
    });
    expect(jobs).toEqual([]);
    expect(calls).toBe(3);

    await expect(
      fetchBigEmployerJobs("microsoft", url, {
        detailFetchLimit: 0,
        pauseMs: 0,
        throttleWaitMs: 0,
        fetchPage: async () => respond("Please try again later", 429),
      })
    ).rejects.toThrow(/429/);
  });
});
