import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const RESUME = `Jordan Lee
jordan@example.com | github.com/jordanlee

EXPERIENCE
Software Engineer Intern | Contoso | Seattle, WA  Jun 2025 - Sep 2025
• Built REST APIs in Go and PostgreSQL serving 2,000+ requests per second.
• Cut deployment time by 40% by moving CI/CD to GitHub Actions with Docker images.
• Wrote onboarding docs for the payments team.

PROJECTS
Raft KV Store | Go
• Implemented Raft leader election and log replication across 5 nodes.

EDUCATION
State University | B.S. Computer Science | Seattle, WA  May 2026
Coursework: Distributed Systems, Databases

SKILLS
Languages: Go, Python, SQL
Infrastructure: Docker, Kubernetes, AWS
`;

const JOB_DESCRIPTION = `Backend Engineer, New Grad

What you'll do
- Build services that power payments.

Requirements:
- Experience building REST APIs with Go or Python
- Familiarity with PostgreSQL and Kubernetes
- Experience with Rust and Kafka in production

Preferred qualifications
- Knowledge of distributed consensus such as Raft`;

describe("resume extraction, evidence, and suggestions", () => {
  let documents: typeof import("./resume-documents");
  let bank: typeof import("./evidence-bank");
  let variants: typeof import("./resume-variants");
  let suggestions: typeof import("./resume-suggestions");
  let validation: typeof import("./fact-validation");
  let store: typeof import("./job-store");
  let canonicalJobId: number;
  let documentId: number;

  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "job-search-resume-"));
    process.env.JOB_SEARCH_DB_PATH = path.join(dir, "test.sqlite");
    process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(dir, "missing.json");
    documents = await import("./resume-documents");
    bank = await import("./evidence-bank");
    variants = await import("./resume-variants");
    suggestions = await import("./resume-suggestions");
    validation = await import("./fact-validation");
    store = await import("./job-store");

    const company = store.getCompanyForSync(
      store.upsertCompany({
        company: "Payments Co",
        careersUrl: "https://payments.example.com/careers",
        atsType: "custom",
        sourceCompanyKey: "payments-co",
        priority: 1,
      }).id
    )!;
    store.storeCompanyJobs(
      company,
      [{
        externalJobId: "be-1",
        title: "Backend Engineer, New Grad",
        location: "Seattle, WA",
        url: "https://payments.example.com/jobs/1",
        description: JOB_DESCRIPTION,
        descriptionHash: "be-1",
        score: 20,
        scoreReasons: ["Backend/service engineering"],
      }],
      Date.now(),
      { feedComplete: false }
    );
    const { getDb } = await import("./db");
    canonicalJobId = (getDb().prepare("SELECT canonical_job_id AS id FROM monitored_jobs WHERE external_job_id = 'be-1'").get() as { id: number }).id;
  });

  it("retains the original file, hash, text, and section references", async () => {
    const document = await documents.ingestResumeFile(Buffer.from(RESUME), "resume.txt");
    documentId = document.id;
    expect(document.status).toBe("extracted");
    expect(fs.readFileSync(document.storagePath, "utf8")).toBe(RESUME);
    expect(document.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(document.sections.map((section) => section.kind)).toEqual(["header", "experience", "projects", "education", "skills"]);
    const again = await documents.ingestResumeFile(Buffer.from(RESUME), "copy.txt");
    expect(again.id).toBe(document.id);
  });

  it("makes failed and scanned extractions visible", async () => {
    const broken = await documents.ingestResumeFile(Buffer.from("not really a pdf"), "broken.pdf");
    expect(broken.status).toBe("failed");
    expect(broken.error).toMatch(/PDF header/);
    const blankPdf = Buffer.from(
      "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF"
    );
    const scan = await documents.ingestResumeFile(blankPdf, "scan.pdf");
    expect(scan.status).toBe("needs_ocr");
    expect(() => documents.reviewResumeDocument(scan.id, "approved")).toThrow(/needs OCR/);
    const unsupported = await documents.ingestResumeFile(Buffer.from("x"), "resume.pages");
    expect(unsupported.status).toBe("failed");
  }, 30_000);

  it("requires the extracted text to be reviewed before evidence", async () => {
    await expect(documents.proposeDocumentEvidence(documentId)).rejects.toThrow(/approve the extracted text/i);
    documents.reviewResumeDocument(documentId, "approved");
    const result = await documents.proposeDocumentEvidence(documentId);
    expect(result.inserted).toBeGreaterThan(10);
    // Idempotent.
    expect((await documents.proposeDocumentEvidence(documentId)).inserted).toBe(0);

    const evidence = bank.listEvidence({ documentId });
    const experience = evidence.find((record) => record.kind === "experience")!;
    expect(experience.fields).toMatchObject({ title: "Software Engineer Intern", employer: "Contoso", startDate: "2025-06", endDate: "2025-09" });
    const bullet = evidence.find((record) => record.statement.startsWith("Cut deployment time"))!;
    expect(bullet).toMatchObject({ kind: "accomplishment", parentKey: experience.evidenceKey, section: "EXPERIENCE" });
    expect(bullet.fields.metrics).toContain("40%");
    expect(bullet.fields.technologies).toEqual(expect.arrayContaining(["CI/CD", "GitHub Actions", "Docker"]));
    for (const record of evidence) bank.reviewEvidence(record.id, "approved");
  });

  it("cites approved evidence and turns unsupported requirements into gaps", async () => {
    const result = await suggestions.buildSuggestions(canonicalJobId);
    const rest = result.requirements.find((match) => match.requirement.text.includes("REST APIs"))!;
    expect(rest.status).toBe("supported");
    expect(rest.evidence[0].statement).toContain("Built REST APIs in Go");
    const rust = result.requirements.find((match) => match.requirement.text.includes("Rust"))!;
    expect(rust.missingTechnologies).toEqual(expect.arrayContaining(["Rust", "Kafka"]));
    expect(result.gaps.map((gap) => gap.requirement)).toContain("Experience with Rust and Kafka in production");

    // Every bullet in the draft cites evidence, and the draft validates.
    const bullets = result.draft.sections.flatMap((section) => (section.entries ?? []).flatMap((entry) => entry.bullets));
    expect(bullets.length).toBeGreaterThan(0);
    expect(bullets.every((bullet) => bullet.citations.length > 0)).toBe(true);
    expect(result.validation.claims.filter((claim) => claim.issues.length)).toEqual([]);
    // Relevant bullets come first; the docs bullet is not selected over them.
    expect(result.bullets[0].original).toMatch(/REST APIs|Raft/);
  });

  it("flags unsupported technologies, metrics, dates, and employers", () => {
    const evidence = bank.getApprovedEvidence();
    const report = validation.validateResumeText(
      [
        "Jordan Lee",
        "Staff Engineer | Initech | Austin, TX  Jan 2020 - Present",
        "• Built REST APIs in Rust and Kafka serving 9,000+ requests per second.",
        "• Cut deployment time by 40% by moving CI/CD to GitHub Actions with Docker images.",
      ].join("\n"),
      evidence
    );
    const types = report.claims.flatMap((claim) => claim.issues.map((issue) => `${issue.type}:${issue.value}`));
    expect(types).toEqual(
      expect.arrayContaining([
        "unsupported_technology:Rust",
        "unsupported_technology:Kafka",
        "unsupported_metric:9000+",
        "unsupported_date:2020-01",
        expect.stringMatching(/^unsupported_entry:/),
      ])
    );
    const supported = report.claims.find((claim) => claim.text.startsWith("Cut deployment"))!;
    expect(supported.issues).toEqual([]);
    expect(supported.citations.length).toBeGreaterThan(0);
    expect(report.disclaimer).toMatch(/does not independently prove/);
  });

  it("preserves the facts a variant was created from", async () => {
    const variant = await variants.createResumeVariant(canonicalJobId);
    expect(variant.validation.issueCount).toBe(0);
    const cited = variant.factsSnapshot.find((record) => record.statement.startsWith("Built REST APIs"))!;
    expect(cited).toBeDefined();

    bank.reviseEvidence(cited.id, { statement: "Built REST APIs in Go and PostgreSQL." });
    const reloaded = variants.getResumeVariant(variant.id)!;
    expect(reloaded.factsSnapshot.find((record) => record.evidenceKey === cited.evidenceKey)?.statement).toBe(cited.statement);
    expect(bank.listEvidence({ includeHistory: true }).filter((record) => record.evidenceKey === cited.evidenceKey).map((record) => record.reviewStatus)).toEqual(["superseded", "approved"]);
  });

  it("detects missing and reordered content after export", async () => {
    const variant = variants.listResumeVariants(canonicalJobId)[0];
    const text = suggestions.variantToText(variant.content);
    expect(variants.checkExport(variant, text, 0, "extracted").passed).toBe(true);

    const lines = text.split("\n");
    const bulletIndexes = lines.map((line, index) => (line.startsWith("•") ? index : -1)).filter((index) => index >= 0);
    const dropped = lines.filter((_, index) => index !== bulletIndexes[0]).join("\n");
    expect(variants.checkExport(variant, dropped, 0, "extracted").missing).toHaveLength(1);

    const swapped = [...lines];
    [swapped[bulletIndexes[0]], swapped[bulletIndexes[1]]] = [swapped[bulletIndexes[1]], swapped[bulletIndexes[0]]];
    expect(variants.checkExport(variant, swapped.join("\n"), 0, "extracted").outOfOrder.length).toBeGreaterThan(0);
  });
});
