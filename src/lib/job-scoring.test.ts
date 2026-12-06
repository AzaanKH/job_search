import { describe, expect, it } from "vitest";
import { RECOMMENDATION_SCORE_THRESHOLD, employerExclusion, scoreJob, titleLevel } from "./job-scoring";

describe("scoreJob", () => {
  it("recommends an early-career Seattle backend role", () => {
    const result = scoreJob(
      "Software Engineer I, Backend",
      ["Seattle, WA"],
      ["Engineering"],
      "Build APIs and distributed services using Go, Postgres, and AWS. New graduates welcome."
    );
    expect(result.excludedReason).toBeUndefined();
    expect(result.score).toBeGreaterThanOrEqual(RECOMMENDATION_SCORE_THRESHOLD);
  });

  it.each([
    ["Senior Software Engineer", "Seniority level excluded"],
    ["Solutions Engineer", "Customer-facing technical role excluded"],
  ])("excludes %s", (title, reason) => {
    expect(scoreJob(title, ["Seattle, WA"], ["Engineering"], "Backend APIs").excludedReason).toBe(reason);
  });

  it("scores internships as early-career fits; eligibility decides whether they apply", () => {
    const result = scoreJob("Software Engineering Intern", ["Seattle, WA"], ["Engineering"], "Backend APIs in Go");
    expect(result.excludedReason).toBeUndefined();
    expect(result.reasons).toContain("Internship role");
  });

  it("treats a plural internships posting as an internship", () => {
    const result = scoreJob("2027 Summer IT & Software Internships", ["Renton, Washington, United States"], [], "Cloud platform and web services");
    expect(result.reasons).toContain("Internship role");
    expect(result.score).toBeGreaterThanOrEqual(RECOMMENDATION_SCORE_THRESHOLD);
  });

  it("leaves experience requirements to eligibility", () => {
    const result = scoreJob(
      "Software Engineer",
      ["Remote US"],
      ["Engineering"],
      "Requires 3+ years of professional software development experience"
    );
    expect(result.excludedReason).toBeUndefined();
  });

  it.each([
    "Summer 2027 AI Engineering Internship",
    "Machine Learning Intern (Masters) - Summer 2027",
    "ML Engineer Intern",
  ])("recognizes technical AI/ML titles without department metadata: %s", (title) => {
    const result = scoreJob(
      title,
      ["Bellevue, WA"],
      [],
      "Build backend APIs and developer tools in Python with automated testing and cloud infrastructure."
    );
    expect(result.excludedReason).toBeUndefined();
    expect(result.score).toBeGreaterThanOrEqual(RECOMMENDATION_SCORE_THRESHOLD);
  });

  it.each(["AI Trainer", "AI Marketing Intern", "Machine Learning Recruiter"])(
    "keeps non-engineering AI roles excluded: %s",
    (title) => {
      expect(scoreJob(title, ["Seattle, WA"], [], "Work with AI tools").excludedReason).toBeDefined();
    }
  );

  it.each([
    "Quantitative Developer Intern",
    "Quant Developer / Quant Research Intern",
    "Quantitative Strategy Developer Intern",
    "Research Engineer Intern - Monetization Technology",
    "LLM Post-training Engineer Intern - Research & Product",
  ])("lets software-heavy internships through without a software keyword: %s", (title) => {
    expect(scoreJob(title, ["New York, NY"], [], "Write C++ and Python").excludedReason).toBeUndefined();
  });

  it("scores a quant developer internship over the threshold from a trading-style description", () => {
    const result = scoreJob("Quantitative Developer Intern", ["New York, NY"], [], "Low-latency trading systems in C++ and Python");
    expect(result.reasons).toContain("Quant/research engineering track");
    expect(result.score).toBeGreaterThanOrEqual(RECOMMENDATION_SCORE_THRESHOLD);
  });

  it.each(["Quantitative Developer", "Research Engineer", "AI Product Intern", "FPGA Engineer Intern"])(
    "keeps the gate for non-intern quant/research titles and unrelated interns: %s",
    (title) => {
      expect(scoreJob(title, ["New York, NY"], [], "Write C++ and Python").excludedReason).toBe("Non-engineering role");
    }
  );

  it.each([
    ".NET Developer",
    "C# Developer",
    "Junior Developer",
    "Application Developer I",
    "Web Developer",
    "Azure Developer",
    "Integration Developer",
    "Programmer Analyst",
    "Programmer/Analyst I",
    "Frontend Engineer",
    "Product Engineer",
    "Mobile Engineer",
    "Data Engineer I",
    "Automation Engineer",
  ])("lets developer and software-surface engineer titles through: %s", (title) => {
    expect(scoreJob(title, ["Seattle, WA"], [], "Build web APIs").excludedReason).toBeUndefined();
  });

  it("scores an entry-level .NET developer posting over the threshold", () => {
    const result = scoreJob(
      "Application Developer I",
      ["Bellevue, WA"],
      [],
      "Build internal web APIs and services in C# and .NET on Azure with SQL Server."
    );
    expect(result.reasons).toEqual(expect.arrayContaining(["Early-career level", "Relevant technical stack"]));
    expect(result.score).toBeGreaterThanOrEqual(RECOMMENDATION_SCORE_THRESHOLD);
  });

  it.each([
    ["Structures Engineer", "Non-engineering role"],
    ["Propulsion Engineer I", "Non-engineering role"],
    ["Mechanical Engineer", "Non-engineering role"],
    ["Business Developer", "Non-target function excluded"],
    ["CNC Programmer", "Non-target function excluded"],
    ["Systems Analyst", "Non-target function excluded"],
    ["Senior .NET Developer", "Seniority level excluded"],
    ["Developer II", "Mid/senior level excluded"],
  ])("keeps hardware, non-software and experienced titles out: %s", (title, reason) => {
    expect(scoreJob(title, ["Seattle, WA"], [], "Build web APIs").excludedReason).toBe(reason);
  });

  it("still excludes senior AI engineering roles", () => {
    expect(scoreJob("Senior AI Engineer", ["Seattle, WA"], [], "Python backend services").excludedReason).toBe(
      "Seniority level excluded"
    );
  });

  it("does not treat Software Engineer II as Engineer I", () => {
    const result = scoreJob("Software Engineer II", ["Remote US"], ["Engineering"], "Build services in Java");
    expect(result.reasons).not.toContain("Early-career level");
    expect(result.excludedReason).toBe("Mid/senior level excluded");
  });

  it.each([
    "Software Development Engineer III",
    "Software Development Engineer III, Media Solutions",
    "Engineer III, Cloud Native - AI Detection and Response (AIDR) (Hybrid)",
    "Software Engineer 3, Atlas Clusters Platform",
    "Software Development Engineer 4",
    "Software Architect",
  ])("excludes numbered mid/senior level %s", (title) => {
    expect(scoreJob(title, ["Seattle, WA"], ["Engineering"], "Backend APIs").excludedReason).toBe(
      "Mid/senior level excluded"
    );
  });
});

