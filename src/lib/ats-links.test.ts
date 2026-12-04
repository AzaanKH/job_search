import { describe, expect, it } from "vitest";
import { boardFromJobUrl, boardIdentity } from "./ats-links";

describe("reading a job link", () => {
  it("names the hosted board behind a posting link", () => {
    expect(boardFromJobUrl("https://job-boards.greenhouse.io/harborlabs/jobs/4012345")).toMatchObject({
      atsType: "greenhouse",
      sourceCompanyKey: "harborlabs",
      careersUrl: "https://job-boards.greenhouse.io/harborlabs",
      companyGuess: "Harborlabs",
    });
    expect(boardFromJobUrl("https://boards.greenhouse.io/embed/job_app?for=harborlabs&token=4012345")).toMatchObject({ sourceCompanyKey: "harborlabs" });
    expect(boardFromJobUrl("https://jobs.lever.co/pier-systems/5c1e-77aa/apply")).toMatchObject({ atsType: "lever", companyGuess: "Pier Systems" });
    expect(boardFromJobUrl("https://jobs.ashbyhq.com/quay/0b8e2f")).toMatchObject({ atsType: "ashby", careersUrl: "https://jobs.ashbyhq.com/quay" });
    expect(boardFromJobUrl("https://jobs.smartrecruiters.com/QuayWorks/744000")).toMatchObject({ atsType: "smartrecruiters", sourceCompanyKey: "quayworks" });
  });

  it("reads a Workday tenant and site past the locale", () => {
    expect(boardFromJobUrl("https://pier.wd5.myworkdayjobs.com/en-US/External_Careers/job/Seattle-WA/Engineer_R123")).toEqual({
      atsType: "workday",
      sourceCompanyKey: "pier",
      atsSlug: "External_Careers",
      careersUrl: "https://pier.wd5.myworkdayjobs.com/External_Careers",
      companyGuess: "Pier",
    });
  });

  it("recognizes boards synced by the custom adapters, and nothing else", () => {
    expect(boardFromJobUrl("https://ats.rippling.com/harbor-labs/jobs/abc")).toMatchObject({ atsType: "custom", careersUrl: "https://ats.rippling.com/harbor-labs" });
    expect(boardFromJobUrl("https://harbor.bamboohr.com/careers/42")).toMatchObject({ atsType: "custom", careersUrl: "https://harbor.bamboohr.com/careers" });
    expect(boardFromJobUrl("https://www.harborlabs.example/careers/engineer")).toBeNull();
    expect(boardFromJobUrl("not a link")).toBeNull();
    expect(boardFromJobUrl("https://job-boards.greenhouse.io/embed/job_app")).toBeNull();
  });

  it("compares boards however their company was entered", () => {
    const seeded = { atsType: "custom" as const, careersUrl: "https://ats.rippling.com/harbor-labs/jobs", sourceCompanyKey: "geekwire-1-harbor" };
    const pasted = boardFromJobUrl("https://ats.rippling.com/harbor-labs/jobs/abc")!;
    expect(boardIdentity(seeded)).toBe(boardIdentity(pasted));
    expect(boardIdentity({ atsType: "greenhouse", careersUrl: "https://harbor.example/careers", sourceCompanyKey: "harbor-old", atsSlug: "HarborLabs" })).toBe(
      boardIdentity(boardFromJobUrl("https://job-boards.greenhouse.io/harborlabs/jobs/1")!)
    );
  });
});
