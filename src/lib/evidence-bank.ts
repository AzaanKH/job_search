// Structured evidence about the candidate. Records are proposed from an
// approved resume document (or Jobbie `facts extract`, or entered by hand),
// carry their source excerpt, and only support resume claims once approved.
// Edits append a new version; earlier versions stay for variants that cite them.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import { isBullet, stripBullet, type ExtractedLine, type ExtractedSection } from "@/lib/resume-extraction";
import { findDates, findMetrics, findTechnologies } from "@/lib/tech-terms";

export type EvidenceKind = "identity" | "experience" | "project" | "education" | "skill" | "accomplishment";
export type EvidenceStatus = "pending" | "approved" | "rejected" | "superseded";

export type EvidenceFields = {
  title?: string;
  employer?: string;
  institution?: string;
  degree?: string;
  location?: string;
  startDate?: string;
  endDate?: string;
  dateText?: string;
  name?: string;
  category?: string;
  field?: "name" | "email" | "phone" | "link" | "summary";
  value?: string;
  technologies?: string[];
  metrics?: string[];
  /** For Jobbie facts: whether the excerpt was found in the document text. */
  excerptVerified?: boolean;
};

export type EvidenceRecord = {
  id: number;
  evidenceKey: string;
  version: number;
  kind: EvidenceKind;
  parentKey?: string;
  documentId?: number;
  section?: string;
  page?: number;
  lineStart?: number;
  excerpt: string;
  statement: string;
  fields: EvidenceFields;
  origin: string;
  reviewStatus: EvidenceStatus;
  reviewedAt?: number;
  createdAt: number;
};

export type ProposedEvidence = Omit<EvidenceRecord, "id" | "version" | "reviewStatus" | "reviewedAt" | "createdAt">;