describe("titleLevel", () => {
  it.each([
    ["Software Engineer", null],
    ["Software Engineer I, Backend", 1],
    ["Robotics Software Engineer I/II", 1],
    ["Software Dev Engineer II, AWS QuickSight", 2],
    ["Software Engineer 2", 2],
    ["SDE III - Payments", 3],
    ["Software Engineer, AI Platform", null],
    ["Software Engineer in Test", null],
  ])("%s → %s", (title, level) => {
    expect(titleLevel(title)).toBe(level);
  });
});

describe("employerExclusion", () => {
  it.each([
    ["palantir", "Software Engineer, New Grad", "Employer blocked"],
    ["amazon", "Software Development Engineer, AWS Identity", "No early-career signal for this employer"],
    ["amazon", "Software Development Engineer, International Emerging Stores", "No early-career signal for this employer"],
    ["amazon", "Software Development Engineer Intern - Summer 2027 (USA)", undefined],
    ["amazon", "Software Development Engineer, Amazon Leo, Early Career - 2026", undefined],
    ["amazon", "Front-End Engineer – 2026 (US)", undefined],
    ["anduril", "Software Engineer, New Grad", "Defense employer"],
    ["anduril industries", "Software Engineer Intern", "Defense employer"],
    ["general dynamics mission systems", "Software Engineer", "Defense employer"],
    ["rtx", "Software Engineer I", "Defense employer"],
    ["rtxyz", "Software Engineer", undefined],
    ["integrate", "Backend Engineer", "Defense employer"],
    ["integrate io", "Backend Engineer", undefined],
    ["northslope", "Deployment Strategist", "Defense employer"],
    ["stripe", "Software Engineer", undefined],
    ["accenture federal services", "Software Engineer", "Staffing or consulting employer"],
    ["teksystems", "Software Developer", "Staffing or consulting employer"],
    ["ernst and young", "Technology Consultant", "Staffing or consulting employer"],
    ["ey", "Software Engineer", "Staffing or consulting employer"],
    ["eyeline studios", "Software Engineer", undefined],
    ["tata consultancy services", "Software Engineer", "Staffing or consulting employer"],
    ["north star staffing solutions", "Software Engineer", "Staffing or consulting employer"],
    ["morning consult", "Software Engineer", undefined],
    ["ziprecruiter", "Software Engineer", undefined],
    [null, "Software Engineer", undefined],
  ])("%s: %s → %s", (employerKey, title, reason) => {
    expect(employerExclusion(employerKey, title)).toBe(reason);
  });
});

describe("Seattle-area location boost", () => {
  it.each([["Kirkland, WA"], ["US-WA-Bothell"], ["Bellevue, Washington"]])("boosts %s", (location) => {
    expect(scoreJob("Software Engineer", [location], [], "").reasons).toContain("Seattle-area location");
  });

  it("does not boost Bellevue, Nebraska", () => {
    expect(scoreJob("Software Engineer", ["Bellevue, NE"], [], "").reasons).not.toContain("Seattle-area location");
  });
});
