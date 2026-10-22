import { describe, expect, it } from "vitest";
import { isSpecificJobUrl } from "./canonical-jobs";
import {
  atsKeyFromSource,
  atsKeyFromUrl,
  isPlausibleRequisition,
  normalizeApplicationUrl,
  normalizeEmployerKey,
  requisitionKey,
} from "./job-identity";

describe("application URL normalization", () => {
  it("drops tracking parameters but keeps role-identifying ones", () => {
    expect(
      normalizeApplicationUrl("https://www.Databricks.com/company/careers/open-positions/job?gh_jid=8638640002&utm_source=simplify&gh_src=abc")
    ).toBe("databricks.com/company/careers/open-positions/job?gh_jid=8638640002");
    expect(normalizeApplicationUrl("https://careers.example.com/view?jobId=42&ref=linkedin")).toBe(
      "careers.example.com/view?jobId=42"
    );
  });

  it("treats Lever/Ashby application sub-pages as the posting", () => {
    expect(normalizeApplicationUrl("https://jobs.ashbyhq.com/medraai/c2b13e20-4902-4980-a402-bae1d70abffa/application")).toBe(
      normalizeApplicationUrl("https://jobs.ashbyhq.com/medraai/c2b13e20-4902-4980-a402-bae1d70abffa")
    );
  });

  it("does not treat generic careers pages as specific postings", () => {
    expect(isSpecificJobUrl("acme.com/careers")).toBe(false);
    expect(isSpecificJobUrl("acme.com/jobs")).toBe(false);
    expect(isSpecificJobUrl("acme.com/careers/platform-new-grad")).toBe(true);
  });
});

describe("ATS identity keys", () => {
  it.each([
    ["https://boards.greenhouse.io/spacex/jobs/8542046002?gh_jid=8542046002", "greenhouse:8542046002"],
    ["https://databricks.com/company/careers/open-positions/job?gh_jid=8638640002", "greenhouse:8638640002"],
    ["https://jobs.lever.co/palantir/0a838e66-1ab0-4fc4-b4d3-4671c0352278/apply", "lever:0a838e66-1ab0-4fc4-b4d3-4671c0352278"],
    ["https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Senior-HPC-Architect_JR1999579", "workday:nvidia:jr1999579"],
    ["https://jobs.smartrecruiters.com/LinkedIn3/744000151480099-senior-security-engineer", "smartrecruiters:744000151480099"],
  ])("derives %s", (url, key) => {
    expect(atsKeyFromUrl(url)).toBe(key);
  });

  it("matches keys from stored ATS rows and aggregator URLs", () => {
    expect(
      atsKeyFromSource({ atsType: "greenhouse", externalJobId: "8542046002", url: "https://example.com" })
    ).toBe(atsKeyFromUrl("https://boards.greenhouse.io/spacex/jobs/8542046002"));
  });

  it("rejects placeholder requisitions", () => {
    expect(isPlausibleRequisition("0")).toBe(false);
    expect(isPlausibleRequisition("N/A")).toBe(false);
    expect(requisitionKey("doordash", "P-106340")).toBe("req:doordash:p-106340");
  });

  it("normalizes employer names", () => {
    expect(normalizeEmployerKey("Acme, Inc.")).toBe(normalizeEmployerKey("ACME"));
    expect(normalizeEmployerKey("Johnson & Johnson")).toBe("johnson and johnson");
  });
});
