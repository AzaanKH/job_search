import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDb } from "@/lib/db";
import {
  collapse,
  listEvidence,
  proposeEvidenceFromDocument,
  proposeEvidenceFromJobbieFacts,
  runJobbie,
  storeProposedEvidence,
  type ProposedEvidence,
} from "@/lib/evidence-bank";
import {
  extractDocument,
  type ExtractedLine,
  type ExtractedSection,
  type ExtractionQuality,
  type ExtractionStatus,
} from "@/lib/resume-extraction";

export type ResumeDocument = {
  id: number;
  createdAt: number;
  filename: string;
  kind: string;
  sha256: string;
  byteSize: number;
  storagePath: string;
  role: "source" | "export";
  variantId?: number;
  status: ExtractionStatus;
  method: string;
  error?: string;
  quality: ExtractionQuality;
  pageCount?: number;
  reviewStatus: "pending" | "approved" | "rejected";
  reviewedAt?: number;
};

export type ResumeDocumentDetail = ResumeDocument & {
  text: string;
  lines: ExtractedLine[];
  sections: ExtractedSection[];
};

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export function resumeStorageDir() {
  const dbPath = process.env.JOB_SEARCH_DB_PATH ?? path.join(process.cwd(), "data", "job-search.sqlite");
  return path.join(path.dirname(path.resolve(dbPath)), "resumes");
}

/**
 * Stores the original file (content-addressed), extracts it, and records the
 * result. Uploading the same bytes again returns the existing document.
 */
