// Resume variants: a frozen selection of approved evidence for one job,
// rendered to PDF and re-extracted to confirm the export says what the
// variant says, in the same order.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getDb } from "@/lib/db";
import { collapse, getApprovedEvidence, type EvidenceRecord } from "@/lib/evidence-bank";
import { contentTokens, validateResumeText, type ValidationReport } from "@/lib/fact-validation";
import { ingestResumeFile, resumeStorageDir } from "@/lib/resume-documents";
import {
  buildSuggestions,
  composeVariant,
  extractRequirements,
  matchRequirements,
  rankBullets,
  variantClaims,
  variantToText,
  type SuggestionResult,
  type VariantContent,
} from "@/lib/resume-suggestions";

export type ExportCheck = {
  documentId: number;
  extractionStatus: string;
  missing: string[];
  outOfOrder: Array<{ claim: string; expectedAfter: string }>;
  validation: ValidationReport;
  passed: boolean;
};

export type ResumeVariant = {
  id: number;
  createdAt: number;
  canonicalJobId?: number;
  name: string;
  content: VariantContent;
  factsSnapshot: EvidenceRecord[];
  coverage: SuggestionResult["coverage"] & { gaps: number };
  validation: ValidationReport;
  exportPath?: string;
  exportCheck?: ExportCheck;
  exportedAt?: number;
};

/**
 * Creates a variant from the current suggestions, optionally restricted to
 * the bullets the user kept. The cited evidence versions are copied into the
 * variant so later edits to the evidence bank never change what it claimed.
 */
