// Readable summary of a posting's plain-text description: what the role does,
// what it asks for, pay, and workplace. Boards hand us very different text
// (Greenhouse keeps line breaks, many custom boards arrive flattened into one
// paragraph), so headings only count when followed by a colon or standing on
// their own line, and the reader always keeps the full posting to fall back on.

import { normalizeLocation } from "@/lib/locations";

export type PostingSectionKind = "responsibilities" | "requirements" | "preferred";

export type PostingSection = {
  kind: PostingSectionKind;
  items: string[];
};

export type Workplace = "Remote" | "Hybrid" | "On-site";

export type PostingSummary = {
  sections: PostingSection[];
  compensation?: string;
  workplace?: Workplace;
};

const SECTION_HEADINGS: Record<PostingSectionKind, string[]> = {
  responsibilities: [
    "key responsibilities",
    "responsibilities",
    "what you['’]ll do",
    "what you will do",
    "what you['’]ll work on",
    "what you['’]ll be doing",
    "in this role,? you will",
    "you will",
    "your impact",
    "the work",
  ],
  requirements: [
    "basic qualifications",
    "minimum qualifications",
    "required qualifications",
    "qualifications",
    "requirements",
    "what you['’]ll need",
    "what you['’]ll bring",
    "what we['’]re looking for",
    "who you are",
    "about you",
    "you have",
    "you should have",
    "must haves?",
  ],
  preferred: [
    "preferred qualifications",
    "preferred skills",
    "nice to haves?",
    "bonus points",
    "bonus",
  ],
};

// Headings that end a section without starting one we show.
const STOP_HEADINGS = [
  "about (?:the )?(?:role|team|company|us|job)",
  "who we are",
  "benefits",
  "perks",
  "what we offer",
  "compensation",
  "pay (?:range|transparency)",
  "salary(?: range)?",
  "base pay",
  "location",
  "why join(?: us)?",
  "equal (?:employment )?opportunity",
  "job description",
];

const MAX_ITEMS = 12;

type Heading = { start: number; end: number; kind: PostingSectionKind | null };

export function summarizePosting(description: string, location = ""): PostingSummary {
  const text = decodeEntities(description.replace(/\r\n?/g, "\n"));
  return {
    sections: extractSections(text),
    compensation: extractCompensation(text),
    workplace: detectWorkplace(text, location),
  };
}

function headingPattern(alternatives: string[]) {
  const body = alternatives.join("|");
  // Inline "Heading:" or a line that is only the heading (colon optional).
  return new RegExp(
    `(?:\\b(${body})[ \\t]*:)|(?:^[ \\t]*(${body})[ \\t]*:?[ \\t]*$)`,
    "gim"
  );
}

function findHeadings(text: string): Heading[] {
  const found: Heading[] = [];
  const groups: Array<[PostingSectionKind | null, string[]]> = [
    ...(Object.entries(SECTION_HEADINGS) as Array<[PostingSectionKind, string[]]>),
    [null, STOP_HEADINGS],
  ];
  for (const [kind, alternatives] of groups) {
    for (const match of text.matchAll(headingPattern(alternatives))) {
      found.push({ start: match.index, end: match.index + match[0].length, kind });
    }
  }
  // Earliest first; among overlaps keep the longest ("Basic Qualifications"
  // over "Qualifications").
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const headings: Heading[] = [];
  for (const heading of found) {
    const previous = headings.at(-1);
    if (previous && heading.start < previous.end) continue;
    headings.push(heading);
  }
  return headings;
}

function extractSections(text: string): PostingSection[] {
  const headings = findHeadings(text);
  const byKind = new Map<PostingSectionKind, string[]>();
  headings.forEach((heading, index) => {
    if (!heading.kind) return;
    const body = text.slice(heading.end, headings[index + 1]?.start ?? text.length);
    const items = splitItems(body);
    if (items.length === 0) return;
    byKind.set(heading.kind, [...(byKind.get(heading.kind) ?? []), ...items]);
  });
  const order: PostingSectionKind[] = ["responsibilities", "requirements", "preferred"];
  return order
    .filter((kind) => byKind.has(kind))
    .map((kind) => ({ kind, items: byKind.get(kind)!.slice(0, MAX_ITEMS) }));
}

function splitItems(body: string) {
  let parts = body
    .split(/\n|\s[•·◦▪●]\s*/)
    .map((part) => part.replace(/^\s*(?:[•·◦▪●]\s*|[-*–]\s+|\d+[.)]\s+)/, "").trim());
  parts = parts.filter((part) => part.length > 2);
  // Flattened text: fall back to sentences.
  if (parts.length === 1) {
    parts = parts[0].split(/(?<=[.!?])\s+(?=[A-Z])/).map((part) => part.trim());
  }
  // Sub-headings such as "Education:" carry no requirement on their own.
  return parts.filter((part) => part.length > 2 && /[a-z]/i.test(part) && !part.endsWith(":"));
}

// Some boards leave entities in their plain text ("GPA of 3.25&#160;").
export function decodeEntities(value: string) {
  return value
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

// Comma-grouped ("120,000") or plain ("120000") digits, never cut short.
const DIGITS = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?!\d)`;
const AMOUNT = String.raw`\$\s?${DIGITS}\s?([kK])?`;
const COMPENSATION = new RegExp(
  String.raw`${AMOUNT}\s*(?:-|–|—|to)\s*\$?\s?${DIGITS}\s?([kK])?(?!\s*(?:million|billion|[mb]\b))` +
    String.raw`(?:\s*(?:USD|usd))?(?:\s*(?:\/|per\s+|an?\s+)(hour|hr|year|yr|annum|annually))?`,
  "g"
);

function amountValue(digits: string, thousands?: string) {
  const value = Number(digits.replace(/,/g, ""));
  return thousands ? value * 1000 : value;
}

function extractCompensation(text: string) {
  for (const match of text.matchAll(COMPENSATION)) {
    const low = amountValue(match[1], match[2]);
    const high = amountValue(match[3], match[4] ?? match[2]);
    // Hourly pay starts around $15; anything below that is not a pay range.
    if (low < 15 || high < low) continue;
    return match[0].trim();
  }
  return undefined;
}

function detectWorkplace(text: string, location: string): Workplace | undefined {
  const place = normalizeLocation(location);
  if (place.hybrid || /\bhybrid\b(?![- ]cloud)/i.test(text)) return "Hybrid";
  if (place.remote) return "Remote";
  if (/\b(?:on-?site|in[- ]office|in[- ]person)\b/i.test(text)) return "On-site";
  if (/\b(?:fully remote|remote[- ]first|100% remote)\b/i.test(text)) return "Remote";
  return undefined;
}
