import { describe, expect, it } from "vitest";
import { DEFAULT_CANDIDATE_PROFILE, normalizeCandidateProfile, profileFromApplicationSeed } from "./candidate-profile";
import { detectRoleType, evaluateEligibility } from "./eligibility";
import { normalizeLocation } from "./locations";

const student = normalizeCandidateProfile({
  ...DEFAULT_CANDIDATE_PROFILE,
  workAuthorization: { usCitizen: true, authorizedCountries: ["US"], requiresSponsorship: false, hasSecurityClearance: false },
  education: { enrollmentStatus: "enrolled", degreeLevel: "bachelors", graduationDate: "2027-12", returningToSchool: true },
  internship: { availableTerms: ["Summer 2027"] },
  experience: { professionalYears: 1 },
});

describe("location normalization", () => {
  it.each([
    ["US-WA-Bellevue", "US", "WA"],
    ["IN - Bengaluru, India", "IN", undefined],
    ["Toronto, ON, Canada", "CA", "ON"],
    ["Remote in USA", "US", undefined],
    ["Washington, DC", "US", "DC"],
    ["NYC", "US", "NY"],
  ])("%s", (raw, country, region) => {
    const location = normalizeLocation(raw);
    expect(location.country).toBe(country);
    expect(location.region).toBe(region);
  });

  it("marks placeholder location counts unresolved", () => {
    expect(normalizeLocation("13 Locations").unresolved).toBe(true);
  });
});

