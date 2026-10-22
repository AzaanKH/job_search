import { describe, expect, it } from "vitest";
import { proposeEvidenceFromDocument, proposeEvidenceFromJobbieFacts } from "./evidence-bank";
import { mergeWrappedLines, splitSections, type ExtractedLine } from "./resume-extraction";
import { extractRequirements, relevantKeywords } from "./resume-suggestions";

// x positions as pdfjs reports them for a typical one-column resume:
// headings at 47, bullet glyphs at 62, wrapped bullet text at 71.
const line = (text: string, x: number): ExtractedLine => ({ text, page: 1, x });
const RAW: ExtractedLine[] = [
  line("Jordan Example", 223),
  line("Education", 36),
  line("Lakeside State University  Springfield, IL", 47),
  line("Master of Science in Data Science  Expected 2026", 47),
  line("Northfield College  Portland, OR", 47),
  line("Bachelor of Science in Computer Science  May 2022", 47),
  line("Experience", 36),
  line("Software Engineer Intern — Contract  March 2023 – August 2023", 47),
  line("Acme Cloud  Denver, CO", 47),
  line("• Implemented REST API integrations and 2 layers of production observability using structured logging and", 62),
  line("Application Insights telemetry to improve monitoring and troubleshooting", 71),
  line("Projects", 36),
  line("Recipe Planner Assistant | React, Chrome Extension, Python, SSE, Spoonacular API", 47),
  line("• Built a live recipe-planning assistant combining 3 data sources: pantry events, nutrition rankings, and historical", 62),
  line("Grocery data across a React application and Chrome side panel", 71),
  line("Grocery Price Prediction Platform | React, Python, Flask, PostgreSQL, XGBoost", 47),
  line("Technical Skills", 36),
  line("Cloud/Infrastructure: Azure Functions, Service Bus, Application Insights, Docker, Kubernetes, Git, CI/CD", 47),
  line("Databases/Tools: PostgreSQL, SQLite, Redis, MongoDB", 47),
];

describe("resume parsing", () => {
  const lines = mergeWrappedLines(RAW);
  const evidence = proposeEvidenceFromDocument(1, lines, splitSections(lines));

  it("joins wrapped bullets by hanging indent, even when they start upper case", () => {
    expect(lines.map((entry) => entry.text)).toContain(
      "• Implemented REST API integrations and 2 layers of production observability using structured logging and Application Insights telemetry to improve monitoring and troubleshooting"
    );
    expect(lines.some((entry) => entry.text.startsWith("Grocery data across"))).toBe(false);
    expect(lines.some((entry) => entry.text.startsWith("Grocery Price Prediction Platform"))).toBe(true);
  });

  it("keeps labeled skills groups on their own lines", () => {
    const skills = evidence.filter((record) => record.kind === "skill");
    expect(skills.find((record) => record.statement === "PostgreSQL")?.fields.category).toBe("Databases/Tools");
    expect(skills.some((record) => record.statement.includes(":"))).toBe(false);
  });

  it("reads two-line education and role headings as one entry", () => {
    const education = evidence.filter((record) => record.kind === "education");
    expect(education.map((record) => [record.fields.institution, record.fields.degree, record.fields.location])).toEqual([
      ["Lakeside State University", "Master of Science in Data Science", "Springfield, IL"],
      ["Northfield College", "Bachelor of Science in Computer Science", "Portland, OR"],
    ]);
    expect(evidence.some((record) => record.kind === "accomplishment" && record.statement.startsWith("Northfield College"))).toBe(false);

    const [role] = evidence.filter((record) => record.kind === "experience");
    expect(role.fields).toMatchObject({ title: "Software Engineer Intern — Contract", employer: "Acme Cloud", location: "Denver, CO" });
    expect(role.statement).toBe("Software Engineer Intern — Contract | Acme Cloud | Denver, CO  March 2023 – August 2023");
    const bullet = evidence.find((record) => record.statement.startsWith("Implemented REST API"));
    expect(bullet?.parentKey).toBe(role.evidenceKey);
  });

  it("keys evidence by content so re-extraction cannot collide", () => {
    expect(evidence.every((record) => /#[0-9a-f]{8}$/.test(record.evidenceKey))).toBe(true);
    expect(new Set(evidence.map((record) => record.evidenceKey)).size).toBe(evidence.length);
  });

  it("drops Jobbie skill fragments and near-duplicates", () => {
    const proposals = proposeEvidenceFromJobbieFacts(
      1,
      "Lakeside State University  Springfield, IL\nService Bus, Model Context Protocol",
      {
        facts: [
          { type: "skill", value: "Frameworks:" },
          { type: "skill", value: "Service" },
          { type: "skill", value: "Protocol" },
          { type: "skill", value: "Kubernetes" },
          { type: "education", value: "Lakeside State University Springfield, IL" },
        ],
      },
      new Set(["Lakeside State University  Springfield, IL", "Service Bus", "Model Context Protocol"])
    );
    expect(proposals.map((proposal) => proposal.statement)).toEqual(["Kubernetes"]);
  });
});

const TAILSCALE = `Thank you for considering Tailscale. If this job description resonates with you, please apply.

 About the Role

 Improve observability through metrics, alerting, logging and telemetry integration

 Key Responsibilities

 Work as part of a team of engineers to design, build, test, and document core software components.

 What We Are Looking For

 Experience with CI/CD, secrets management, infrastructure as code, and observability

 Experience with operating Kubernetes in production is a strong plus

 Most of the non-front-end portions of the system are developed in the Go programming language. Experience with Go is a plus.

 Excellent written and verbal communication skills

 As a company, we strive to maintain fair and equitable compensation practices within our team across all roles and all levels.
 US Pay Range
 $181,000 &mdash; $226,000 USD

 What We Offer

 A competitive total compensation package.`;

describe("posting requirements", () => {
  const requirements = extractRequirements(TAILSCALE);

  it("reads the qualifications section and stops at pay and benefits", () => {
    expect(requirements.map((requirement) => [requirement.text.slice(0, 30), requirement.importance])).toEqual([
      ["Experience with CI/CD, secrets", "required"],
      ["Experience with operating Kube", "preferred"],
      ["Most of the non-front-end port", "preferred"],
      ["Excellent written and verbal c", "required"],
    ]);
  });

  it("filters boilerplate out of ATS keyword gaps", () => {
    expect(relevantKeywords(["thank", "please", "apply.", "marginalized", "Kubernetes", "observability", "secrets"], requirements)).toEqual([
      "Kubernetes",
      "observability",
      "secrets",
    ]);
  });
});