export async function createResumeVariant(
  canonicalJobId: number,
  options: { selectedBulletKeys?: string[]; name?: string } = {}
) {
  const suggestions = await buildSuggestions(canonicalJobId);
  const evidence = getApprovedEvidence();
  let content = suggestions.draft;
  if (options.selectedBulletKeys?.length) {
    const database = getDb();
    const job = database
      .prepare(
        `SELECT COALESCE(r.description, j.description_snippet, '') AS description
         FROM canonical_jobs c LEFT JOIN job_recommendations r ON r.canonical_job_id = c.id
         LEFT JOIN monitored_jobs j ON j.id = c.primary_source_job_id WHERE c.id = ?`
      )
      .get(canonicalJobId) as { description: string };
    const requirements = extractRequirements(job.description);
    content = composeVariant(evidence, rankBullets(matchRequirements(requirements, evidence), evidence, job.description), requirements, {
      maxBulletsPerEntry: 6,
      maxProjects: 6,
      selectedKeys: new Set(options.selectedBulletKeys),
    });
  }

  const cited = new Map<string, EvidenceRecord>();
  const byKey = new Map(evidence.map((record) => [`${record.evidenceKey}@${record.version}`, record]));
  const collect = (citations: Array<{ evidenceKey: string; version: number }>) => {
    for (const citation of citations) {
      const record = byKey.get(`${citation.evidenceKey}@${citation.version}`);
      if (record) cited.set(`${record.evidenceKey}@${record.version}`, record);
    }
  };
  if (content.summary) collect(content.summary.citations);
  for (const section of content.sections) {
    for (const entry of section.entries ?? []) {
      if (entry.evidence) collect([entry.evidence]);
      for (const bullet of entry.bullets) collect(bullet.citations);
      for (const line of entry.lines ?? []) collect(line.citations);
    }
    for (const line of section.lines ?? []) collect(line.citations);
  }
  for (const record of evidence.filter((item) => item.kind === "identity")) cited.set(`${record.evidenceKey}@${record.version}`, record);

  const snapshot = [...cited.values()];
  const validation = validateResumeText(variantToText(content), snapshot);
  const name = options.name?.trim() || `${suggestions.job.employer} - ${suggestions.job.title}`.slice(0, 140);
  const result = getDb()
    .prepare(
      `INSERT INTO resume_variants (
         created_at, canonical_job_id, name, content_json, facts_snapshot_json, coverage_json, validation_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      Date.now(),
      canonicalJobId,
      name,
      JSON.stringify(content),
      JSON.stringify(snapshot),
      JSON.stringify(suggestions.coverage),
      JSON.stringify(validation)
    );
  return getResumeVariant(Number(result.lastInsertRowid))!;
}

export function getResumeVariant(id: number): ResumeVariant | null {
  const row = getDb().prepare("SELECT * FROM resume_variants WHERE id = ?").get(id) as
    | {
        id: number;
        created_at: number;
        canonical_job_id: number | null;
        name: string;
        content_json: string;
        facts_snapshot_json: string;
        coverage_json: string;
        validation_json: string;
        export_path: string | null;
        export_check_json: string | null;
        exported_at: number | null;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    createdAt: row.created_at,
    canonicalJobId: row.canonical_job_id ?? undefined,
    name: row.name,
    content: JSON.parse(row.content_json) as VariantContent,
    factsSnapshot: JSON.parse(row.facts_snapshot_json) as EvidenceRecord[],
    coverage: JSON.parse(row.coverage_json),
    validation: JSON.parse(row.validation_json) as ValidationReport,
    exportPath: row.export_path ?? undefined,
    exportCheck: row.export_check_json ? (JSON.parse(row.export_check_json) as ExportCheck) : undefined,
    exportedAt: row.exported_at ?? undefined,
  };
}

export function listResumeVariants(canonicalJobId?: number) {
  const rows = getDb()
    .prepare(
      `SELECT id FROM resume_variants WHERE (? IS NULL OR canonical_job_id = ?) ORDER BY created_at DESC LIMIT 100`
    )
    .all(canonicalJobId ?? null, canonicalJobId ?? null) as Array<{ id: number }>;
  return rows.map((row) => getResumeVariant(row.id)!);
}

/** Renders the variant to PDF, re-extracts it, and checks content and order. */
export async function exportResumeVariant(id: number, options: { renderer?: (variantPath: string, outPath: string) => Promise<void> } = {}) {
  const variant = getResumeVariant(id);
  if (!variant) throw new Error("Variant not found");
  const directory = path.join(resumeStorageDir(), "variants");
  fs.mkdirSync(directory, { recursive: true });
  const variantPath = path.join(directory, `variant-${id}.json`);
  const outPath = path.join(directory, `variant-${id}.pdf`);
  fs.writeFileSync(variantPath, JSON.stringify(variant.content, null, 2));
  await (options.renderer ?? renderWithPython)(variantPath, outPath);

  const document = await ingestResumeFile(fs.readFileSync(outPath), `variant-${id}.pdf`, { role: "export", variantId: id });
  const check = checkExport(variant, document.text, document.id, document.status);
  getDb()
    .prepare("UPDATE resume_variants SET export_path = ?, export_check_json = ?, exported_at = ? WHERE id = ?")
    .run(outPath, JSON.stringify(check), Date.now(), id);
  return { ...getResumeVariant(id)!, exportCheck: check };
}

/**
 * Every claim in the variant must appear in the exported text, in the same
 * order, and the exported text must validate against the variant's facts.
 */
export function checkExport(variant: ResumeVariant, extractedText: string, documentId: number, extractionStatus: string): ExportCheck {
  const extractedLines = extractedText.split("\n").map(collapse);
  const missing: string[] = [];
  const outOfOrder: ExportCheck["outOfOrder"] = [];
  let lastIndex = -1;
  let lastClaim = "";
  for (const claim of variantClaims(variant.content)) {
    const index = findLine(collapse(claim), extractedLines);
    if (index === -1) {
      missing.push(claim);
      continue;
    }
    if (index < lastIndex) outOfOrder.push({ claim, expectedAfter: lastClaim });
    lastIndex = Math.max(lastIndex, index);
    lastClaim = claim;
  }
  const validation = validateResumeText(extractedText, variant.factsSnapshot);
  return {
    documentId,
    extractionStatus,
    missing,
    outOfOrder,
    validation,
    passed: missing.length === 0 && outOfOrder.length === 0 && validation.issueCount === 0 && extractionStatus !== "failed",
  };
}

function findLine(claim: string, lines: string[]) {
  const exact = lines.findIndex((line) => line.includes(claim));
  if (exact !== -1) return exact;
  // Tolerate kerning/spacing differences: 90% of the claim's words on one line.
  const tokens = contentTokens(claim);
  return lines.findIndex((line) => {
    const lineTokens = contentTokens(line);
    let shared = 0;
    for (const token of tokens) if (lineTokens.has(token)) shared += 1;
    return tokens.size > 0 && shared / tokens.size >= 0.9;
  });
}

function renderWithPython(variantPath: string, outPath: string) {
  const python = process.env.PYTHON_BIN?.trim() || (process.platform === "win32" ? "python" : "python3");
  const script = path.join(process.cwd(), "scripts", "generate-targeted-resume.py");
  return new Promise<void>((resolve, reject) => {
    const child = spawn(python, [script, "--variant", variantPath, "--out", outPath], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => reject(new Error(`Could not start ${python}: ${error.message}. Set PYTHON_BIN.`)));
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`Resume renderer exited with ${code}: ${stderr.trim().slice(0, 500)}`))
    );
  });
}