export async function ingestResumeFile(
  buffer: Buffer,
  filename: string,
  options: { role?: "source" | "export"; variantId?: number } = {}
): Promise<ResumeDocumentDetail> {
  if (buffer.length > MAX_UPLOAD_BYTES) throw new Error("Resume files must be 10 MB or smaller");
  const role = options.role ?? "source";
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const database = getDb();
  const existing = database
    .prepare("SELECT id FROM resume_documents WHERE sha256 = ? AND role = ?")
    .get(sha256, role) as { id: number } | undefined;
  if (existing) return getResumeDocument(existing.id)!;

  const safeName = path.basename(filename).replace(/[^\w.-]+/g, "_").slice(0, 120) || "resume";
  const extension = safeName.includes(".") ? safeName.split(".").pop()!.toLowerCase() : "bin";
  const directory = resumeStorageDir();
  fs.mkdirSync(directory, { recursive: true });
  const storagePath = path.join(directory, `${sha256}.${extension}`);
  if (!fs.existsSync(storagePath)) fs.writeFileSync(storagePath, buffer);

  const extraction = await extractDocument(buffer, safeName);
  const result = database
    .prepare(
      `INSERT INTO resume_documents (
         created_at, filename, kind, sha256, byte_size, storage_path, role, variant_id,
         status, method, error, quality_json, text, lines_json, sections_json, page_count,
         review_status
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
    )
    .run(
      Date.now(),
      safeName,
      extraction.kind ?? extension,
      sha256,
      buffer.length,
      storagePath,
      role,
      options.variantId ?? null,
      extraction.status,
      extraction.method,
      extraction.error ?? null,
      JSON.stringify(extraction.quality),
      extraction.text,
      JSON.stringify(extraction.lines),
      JSON.stringify(extraction.sections),
      extraction.quality.pageCount
    );
  return getResumeDocument(Number(result.lastInsertRowid))!;
}

type DocumentRow = {
  id: number;
  created_at: number;
  filename: string;
  kind: string;
  sha256: string;
  byte_size: number;
  storage_path: string;
  role: "source" | "export";
  variant_id: number | null;
  status: ExtractionStatus;
  method: string;
  error: string | null;
  quality_json: string;
  text: string;
  lines_json: string;
  sections_json: string;
  page_count: number | null;
  review_status: "pending" | "approved" | "rejected";
  reviewed_at: number | null;
};

function mapDocument(row: DocumentRow): ResumeDocument {
  return {
    id: row.id,
    createdAt: row.created_at,
    filename: row.filename,
    kind: row.kind,
    sha256: row.sha256,
    byteSize: row.byte_size,
    storagePath: row.storage_path,
    role: row.role,
    variantId: row.variant_id ?? undefined,
    status: row.status,
    method: row.method,
    error: row.error ?? undefined,
    quality: JSON.parse(row.quality_json) as ExtractionQuality,
    pageCount: row.page_count ?? undefined,
    reviewStatus: row.review_status,
    reviewedAt: row.reviewed_at ?? undefined,
  };
}

export function listResumeDocuments(role: "source" | "export" = "source") {
  const rows = getDb()
    .prepare("SELECT * FROM resume_documents WHERE role = ? ORDER BY created_at DESC")
    .all(role) as DocumentRow[];
  return rows.map(mapDocument);
}

export function getResumeDocument(id: number): ResumeDocumentDetail | null {
  const row = getDb().prepare("SELECT * FROM resume_documents WHERE id = ?").get(id) as DocumentRow | undefined;
  if (!row) return null;
  return {
    ...mapDocument(row),
    text: row.text,
    lines: JSON.parse(row.lines_json) as ExtractedLine[],
    sections: JSON.parse(row.sections_json) as ExtractedSection[],
  };
}

/**
 * The reviewer confirms the extracted text matches the original. Failed and
 * scanned documents cannot be approved: there is nothing trustworthy to cite.
 */
export function reviewResumeDocument(id: number, decision: "approved" | "rejected") {
  const document = getResumeDocument(id);
  if (!document) throw new Error("Document not found");
  if (decision === "approved" && (document.status === "failed" || document.status === "needs_ocr")) {
    throw new Error(`Cannot approve a document whose extraction ${document.status === "failed" ? "failed" : "needs OCR"}`);
  }
  const now = Date.now();
  getDb().prepare("UPDATE resume_documents SET review_status = ?, reviewed_at = ? WHERE id = ?").run(decision, now, id);
  if (decision === "rejected") {
    // Pending proposals from a rejected extraction are not reviewable.
    getDb()
      .prepare("UPDATE evidence_records SET review_status = 'rejected', updated_at = ? WHERE document_id = ? AND review_status = 'pending'")
      .run(now, id);
  }
}

/** Proposes pending evidence from an approved document (idempotent). */
export async function proposeDocumentEvidence(id: number, options: { useJobbie?: boolean } = {}) {
  const document = getResumeDocument(id);
  if (!document) throw new Error("Document not found");
  if (document.reviewStatus !== "approved") {
    throw new Error("Review and approve the extracted text before proposing evidence");
  }
  const stored = storeProposedEvidence(withoutKnownStatements(id, proposeEvidenceFromDocument(id, document.lines, document.sections)));

  let jobbie: { proposed: number; inserted: number; unverifiedExcerpts: number } | { error: string } | null = null;
  if (options.useJobbie && process.env.JOBBIE_CLI) {
    try {
      const output = await runJobbie(["facts", "extract", "--stdin"], { resumeText: document.text, sourcePath: document.filename });
      const existing = new Set(listEvidence({ documentId: id, includeHistory: true }).map((record) => record.statement));
      const jobbieProposals = proposeEvidenceFromJobbieFacts(id, document.text, output, existing);
      jobbie = {
        ...storeProposedEvidence(jobbieProposals),
        unverifiedExcerpts: jobbieProposals.filter((proposal) => proposal.fields.excerptVerified === false).length,
      };
    } catch (error) {
      jobbie = { error: error instanceof Error ? error.message : String(error) };
    }
  }
  return { ...stored, jobbie };
}

/**
 * Drops proposals that restate a record this document already has (any
 * status, so a reviewer's decision is not asked for twice). Bullets under a
 * dropped heading attach to the existing heading instead.
 */
function withoutKnownStatements(documentId: number, proposals: ProposedEvidence[]) {
  const known = new Map<string, string>();
  for (const record of listEvidence({ documentId, includeHistory: true })) {
    known.set(`${record.kind}|${collapse(record.statement)}`, record.evidenceKey);
  }
  const remapped = new Map<string, string>();
  const fresh = proposals.filter((proposal) => {
    const existingKey = known.get(`${proposal.kind}|${collapse(proposal.statement)}`);
    if (existingKey && existingKey !== proposal.evidenceKey) remapped.set(proposal.evidenceKey, existingKey);
    return !existingKey || existingKey === proposal.evidenceKey;
  });
  return fresh.map((proposal) =>
    proposal.parentKey && remapped.has(proposal.parentKey) ? { ...proposal, parentKey: remapped.get(proposal.parentKey) } : proposal
  );
}

/**
 * Re-runs extraction on the stored original (after parser fixes). The text
 * must be reviewed again. Evidence nobody decided on individually (pending,
 * or rejected only because an earlier extraction was rejected) is removed so
 * it can be proposed afresh; approved and individually reviewed records stay.
 */
export async function reextractResumeDocument(id: number) {
  const document = getResumeDocument(id);
  if (!document) throw new Error("Document not found");
  if (!fs.existsSync(document.storagePath)) throw new Error("The original file is no longer stored; upload it again");
  const extraction = await extractDocument(fs.readFileSync(document.storagePath), document.filename);
  const database = getDb();
  const removed = database.transaction(() => {
    database
      .prepare(
        `UPDATE resume_documents
         SET status = ?, method = ?, error = ?, quality_json = ?, text = ?, lines_json = ?, sections_json = ?,
             page_count = ?, review_status = 'pending', reviewed_at = NULL
         WHERE id = ?`
      )
      .run(
        extraction.status,
        extraction.method,
        extraction.error ?? null,
        JSON.stringify(extraction.quality),
        extraction.text,
        JSON.stringify(extraction.lines),
        JSON.stringify(extraction.sections),
        extraction.quality.pageCount,
        id
      );
    return database
      .prepare(
        `DELETE FROM evidence_records
         WHERE document_id = ? AND (review_status = 'pending' OR (review_status = 'rejected' AND reviewed_at IS NULL))`
      )
      .run(id).changes;
  })();
  return { document: getResumeDocument(id)!, removedEvidence: removed };
}
