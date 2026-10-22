import { describe, expect, it } from "vitest";
import { isSpecificJobUrl } from "./canonical-jobs";
import {
  atsKeyFromSource,
  atsKeyFromUrl,
  isPlausibleRequisition,
  normalizeApplicationUrl,
  normalizeEmployerKey,
  requisitionKey,
  sameRoleTitle,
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

describe("same-role titles", () => {
  // Pairs observed sharing one employer requisition id.
  it.each([
    ["Billing Manager", "Manager, Billing"],
    ["Senior Manager, Forward Deployed Engineering", "Senior Manager, Forward Deployed Engineering (UAE)"],
    ["Senior Majors Account Executive (IBM), New York", "Senior Majors Account Executive, New York"],
    ["Director, Enterprise - Retail & CPG", "Director, Enterprise - Retail & CPG, m/f/d"],
    ["Software Engineer - Backend", "Software Engineer, Backend"],
    ["Sr. Software Engineer", "Senior Software Engineer"],
  ])("%s ≈ %s", (left, right) => {
    expect(sameRoleTitle(left, right)).toBe(true);
  });

  it.each([
    ["Sr. AI Engineer - FDE (Forward Deployed Engineer) - U.S. Federal Sector", "AI Engineer – Forward Deployed Engineering (AI FDE), U.S. Public Sector (Federal Focus)"],
    ["Senior Software Engineer - Multi Cloud Efficiency", "Staff Software Engineer - Multi Cloud Efficiency"],
    ["Recruiter, Tech UR [12-month FTC]", "Sr. Recruiter, Tech [12-month FTC]"],
    ["Core Account Executive - Public Sector", "Enterprise Account Executive - Federal"],
    ["Software Engineer I", "Software Engineer II"],
    ["Candidate Experience Coordinator (6-month contract)", "Candidate Experience Admin (6-month contract)"],
    ["Senior Account Executive, Saudi Arabia - Startups", "Senior Account Executive, South Africa - Startups"],
  ])("%s ≠ %s", (left, right) => {
    expect(sameRoleTitle(left, right)).toBe(false);
  });
});
