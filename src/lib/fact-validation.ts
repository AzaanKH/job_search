// Fact validation: checks resume text against approved evidence. It
// establishes *consistency* with facts the candidate approved; it cannot
// prove an accomplishment happened.

import type { EvidenceRecord } from "@/lib/evidence-bank";
import { collapse } from "@/lib/evidence-bank";
import { findDates, findMetrics, findTechnologies, normalizeMetric } from "@/lib/tech-terms";
import { isBullet, sectionKindFor, stripBullet } from "@/lib/resume-extraction";

export const VALIDATION_DISCLAIMER =
  "Validation checks consistency with approved evidence. It does not independently prove that an accomplishment occurred.";

export type ValidationIssueType =
  | "unsupported_technology"
  | "unsupported_metric"
  | "unsupported_date"
  | "unsupported_entry"
  | "name_mismatch"
  | "unsupported_claim";

export type ValidationIssue = { type: ValidationIssueType; value: string; message: string };

export type Citation = { evidenceKey: string; version: number };

export type ValidatedClaim = {
  line: number;
  text: string;
  citations: Citation[];
  issues: ValidationIssue[];
};

export type ValidationReport = {
  status: "consistent" | "issues";
  claims: ValidatedClaim[];
  issueCount: number;
  disclaimer: string;
};

type FactSets = {
  technologies: Set<string>;
  metrics: Set<string>;
  dates: Set<string>;
  years: Set<string>;
  entities: string[];
  names: string[];
  contacts: Set<string>;
};

export function buildFactSets(evidence: EvidenceRecord[]): FactSets {
  const technologies = new Set<string>();
  const metrics = new Set<string>();
  const dates = new Set<string>();
  const entities: string[] = [];
  const names: string[] = [];
  const contacts = new Set<string>();
  for (const record of evidence) {
    if (record.kind === "identity" && record.fields.value && record.fields.field !== "summary") {
      contacts.add(contactKey(record.fields.value));
    }
    const text = `${record.statement}\n${record.excerpt}`;
    for (const technology of [...findTechnologies(text), ...(record.fields.technologies ?? [])]) technologies.add(technology);
    for (const metric of [...findMetrics(text), ...(record.fields.metrics ?? [])]) metrics.add(normalizeMetric(metric));
    for (const date of findDates(text)) dates.add(date);
    for (const date of [record.fields.startDate, record.fields.endDate]) if (date && date !== "present") dates.add(date);
    for (const value of [record.fields.employer, record.fields.institution, record.fields.title, record.fields.degree, record.fields.name]) {
      if (value) entities.push(collapse(value));
    }
    if (record.kind === "identity" && record.fields.field === "name" && record.fields.value) names.push(collapse(record.fields.value));
  }
  const years = new Set([...dates].map((date) => date.slice(0, 4)));
  return { technologies, metrics, dates, years, entities, names, contacts };
}

/**
 * Validates every line of `text`. Lines are claims; bullets and prose must be
 * traceable to approved evidence, and entry headings must name an approved
 * employer, institution, or project.
 */