describe("hard eligibility", () => {
  it("accepts an internship that matches enrollment, term, and location", () => {
    const result = evaluateEligibility(
      {
        title: "Software Engineer Intern - Summer 2027",
        description: "Must be currently enrolled in a bachelor's program and returning to school after the internship.",
        locations: ["Seattle, WA"],
      },
      student
    );
    expect(result.status).toBe("eligible");
    expect(result.roleType).toBe("internship");
    expect(result.seasons).toEqual(["Summer 2027"]);
  });

  it("a strong match cannot override an explicit incompatibility", () => {
    const result = evaluateEligibility(
      {
        title: "Backend Software Engineer, New Grad",
        description: "Distributed systems in Go. Requires 5+ years of experience building backend systems.",
        locations: ["London, UK"],
      },
      student
    );
    expect(result.status).toBe("ineligible");
    expect(result.findings.map((finding) => finding.rule)).toEqual(expect.arrayContaining(["location", "experience"]));
    expect(result.findings.find((finding) => finding.rule === "experience")?.evidence).toMatch(/5\+ years/);
  });

  it.each([
    ["4+ years of software, backend, applied AI, or product-engineering experience.", 4],
    ["5+ years in a quantitative role in ambiguous environments.", 5],
    ["3-5 years of professional experience with distributed systems.", 3],
    ["Five plus years? No: 6 plus years of industry experience required.", 6],
  ])("reads the experience requirement in %j", (description, years) => {
    const result = evaluateEligibility(
      { title: "Software Engineer", description, locations: ["Seattle, WA"] },
      student
    );
    expect(result.findings.find((finding) => finding.rule === "experience")?.reason).toContain(`${years}+ years`);
  });

  it.each([
    ["Open to students graduating between December 2027 and June 2028.", "eligible"],
    ["Expected graduation in 2027.", "eligible"],
    ["Graduating in 2029 or 2030.", "ineligible"],
  ])("matches a flexible graduation range against %j", (description, status) => {
    const flexible = {
      ...student,
      education: { ...student.education, graduationDate: "2027-05", latestGraduationDate: "2028-05" },
    };
    const result = evaluateEligibility(
      { title: "Software Engineering Intern", description, locations: ["Seattle, WA"], seasons: ["Summer 2027"] },
      flexible
    );
    expect(result.findings.find((finding) => finding.rule === "graduation")?.status).toBe(status);
  });

  it("accepts an unstated term only when the candidate is available in every season", () => {
    const posting = { title: "Software Engineering Intern", description: "Build APIs.", locations: ["Seattle, WA"] };
    const term = (terms: string[]) =>
      evaluateEligibility(posting, { ...student, internship: { availableTerms: terms } }).findings.find(
        (finding) => finding.rule === "term"
      )?.status;
    expect(term(["Summer 2027"])).toBe("unknown");
    expect(term(["Winter 2027", "Spring 2027", "Summer 2027", "Fall 2027"])).toBe("eligible");
  });

  it("ignores preferred experience", () => {
    const result = evaluateEligibility(
      { title: "Software Engineer", description: "Preferred: 5+ years of experience with Kubernetes.", locations: ["Seattle, WA"] },
      student
    );
    expect(result.findings.find((finding) => finding.rule === "experience")).toBeUndefined();
  });

  it("keeps missing requirements visibly uncertain", () => {
    const unknownProfile = profileFromApplicationSeed({ identity: { country: "United States" } });
    const result = evaluateEligibility(
      { title: "Software Engineering Intern", description: "Build APIs.", locations: ["Remote"] },
      unknownProfile
    );
    expect(result.status).toBe("unknown");
    const rules = result.findings.filter((finding) => finding.status === "unknown").map((finding) => finding.rule);
    expect(rules).toEqual(expect.arrayContaining(["location", "enrollment", "term"]));
  });

  it("rejects a term outside availability and graduation windows", () => {
    const result = evaluateEligibility(
      {
        title: "Software Engineering Intern (Fall 2026)",
        description: "Open to students graduating between December 2028 and June 2029.",
        locations: ["Austin, TX"],
      },
      student
    );
    expect(result.status).toBe("ineligible");
    expect(result.findings.filter((finding) => finding.status === "ineligible").map((finding) => finding.rule)).toEqual(
      expect.arrayContaining(["term", "graduation"])
    );
  });

  it("checks citizenship, clearance, and sponsorship against the profile", () => {
    const result = evaluateEligibility(
      {
        title: "Software Engineer I",
        description: "U.S. citizenship is required. Must have an active Secret clearance. We do not offer visa sponsorship.",
        locations: ["Reston, VA"],
      },
      student
    );
    const byRule = Object.fromEntries(result.findings.map((finding) => [finding.rule, finding.status]));
    expect(byRule).toMatchObject({ citizenship: "eligible", clearance: "ineligible", sponsorship: "eligible" });
  });

  it("uses Simplify degree hints for internships", () => {
    const result = evaluateEligibility(
      {
        title: "Research Intern",
        locations: ["Seattle, WA"],
        seasons: ["Summer 2027"],
        sourceHints: { degrees: ["PhD"] },
      },
      student
    );
    expect(result.findings.find((finding) => finding.rule === "degree")?.status).toBe("ineligible");
  });

  it("seeds from the existing application profile", () => {
    const profile = profileFromApplicationSeed({
      identity: { city: "Bellevue", state: "WA", country: "United States" },
      eligibility: { usCitizen: true, authorizedToWorkInUs: true, requiresCurrentSponsorship: false, requiresFutureSponsorship: false },
      availability: { willingToRelocate: true, workModes: ["remote", "onsite"] },
      targeting: { professionalExperienceYears: 1 },
    });
    expect(profile.location.allowedCountries).toEqual(["US"]);
    expect(profile.location.preferredRegions).toEqual(["WA"]);
    expect(profile.workAuthorization.requiresSponsorship).toBe(false);
    expect(profile.education.enrollmentStatus).toBe("unknown");
  });
});

describe("detectRoleType", () => {
  it.each([
    ["2027 Summer IT & Software Internships", "internship"],
    ["Software Engineering Intern", "internship"],
    ["Apprenticeships in Software Development", "internship"],
    ["Software Engineer Co-op", "co_op"],
    ["Software Engineer I", "full_time"],
  ])("%s → %s", (title, roleType) => {
    expect(detectRoleType(title)).toBe(roleType);
  });
});