const DATE_RANGE =
  /((?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{4}|\d{4})\s*(?:-|–|—|to)\s*((?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{4}|\d{4}|present|current|now)/i;
const SINGLE_DATE = /((?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{4}|(?:expected\s+)?\d{4})\s*$/i;
const INSTITUTION = /\b(university|college|institute|school|academy|polytechnic)\b/i;
const LOCATION = /^([A-Z][\w .'-]*,\s*[A-Z]{2}|remote|hybrid)$/i;

/**
 * Proposes evidence from an extracted document. Pure: the caller decides
 * whether the document has been reviewed.
 */
export function proposeEvidenceFromDocument(
  documentId: number,
  lines: ExtractedLine[],
  sections: ExtractedSection[]
): ProposedEvidence[] {
  const proposals: ProposedEvidence[] = [];
  const base = (kind: EvidenceKind, lineIndex: number, section: ExtractedSection, suffix = "") => ({
    evidenceKey: `doc${documentId}:L${lineIndex}:${kind}${suffix}`,
    kind,
    documentId,
    section: section.heading,
    page: lines[lineIndex]?.page ?? undefined,
    lineStart: lineIndex,
    origin: "extracted",
  });

  for (const section of sections) {
    const indexes = range(section.lineStart, section.lineEnd);
    if (section.kind === "header") {
      indexes.forEach((index, position) => {
        const text = lines[index].text.trim();
        if (position === 0 && !/@|https?:|\d{3}/.test(text) && text.split(/\s+/).length <= 5) {
          proposals.push({ ...base("identity", index, section, ":name"), excerpt: text, statement: text, fields: { field: "name", value: text } });
          return;
        }
        for (const email of text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) ?? []) {
          proposals.push({ ...base("identity", index, section, `:email:${email}`), excerpt: text, statement: email, fields: { field: "email", value: email } });
        }
        for (const link of text.match(/(?:https?:\/\/)?(?:www\.)?(?:linkedin\.com|github\.com|[\w-]+\.(?:netlify|vercel|github)\.app|[\w-]+\.dev)[^\s|,]*/gi) ?? []) {
          proposals.push({ ...base("identity", index, section, `:link:${link}`), excerpt: text, statement: link, fields: { field: "link", value: link } });
        }
        if (text.split(/\s+/).length >= 8 && !/@/.test(text)) {
          proposals.push(accomplishment(base("identity", index, section, ":summary"), text, { field: "summary" }));
        }
      });
      continue;
    }

    if (section.kind === "summary") {
      const text = indexes.map((index) => lines[index].text.trim()).join(" ");
      if (text) proposals.push(accomplishment(base("identity", section.lineStart, section, ":summary"), text, { field: "summary" }));
      continue;
    }

    if (section.kind === "skills") {
      for (const index of indexes) {
        const text = lines[index].text.trim();
        const [label, list] = text.includes(":") ? [text.slice(0, text.indexOf(":")), text.slice(text.indexOf(":") + 1)] : [undefined, text];
        for (const item of list.split(/,|;|\s\|\s/).map((value) => value.trim()).filter(Boolean)) {
          proposals.push({
            ...base("skill", index, section, `:${item.toLowerCase()}`),
            excerpt: text,
            statement: item,
            fields: { name: item, category: label?.trim(), technologies: findTechnologies(item) },
          });
        }
      }
      continue;
    }

    if (section.kind === "experience" || section.kind === "projects" || section.kind === "education") {
      let parentKey: string | undefined;
      // The entry heading still waiting for its first bullet or detail line.
      let openHeading: { proposal: ProposedEvidence; text: string } | undefined;
      for (const index of indexes) {
        const text = lines[index].text.trim();
        if (isBullet(text) || (parentKey && section.kind !== "education" && looksLikeContinuation(text))) {
          const statement = stripBullet(text);
          proposals.push({ ...accomplishment(base("accomplishment", index, section), statement), excerpt: text, parentKey });
          openHeading = undefined;
          continue;
        }
        const dated = DATE_RANGE.test(text) || SINGLE_DATE.test(text);
        const awaitingDate = !!openHeading && !openHeading.proposal.fields.dateText;
        if (section.kind === "education" && parentKey && !dated && !INSTITUTION.test(text) && !awaitingDate) {
          // Coursework, honors, GPA: supporting detail of the degree.
          proposals.push({ ...accomplishment(base("accomplishment", index, section), text), parentKey });
          continue;
        }
        // Two-line headings ("Title  Dates" over "Employer  Location", or
        // "School  Location" over "Degree  Date") describe one entry: exactly
        // one of the two lines carries the dates.
        const columned = dated || /\s{2,}|\s\|\s/.test(text);
        if (openHeading && section.kind !== "projects" && columned && dated === awaitingDate) {
          const merged = parseEntryLines([openHeading.text, text], section.kind);
          Object.assign(openHeading.proposal, {
            excerpt: `${openHeading.text}\n${text}`,
            statement: merged.statement,
            fields: merged.fields,
          });
          openHeading = undefined;
          continue;
        }
        const entry = parseEntryHeading(text, section.kind);
        const kind: EvidenceKind = section.kind === "projects" ? "project" : section.kind === "education" ? "education" : "experience";
        const proposal = { ...base(kind, index, section), excerpt: text, statement: text, fields: entry };
        parentKey = proposal.evidenceKey;
        openHeading = { proposal, text };
        proposals.push(proposal);
      }
      continue;
    }

    // Awards, certifications, and other sections: each line is a claim.
    for (const index of indexes) {
      const text = lines[index].text.trim();
      proposals.push({ ...accomplishment(base("accomplishment", index, section), stripBullet(text)), excerpt: text });
    }
  }
  return withContentKeys(proposals);
}

/**
 * Line numbers shift when a document is re-extracted, so keys also carry a
 * hash of the statement: a new line can never collide with a kept record
 * that says something else.
 */
function withContentKeys(proposals: ProposedEvidence[]) {
  const renamed = new Map(
    proposals.map((proposal) => [
      proposal.evidenceKey,
      `${proposal.evidenceKey}#${createHash("sha1").update(`${proposal.kind}|${collapse(proposal.statement)}`).digest("hex").slice(0, 8)}`,
    ])
  );
  return proposals.map((proposal) => ({
    ...proposal,
    evidenceKey: renamed.get(proposal.evidenceKey)!,
    parentKey: proposal.parentKey ? (renamed.get(proposal.parentKey) ?? proposal.parentKey) : undefined,
  }));
}

function accomplishment(
  base: Omit<ProposedEvidence, "excerpt" | "statement" | "fields">,
  statement: string,
  extra: EvidenceFields = {}
): ProposedEvidence {
  return {
    ...base,
    excerpt: statement,
    statement,
    fields: {
      ...extra,
      technologies: findTechnologies(statement),
      metrics: findMetrics(statement),
    },
  };
}

/** "Title | Employer | Location   Oct 2024 - Jan 2025" and similar. */
export function parseEntryHeading(text: string, kind: "experience" | "projects" | "education"): EvidenceFields {
  const rangeMatch = text.match(DATE_RANGE);
  const singleMatch = rangeMatch ? null : text.match(SINGLE_DATE);
  const dateText = rangeMatch?.[0] ?? singleMatch?.[0];
  const withoutDate = (dateText ? text.replace(dateText, "") : text).replace(/[,\s|–—-]+$/, "").trim();
  const parts = withoutDate.split(/\s+\|\s+|\s{2,}|\s+[–—]\s+/).map((part) => part.trim()).filter(Boolean);
  const dates = dateText ? findDates(dateText) : [];
  const fields: EvidenceFields = {
    dateText: dateText?.trim(),
    startDate: rangeMatch ? dates[0] : undefined,
    endDate: rangeMatch ? (/present|current|now/i.test(rangeMatch[2]) ? "present" : dates[1]) : dates[0],
    technologies: findTechnologies(text),
  };
  if (kind === "experience") {
    fields.title = parts[0];
    fields.employer = parts[1];
    fields.location = parts[2];
  } else if (kind === "projects") {
    fields.name = parts[0];
  } else {
    fields.institution = parts[0];
    fields.degree = parts[1];
    fields.location = parts[2];
  }
  return fields;
}

/**
 * A heading split over two lines, e.g. "Software Engineer Intern  Oct 2024 –
 * Jan 2025" over "Acme Cloud  Denver, CO". Columns become " | " parts so the
 * statement reads as one entry; the excerpt keeps both original lines.
 */
export function parseEntryLines(texts: string[], kind: "experience" | "education") {
  const dateText = texts.map((text) => text.match(DATE_RANGE)?.[0] ?? text.match(SINGLE_DATE)?.[0]).find(Boolean);
  const parts = texts
    .map((text) => (dateText ? text.replace(dateText, "") : text))
    .flatMap((text) => text.split(/\s+\|\s+|\s{2,}/))
    .map((part) => part.replace(/[,\s|–—-]+$/, "").trim())
    .filter(Boolean);
  const location = parts.find((part) => LOCATION.test(part));
  const named = parts.filter((part) => part !== location);
  const statement = `${named.join(" | ")}${location ? ` | ${location}` : ""}${dateText ? `  ${dateText.trim()}` : ""}`;
  const fields = parseEntryHeading(statement, kind);
  if (kind === "experience") {
    fields.title = named[0];
    fields.employer = named[1];
  } else {
    // Either line order: the institution is the part that names a school.
    const institution = named.find((part) => INSTITUTION.test(part)) ?? named[0];
    fields.institution = institution;
    fields.degree = named.find((part) => part !== institution);
  }
  fields.location = location;
  return { statement, fields };
}

function looksLikeContinuation(text: string) {
  return /^[a-z]/.test(text);
}

// ---------------------------------------------------------------------------
// Persistence

type EvidenceRow = {
  id: number;
  created_at: number;
  evidence_key: string;
  version: number;
  kind: EvidenceKind;
  parent_key: string | null;
  document_id: number | null;
  section: string | null;
  page: number | null;
  line_start: number | null;
  excerpt: string;
  statement: string;
  fields_json: string;
  origin: string;
  review_status: EvidenceStatus;
  reviewed_at: number | null;
};

export function mapEvidenceRow(row: EvidenceRow): EvidenceRecord {
  return {
    id: row.id,
    evidenceKey: row.evidence_key,
    version: row.version,
    kind: row.kind,
    parentKey: row.parent_key ?? undefined,
    documentId: row.document_id ?? undefined,
    section: row.section ?? undefined,
    page: row.page ?? undefined,
    lineStart: row.line_start ?? undefined,
    excerpt: row.excerpt,
    statement: row.statement,
    fields: JSON.parse(row.fields_json) as EvidenceFields,
    origin: row.origin,
    reviewStatus: row.review_status,
    reviewedAt: row.reviewed_at ?? undefined,
    createdAt: row.created_at,
  };
}

/** Inserts proposals that do not exist yet (re-running is idempotent). */
export function storeProposedEvidence(proposals: ProposedEvidence[], database: Database.Database = getDb()) {
  const now = Date.now();
  const insert = database.prepare(
    `INSERT INTO evidence_records (
       created_at, updated_at, evidence_key, version, kind, parent_key, document_id, section,
       page, line_start, excerpt, statement, fields_json, origin, review_status
     ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
     ON CONFLICT(evidence_key, version) DO NOTHING`
  );
  const run = database.transaction(() => {
    let inserted = 0;
    for (const proposal of proposals) {
      inserted += insert.run(
        now,
        now,
        proposal.evidenceKey,
        proposal.kind,
        proposal.parentKey ?? null,
        proposal.documentId ?? null,
        proposal.section ?? null,
        proposal.page ?? null,
        proposal.lineStart ?? null,
        proposal.excerpt,
        proposal.statement,
        JSON.stringify(proposal.fields),
        proposal.origin
      ).changes;
    }
    return inserted;
  });
  return { proposed: proposals.length, inserted: run() };
}

export function listEvidence(options: { status?: EvidenceStatus; documentId?: number; includeHistory?: boolean } = {}) {
  const rows = getDb()
    .prepare(
      `SELECT * FROM evidence_records e
       WHERE (? IS NULL OR e.review_status = ?)
         AND (? IS NULL OR e.document_id = ?)
         AND (? = 1 OR e.version = (SELECT MAX(version) FROM evidence_records x WHERE x.evidence_key = e.evidence_key))
       ORDER BY COALESCE(e.document_id, 0), COALESCE(e.line_start, 0), e.evidence_key, e.version`
    )
    .all(
      options.status ?? null,
      options.status ?? null,
      options.documentId ?? null,
      options.documentId ?? null,
      options.includeHistory ? 1 : 0
    ) as EvidenceRow[];
  return rows.map(mapEvidenceRow);
}

/** Latest approved version of each evidence key. */
export function getApprovedEvidence(database: Database.Database = getDb()) {
  const rows = database
    .prepare(
      `SELECT * FROM evidence_records e
       WHERE e.review_status = 'approved'
         AND e.version = (SELECT MAX(version) FROM evidence_records x
                          WHERE x.evidence_key = e.evidence_key AND x.review_status = 'approved')
       ORDER BY COALESCE(e.document_id, 0), COALESCE(e.line_start, 0), e.id`
    )
    .all() as EvidenceRow[];
  return rows.map(mapEvidenceRow);
}

export function reviewEvidence(id: number, decision: "approved" | "rejected") {
  const database = getDb();
  const row = database.prepare("SELECT * FROM evidence_records WHERE id = ?").get(id) as EvidenceRow | undefined;
  if (!row) throw new Error("Evidence not found");
  if (row.review_status === "superseded") throw new Error("A newer version exists; review that one");
  if (decision === "approved" && row.document_id) {
    const document = database
      .prepare("SELECT review_status FROM resume_documents WHERE id = ?")
      .get(row.document_id) as { review_status: string } | undefined;
    // Evidence is only as good as its extraction; the reviewer must have
    // checked the extracted text first.
    if (document && document.review_status !== "approved") {
      throw new Error("Approve the document's extracted text before approving its evidence");
    }
  }
  const now = Date.now();
  database
    .prepare("UPDATE evidence_records SET review_status = ?, reviewed_at = ?, updated_at = ? WHERE id = ?")
    .run(decision, now, now, id);
}

/**
 * Edits create a new version. The excerpt (provenance) is carried forward;
 * the edited statement is the reviewer's own wording and is approved.
 */
export function reviseEvidence(id: number, changes: { statement?: string; fields?: Partial<EvidenceFields> }) {
  const database = getDb();
  const run = database.transaction(() => {
    const row = database.prepare("SELECT * FROM evidence_records WHERE id = ?").get(id) as EvidenceRow | undefined;
    if (!row) throw new Error("Evidence not found");
    const latest = database
      .prepare("SELECT MAX(version) AS version FROM evidence_records WHERE evidence_key = ?")
      .get(row.evidence_key) as { version: number };
    if (latest.version !== row.version) throw new Error("Only the latest version can be revised");
    const statement = changes.statement?.trim() || row.statement;
    const fields = { ...(JSON.parse(row.fields_json) as EvidenceFields), ...changes.fields };
    if (row.kind === "accomplishment" || changes.statement) {
      fields.technologies = findTechnologies(statement);
      fields.metrics = findMetrics(statement);
    }
    const now = Date.now();
    database
      .prepare("UPDATE evidence_records SET review_status = 'superseded', updated_at = ? WHERE id = ?")
      .run(now, id);
    const result = database
      .prepare(
        `INSERT INTO evidence_records (
           created_at, updated_at, evidence_key, version, kind, parent_key, document_id, section,
           page, line_start, excerpt, statement, fields_json, origin, review_status, reviewed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'user-edit', 'approved', ?)`
      )
      .run(
        now,
        now,
        row.evidence_key,
        row.version + 1,
        row.kind,
        row.parent_key,
        row.document_id,
        row.section,
        row.page,
        row.line_start,
        row.excerpt,
        statement,
        JSON.stringify(fields),
        now
      );
    return Number(result.lastInsertRowid);
  });
  return run();
}

export function addUserEvidence(input: { kind: EvidenceKind; statement: string; parentKey?: string; fields?: EvidenceFields }) {
  const statement = input.statement.trim();
  if (!statement) throw new Error("statement is required");
  const key = `user:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
  storeProposedEvidence([
    {
      evidenceKey: key,
      kind: input.kind,
      parentKey: input.parentKey,
      excerpt: statement,
      statement,
      origin: "user",
      fields: { ...input.fields, technologies: findTechnologies(statement), metrics: findMetrics(statement) },
    },
  ]);
  return key;
}

// ---------------------------------------------------------------------------
// Optional Jobbie `facts extract`

type JobbieFact = { id?: string; type?: string; value?: unknown; source?: { section?: string; excerpt?: string } };

/**
 * Maps Jobbie facts to pending evidence. Jobbie's extraction is heuristic
 * (and its PDF fallback is weak on Windows), so every excerpt is checked
 * against the reviewed document text and marked when it cannot be found.
 */
export function proposeEvidenceFromJobbieFacts(
  documentId: number,
  documentText: string,
  output: unknown,
  existingStatements: Set<string>
): ProposedEvidence[] {
  const facts = (output && typeof output === "object" && Array.isArray((output as { facts?: unknown }).facts)
    ? (output as { facts: JobbieFact[] }).facts
    : []) as JobbieFact[];
  const normalizedText = collapse(documentText);
  // Compare ignoring bullets, dashes, and column spacing, so "School  City"
  // from the parser and "School City" from Jobbie are the same statement.
  const existing = new Set([...existingStatements].map(collapse));
  const existingPhrases = [...existing].filter((statement) => statement.includes(" "));
  const kindFor: Record<string, EvidenceKind> = {
    skill: "skill",
    highlight: "accomplishment",
    experience: "experience",
    education: "education",
    email: "identity",
    fullName: "identity",
    title: "identity",
  };
  return facts.flatMap((fact, index) => {
    const kind = kindFor[fact.type ?? ""];
    const value = typeof fact.value === "string" ? fact.value.trim() : "";
    if (!kind || !value || existing.has(collapse(value))) return [];
    if (kind === "skill" && isSkillFragment(value, existingPhrases)) return [];
    const excerpt = fact.source?.excerpt?.trim() || value;
    return [{
      evidenceKey: `jobbie:doc${documentId}:${fact.type}:${index}`,
      kind,
      documentId,
      section: fact.source?.section,
      excerpt,
      statement: value,
      origin: "jobbie",
      fields: {
        ...(kind === "identity" ? { field: fact.type === "fullName" ? "name" : fact.type === "email" ? "email" : "summary", value } : {}),
        ...(kind === "skill" ? { name: value } : {}),
        technologies: findTechnologies(value),
        metrics: findMetrics(value),
        excerptVerified: normalizedText.includes(collapse(excerpt)),
      } as EvidenceFields,
    }];
  });
}

/**
 * Jobbie splits skills lists on whitespace, yielding category labels
 * ("Frameworks:") and pieces of multi-word skills ("Service", "Bus").
 */
function isSkillFragment(value: string, existingPhrases: string[]) {
  if (/:$/.test(value)) return true;
  if (/\s/.test(value) || findTechnologies(value).length > 0) return false;
  const word = new RegExp(`(^|\\s)${collapse(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`);
  return existingPhrases.some((phrase) => word.test(phrase));
}

export function runJobbie(args: string[], input: unknown) {
  const cli = process.env.JOBBIE_CLI?.trim();
  if (!cli) return Promise.resolve(null);
  return new Promise<unknown>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), 60_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`jobbie ${args.join(" ")} exited with ${code}: ${stderr.slice(0, 300)}`));
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error("jobbie returned invalid JSON"));
      }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

export function collapse(text: string) {
  return text.toLowerCase().replace(/[•●▪◦‣∙·*–—-]/g, " ").replace(/\s+/g, " ").trim();
}

function range(start: number, end: number) {
  return end < start ? [] : Array.from({ length: end - start + 1 }, (_, offset) => start + offset);
}
