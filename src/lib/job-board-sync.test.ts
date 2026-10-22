import { describe, expect, it } from "vitest";
import { detectCustomProvider, extractJsonLdJobPostings, workdayPostedAt } from "./job-board-sync";

describe("custom provider discovery", () => {
  it.each([
    ["https://acme.recruitee.com/", "recruitee"],
    ["https://apply.workable.com/acme/", "workable"],
    ["https://jobs.teamtailor.com/acme", "teamtailor"],
    ["https://acme.bamboohr.com/careers", "bamboohr"],
    ["https://jobs.example.com/", "generic"],
  ])("detects %s", (url, provider) => {
    expect(detectCustomProvider(url)).toBe(provider);
  });

  it("extracts JobPosting JSON-LD from a graph", () => {
    const html = `<script type="application/ld+json">{"@graph":[{"@type":"Organization","name":"Acme"},{"@type":"JobPosting","title":"Software Engineer","url":"https://example.com/jobs/1"}]}</script>`;
    expect(extractJsonLdJobPostings(html)).toEqual([
      expect.objectContaining({ title: "Software Engineer", url: "https://example.com/jobs/1" }),
    ]);
  });
});

describe("Workday posted dates", () => {
  const now = Date.parse("2026-10-21T12:00:00Z");
  it.each([
    ["Posted Today", "2026-10-21T12:00:00.000Z"],
    ["Posted Yesterday", "2026-10-20T12:00:00.000Z"],
    ["Posted 3 Days Ago", "2026-10-18T12:00:00.000Z"],
    ["Posted 30+ Days Ago", "2026-09-21T12:00:00.000Z"],
    ["2026-07-08", "2026-07-08"],
    ["", undefined],
    ["Recently", undefined],
  ])("%j → %s", (value, expected) => {
    expect(workdayPostedAt(value, now)).toBe(expected);
  });
});
