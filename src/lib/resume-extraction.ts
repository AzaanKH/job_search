// Resume text extraction with explicit quality checks. Every format becomes
// the same line model (text + page), then sections with page references.
// Failures are reported, never papered over: a scanned PDF yields
// `needs_ocr`, a damaged file yields `failed`, and suspicious output yields
// `partial` with warnings that the reviewer sees before approving.

export type DocumentKind = "pdf" | "docx" | "txt" | "md";
export type ExtractionStatus = "extracted" | "partial" | "needs_ocr" | "failed";

export type ExtractedLine = {
  text: string;
  page: number | null;
  /** Left edge in PDF points; null for flowed formats. */
  x: number | null;
};

export type ExtractedSection = {
  ordinal: number;
  heading: string;
  kind: SectionKind;
  page: number | null;
  lineStart: number;
  lineEnd: number;
  text: string;
};

export type SectionKind =
  | "header"
  | "summary"
  | "experience"
  | "projects"
  | "education"
  | "skills"
  | "awards"
  | "other";

export type ExtractionQuality = {
  charCount: number;
  lineCount: number;
  pageCount: number | null;
  charsPerPage: number | null;
  suspiciousCharRatio: number;
  warnings: string[];
};

export type ExtractionResult = {
  kind: DocumentKind | null;
  status: ExtractionStatus;
  method: string;
  error?: string;
  text: string;
  lines: ExtractedLine[];
  sections: ExtractedSection[];
  quality: ExtractionQuality;
};

const SECTION_HEADINGS: Array<[SectionKind, RegExp]> = [
  ["summary", /^(summary|professional summary|profile|about( me)?|objective)$/i],
  ["experience", /^((professional |work |relevant )?experience|employment( history)?|work history)$/i],
  ["projects", /^((selected |personal |academic |technical )?projects)$/i],
  ["education", /^(education|academics?|academic background)$/i],
  ["skills", /^((technical )?skills|technologies|tech(nical)? stack|skills (and|&) (tools|technologies))$/i],
  ["awards", /^(awards|honors|achievements|certifications?|leadership|activities|publications)( (and|&) \w+)?$/i],
];

const MIN_CHARS_PER_PAGE = 40;

/** "Databases/Tools: PostgreSQL, ..." starts its own skills group. */
const LABELED_LINE = /^[A-Z][\w/&+.#-]*(?:\s[\w/&+.#-]+){0,3}:\s/;

export function documentKindFor(filename: string): DocumentKind | null {
  const extension = filename.toLowerCase().split(".").pop();
  if (extension === "pdf" || extension === "docx" || extension === "txt" || extension === "md") return extension;
  if (extension === "markdown") return "md";
  return null;
}

export async function extractDocument(buffer: Buffer, filename: string): Promise<ExtractionResult> {
  const kind = documentKindFor(filename);
  if (!kind) {
    return failed(null, "none", `Unsupported file type for ${filename}. Use PDF, DOCX, TXT, or Markdown.`);
  }
  if (buffer.length === 0) return failed(kind, "none", "The file is empty.");

  try {
    if (kind === "pdf") return await extractPdf(buffer);
    if (kind === "docx") return await extractDocx(buffer);
    return extractPlainText(buffer, kind);
  } catch (error) {
    return failed(kind, kind === "pdf" ? "pdfjs" : kind === "docx" ? "mammoth" : "utf8", describeError(error));
  }
}

async function extractPdf(buffer: Buffer): Promise<ExtractionResult> {
  if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
    return failed("pdf", "pdfjs", "The file does not start with a PDF header; it may be damaged or mislabeled.");
  }
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const document = await getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    isEvalSupported: false,
    disableFontFace: true,
  }).promise;

  const lines: ExtractedLine[] = [];
  let multiColumnPages = 0;
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items = (content.items as Array<{ str?: string; transform?: number[]; width?: number }>)
      .filter((item) => typeof item.str === "string" && item.transform)
      .map((item) => ({ text: item.str!, x: item.transform![4], y: item.transform![5], width: item.width ?? 0 }));

    // Group runs into visual lines (same baseline within 2.5pt), top to bottom.
    const rows: Array<{ y: number; items: typeof items }> = [];
    for (const item of items) {
      if (!item.text.trim()) continue;
      const row = rows.find((candidate) => Math.abs(candidate.y - item.y) <= 2.5);
      if (row) row.items.push(item);
      else rows.push({ y: item.y, items: [item] });
    }
    rows.sort((a, b) => b.y - a.y);
    const pageLines = rows.map((row) => {
      const sorted = row.items.sort((a, b) => a.x - b.x);
      let text = "";
      let cursor = -Infinity;
      for (const item of sorted) {
        // Wide horizontal gaps separate columns (e.g. a right-aligned date).
        const gap = item.x - cursor;
        text += text ? (gap > 12 ? "  " : gap > 1 ? " " : "") : "";
        text += item.text;
        cursor = item.x + item.width;
      }
      return { text: text.replace(/\s+$/g, ""), page: pageNumber, x: Math.round(sorted[0].x) };
    });
    // Two-column layouts put many line starts in the right half of the page.
    const rightStarts = pageLines.filter((line) => line.x > viewport.width * 0.42).length;
    if (rightStarts >= 5 && rightStarts / Math.max(1, pageLines.length) >= 0.15) multiColumnPages += 1;
    lines.push(...pageLines);
  }

  const result = finalize("pdf", "pdfjs", lines, document.numPages);
  if (result.quality.charsPerPage !== null && result.quality.charsPerPage < MIN_CHARS_PER_PAGE) {
    return {
      ...result,
      status: "needs_ocr",
      error:
        "The PDF has almost no text layer, so it is probably a scan. OCR is not supported; export a text PDF or DOCX from the source document.",
    };
  }
  if (multiColumnPages > 0) {
    result.quality.warnings.push(
      `Possible multi-column layout on ${multiColumnPages} page(s): verify the reading order before approving.`
    );
    if (result.status === "extracted") result.status = "partial";
  }
  return result;
}