export function validateResumeText(text: string, evidence: EvidenceRecord[]): ValidationReport {
  const facts = buildFactSets(evidence);
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const claims: ValidatedClaim[] = [];
  let firstContentLine = true;

  lines.forEach((raw, line) => {
    if (!raw || sectionKindFor(raw)) return;
    const claimText = isBullet(raw) ? stripBullet(raw) : raw;
    const issues: ValidationIssue[] = [];

    if (firstContentLine) {
      firstContentLine = false;
      if (facts.names.length && !facts.names.includes(collapse(claimText)) && claimText.split(/\s+/).length <= 5 && !/@/.test(claimText)) {
        issues.push({ type: "name_mismatch", value: claimText, message: `Name "${claimText}" does not match the approved name` });
      }
    }

    for (const technology of findTechnologies(claimText)) {
      if (!facts.technologies.has(technology)) {
        issues.push({ type: "unsupported_technology", value: technology, message: `${technology} is not in approved evidence` });
      }
    }
    for (const metric of findMetrics(claimText)) {
      if (!facts.metrics.has(normalizeMetric(metric))) {
        issues.push({ type: "unsupported_metric", value: metric, message: `The figure "${metric}" is not in approved evidence` });
      }
    }
    for (const date of findDates(claimText)) {
      const supported = date.length === 4 ? facts.years.has(date) : facts.dates.has(date);
      if (!supported) issues.push({ type: "unsupported_date", value: date, message: `Date ${date} is not in approved evidence` });
    }

    const contactParts = raw.split(/\s+\|\s+|\s{2,}/).map((part) => part.trim()).filter(Boolean);
    const isContactLine = contactParts.length > 0 && contactParts.some(looksLikeContact) && contactParts.every((part) => looksLikeContact(part) || /^[\w\s,.-]+,\s*[A-Z]{2}$/.test(part));
    if (isContactLine) {
      for (const part of contactParts.filter(looksLikeContact)) {
        if (!facts.contacts.has(contactKey(part))) {
          issues.push({ type: "unsupported_entry", value: part, message: `Contact detail "${part}" is not in approved evidence` });
        }
      }
      claims.push({ line, text: claimText, citations: [], issues });
      return;
    }

    const isEntryHeading = !isBullet(raw) && (/\s\|\s/.test(raw) || /\b(19|20)\d{2}\b\s*$/.test(raw)) && raw.length < 140;
    if (isEntryHeading) {
      const normalized = collapse(raw);
      const named = facts.entities.some((entity) => entity.length > 2 && normalized.includes(entity));
      if (!named) {
        issues.push({
          type: "unsupported_entry",
          value: raw,
          message: "Entry heading does not name an approved employer, institution, title, or project",
        });
      }
    }

    const citations = citeEvidence(claimText, evidence);
    const isProse = claimText.split(/\s+/).length >= 6 && !isEntryHeading && !/^[A-Z][\w &/]+:\s/.test(claimText);
    if (isProse && citations.length === 0) {
      issues.push({ type: "unsupported_claim", value: claimText, message: "No approved evidence states this claim" });
    }

    claims.push({ line, text: claimText, citations, issues });
  });

  const issueCount = claims.reduce((count, claim) => count + claim.issues.length, 0);
  return { status: issueCount ? "issues" : "consistent", claims, issueCount, disclaimer: VALIDATION_DISCLAIMER };
}

/** Evidence whose statement covers most of the claim's content words. */
export function citeEvidence(claim: string, evidence: EvidenceRecord[], threshold = 0.6): Citation[] {
  const claimTokens = contentTokens(claim);
  if (claimTokens.size === 0) return [];
  return evidence
    .map((record) => {
      const recordTokens = contentTokens(`${record.statement} ${record.excerpt}`);
      let shared = 0;
      for (const token of claimTokens) if (recordTokens.has(token)) shared += 1;
      return { record, coverage: shared / claimTokens.size };
    })
    .filter((entry) => entry.coverage >= threshold)
    .sort((a, b) => b.coverage - a.coverage)
    .slice(0, 3)
    .map(({ record }) => ({ evidenceKey: record.evidenceKey, version: record.version }));
}

const STOP_WORDS = new Set(
  "a an the and or for to of in on with at by from as is are was were be been this that these those using via into over under across while within per its it their our".split(" ")
);

export function contentTokens(text: string) {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9+#.%\s]/g, " ")
      .split(/\s+/)
      .map((token) => token.replace(/^\.+|\.+$/g, ""))
      .filter((token) => token.length > 1 && !STOP_WORDS.has(token))
  );
}

function looksLikeContact(part: string) {
  // Domains must be lowercase and attached to a host ("github.com/x"), so
  // technology names such as ".NET" or "Node.js" are not contact details.
  if (part.split(/\s+/).length > 3) return false;
  return (
    /@|https?:\/\//i.test(part) ||
    /[a-z0-9-]\.(com|io|dev|app|org|net|me)(\/|\b)/.test(part) ||
    /\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/.test(part)
  );
}

function contactKey(value: string) {
  return value.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "").trim();
}