async function extractDocx(buffer: Buffer): Promise<ExtractionResult> {
  if (buffer.subarray(0, 2).toString("latin1") !== "PK") {
    return failed("docx", "mammoth", "The file is not a DOCX (ZIP) archive; legacy .doc files are not supported.");
  }
  const mammoth = await import("mammoth");
  const { value, messages } = await mammoth.extractRawText({ buffer });
  const lines = value.split(/\r?\n/).map((text) => ({ text: text.trimEnd(), page: null, x: null }));
  const result = finalize("docx", "mammoth", lines, null);
  result.quality.warnings.push("DOCX has no fixed pages; evidence cites sections and line numbers instead.");
  for (const message of messages.slice(0, 5)) result.quality.warnings.push(`DOCX: ${message.message}`);
  return result;
}

function extractPlainText(buffer: Buffer, kind: "txt" | "md"): ExtractionResult {
  const decoded = new TextDecoder("utf-8", { fatal: false }).decode(buffer).replace(/^﻿/, "");
  const lines = decoded.split(/\r?\n/).map((text) => ({
    text: kind === "md" ? stripMarkdown(text) : text.trimEnd(),
    page: null,
    x: null,
  }));
  return finalize(kind, "utf8", lines, null);
}

function finalize(kind: DocumentKind, method: string, rawLines: ExtractedLine[], pageCount: number | null): ExtractionResult {
  const lines = mergeWrappedLines(rawLines.filter((line) => line.text.trim()));
  const text = lines.map((line) => line.text).join("\n");
  const charCount = text.replace(/\s/g, "").length;
  const suspicious = (text.match(/[�\u0000-\u0008\u000E-\u001F-]/g) ?? []).length;
  const suspiciousCharRatio = charCount ? suspicious / charCount : 0;
  const warnings: string[] = [];
  const sections = splitSections(lines);

  if (suspiciousCharRatio > 0.02) {
    warnings.push(
      `${Math.round(suspiciousCharRatio * 100)}% of characters are unreadable glyphs; the font may lack a text mapping.`
    );
  }
  if (!sections.some((section) => section.kind === "experience" || section.kind === "projects")) {
    warnings.push("No Experience or Projects heading was recognized; check section boundaries.");
  }
  const duplicates = lines.length - new Set(lines.map((line) => line.text.trim().toLowerCase())).size;
  if (duplicates > 3) warnings.push(`${duplicates} repeated lines; headers or footers may have been duplicated.`);

  let status: ExtractionStatus = "extracted";
  let error: string | undefined;
  if (charCount === 0) {
    status = kind === "pdf" ? "needs_ocr" : "failed";
    error = "No text could be extracted.";
  } else if (suspiciousCharRatio > 0.15) {
    status = "failed";
    error = "Most extracted characters are unreadable; the text cannot be trusted.";
  } else if (warnings.some((warning) => !warning.startsWith("DOCX has no fixed pages"))) {
    status = "partial";
  }

  return {
    kind,
    status,
    method,
    error,
    text,
    lines,
    sections,
    quality: {
      charCount,
      lineCount: lines.length,
      pageCount,
      charsPerPage: pageCount ? Math.round(charCount / pageCount) : null,
      suspiciousCharRatio: Number(suspiciousCharRatio.toFixed(4)),
      warnings,
    },
  };
}

/**
 * PDF lines wrap mid-bullet. A line that does not start a bullet, heading,
 * or dated entry and follows an unfinished bullet is a continuation.
 */
export function mergeWrappedLines(lines: ExtractedLine[]) {
  const merged: ExtractedLine[] = [];
  for (const line of lines) {
    const previous = merged.at(-1);
    const text = line.text.trim();
    const previousText = previous?.text.trim() ?? "";
    const unfinished = !!previous && previous.page === line.page && !/[.!?:]$/.test(previousText);
    const plainNext =
      !isBullet(text) && !sectionKindFor(text) && !/\b(19|20)\d{2}\b\s*$/.test(text) && !LABELED_LINE.test(text);
    // PDF bullets use a hanging indent: wrapped text starts right of the
    // bullet glyph, while entry headings start left of it.
    const hangingIndent = previous?.x != null && line.x != null && line.x > previous.x + 2;
    const continues =
      unfinished &&
      plainNext &&
      // A wrapped bullet continues in lower case or at the hanging indent; a
      // wrapped paragraph line fills the measure (long previous line) and is
      // not an entry heading.
      ((isBullet(previousText) && (/^[a-z0-9(,&/-]/.test(text) || hangingIndent)) ||
        (!isBullet(previousText) && previousText.length >= 100 && !/\s{2,}|\s\|\s/.test(text)));
    if (continues) previous.text = `${previous.text.trimEnd()} ${text}`;
    else merged.push({ ...line, text: line.text.trimEnd() });
  }
  return merged;
}

export function splitSections(lines: ExtractedLine[]): ExtractedSection[] {
  type Draft = { heading: string; kind: SectionKind; page: number | null; lineStart: number; count: number };
  const drafts: Draft[] = [];
  let current: Draft = { heading: "Header", kind: "header", page: lines[0]?.page ?? null, lineStart: 0, count: 0 };
  lines.forEach((line, index) => {
    const kind = sectionKindFor(line.text.trim());
    if (!kind) {
      current.count += 1;
      return;
    }
    if (current.count > 0 || current.kind !== "header") drafts.push(current);
    current = { heading: line.text.trim().replace(/[:：]$/, ""), kind, page: line.page, lineStart: index + 1, count: 0 };
  });
  drafts.push(current);
  return drafts.map((draft, ordinal) => ({
    ordinal,
    heading: draft.heading,
    kind: draft.kind,
    page: draft.page,
    lineStart: draft.lineStart,
    lineEnd: draft.lineStart + draft.count - 1,
    text: lines.slice(draft.lineStart, draft.lineStart + draft.count).map((line) => line.text).join("\n"),
  }));
}

export function sectionKindFor(text: string): SectionKind | null {
  const cleaned = text.replace(/[:：]$/, "").replace(/^#+\s*/, "").trim();
  if (!cleaned || cleaned.length > 48) return null;
  for (const [kind, pattern] of SECTION_HEADINGS) if (pattern.test(cleaned)) return kind;
  return null;
}

export function isBullet(text: string) {
  return /^\s*([•●▪◦‣∙·*–—-]|\d+[.)])\s+/.test(text);
}

export function stripBullet(text: string) {
  return text.replace(/^\s*([•●▪◦‣∙·*–—-]|\d+[.)])\s+/, "").trim();
}

function stripMarkdown(text: string) {
  return text
    .replace(/^#{1,6}\s+/, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/\[(.+?)\]\((.+?)\)/g, "$1 ($2)")
    .replace(/`([^`]+)`/g, "$1")
    .trimEnd();
}

function failed(kind: DocumentKind | null, method: string, error: string): ExtractionResult {
  return {
    kind,
    status: "failed",
    method,
    error,
    text: "",
    lines: [],
    sections: [],
    quality: { charCount: 0, lineCount: 0, pageCount: null, charsPerPage: null, suspiciousCharRatio: 0, warnings: [] },
  };
}

function describeError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/password/i.test(message)) return "The PDF is password-protected; remove the password and upload again.";
  if (/invalid pdf|xref|bad xref|unexpected/i.test(message)) return `The PDF could not be parsed (${message}).`;
  return `Extraction failed: ${message}`;
}
