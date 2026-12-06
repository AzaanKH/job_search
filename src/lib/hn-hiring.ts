// Hacker News "Who is hiring?" posts in full: what each post offers, and
// where to apply. Posts are fetched and stored by company-signals.ts; this
// module reads them back for the Hacker News page and sorts their links.
//
// Only links are built here. Nothing is fetched from the companies' sites.

import { boardFromJobUrl } from "@/lib/ats-links";
import { getDb } from "@/lib/db";
import { normalizeEmployerKey } from "@/lib/job-identity";
import { employerExclusion } from "@/lib/job-scoring";
import type { LeadStatus } from "@/lib/company-signals";

export type HnLinkKind = "board" | "careers" | "apply" | "email" | "company" | "other";

export type HnLink = { url: string; kind: HnLinkKind; label: string };

const KIND_ORDER: HnLinkKind[] = ["board", "careers", "apply", "email", "company", "other"];

const APPLY_FORM_HOSTS = /(^|\.)(forms\.gle|typeform\.com|tally\.so|jotform\.com|airtable\.com|forms\.office\.com)$/i;
// Job listings hosted by a third party: useful, but not something the app can sync.
const LISTING_HOSTS = /(^|\.)(wellfound\.com|angel\.co|ycombinator\.com|workatastartup\.com|notion\.site|notion\.so|linkedin\.com)$/i;
const CAREERS_PATH = /\b(careers?|jobs?|join|hiring|work-with-us|openings|positions|opportunities|apply)\b/i;

/** Sorts a post's links: hosted job boards, careers pages, apply forms, emails, company sites. */
export function classifyHnLinks(hrefs: string[], text: string): HnLink[] {
  const links = new Map<string, HnLink>();
  for (const raw of hrefs) {
    let url: URL;
    try {
      url = new URL(raw.trim());
    } catch {
      continue;
    }
    if (url.protocol === "mailto:") {
      const address = decodeURIComponent(url.pathname).toLowerCase();
      if (address) links.set(`mailto:${address}`, { url: `mailto:${address}`, kind: "email", label: address });
      continue;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    if (/(^|\.)news\.ycombinator\.com$/i.test(url.hostname)) continue;
    const href = url.toString();
    const host = url.hostname.replace(/^www\./i, "");
    const path = url.pathname.replace(/\/+$/, "");
    let kind: HnLinkKind;
    let label: string;
    if (boardFromJobUrl(href)) {
      kind = "board";
      label = `Job board (${host})`;
    } else if (APPLY_FORM_HOSTS.test(url.hostname) || /docs\.google\.com$/i.test(url.hostname)) {
      kind = "apply";
      label = "Application form";
    } else if (LISTING_HOSTS.test(url.hostname)) {
      kind = "careers";
      label = `Job listing on ${host}`;
    } else if (CAREERS_PATH.test(path) || /^(careers|jobs)\./i.test(host)) {
      kind = "careers";
      label = `Careers page (${host})`;
    } else if (path === "" || path.split("/").length <= 2) {
      kind = "company";
      label = host;
    } else {
      kind = "other";
      label = `${host}${path.length > 40 ? `${path.slice(0, 40)}…` : path}`;
    }
    if (!links.has(href)) links.set(href, { url: href, kind, label });
  }
  for (const address of extractEmails(text)) {
    const key = `mailto:${address}`;
    if (!links.has(key)) links.set(key, { url: key, kind: "email", label: address });
  }
  return [...links.values()].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
}

/** Plain and lightly disguised addresses: jobs@acme.com, "jobs [at] acme [dot] com", "jobs at acme dot com". */
export function extractEmails(text: string): string[] {
  const found = new Set<string>();
  const plain = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,10}\b/gi;
  for (const match of text.matchAll(plain)) found.add(match[0].toLowerCase());
  const disguised =
    /\b([a-z0-9._%+-]+)\s*(?:\[at\]|\(at\)|\{at\}|<at>|\s+at\s+)\s*([a-z0-9-]+(?:\s*(?:\[dot\]|\(dot\)|\{dot\}|\s+dot\s+|\.)\s*[a-z0-9-]+)*\s*(?:\[dot\]|\(dot\)|\{dot\}|\s+dot\s+)\s*([a-z]{2,10}))\b/gi;
  for (const match of text.matchAll(disguised)) {
    const domain = match[2].replace(/\s*(?:\[dot\]|\(dot\)|\{dot\}|\s+dot\s+)\s*/gi, ".").replace(/\s+/g, "");
    found.add(`${match[1]}@${domain}`.toLowerCase());
  }
  return [...found];
}

export type HnHeadline = {
  roles: string[];
  salary?: string;
  employment: string[];
  stage?: string;
};

const ROLE_WORDS =
  /\b(engineers?|developers?|programmers?|scientists?|designers?|researchers?|architects?|sres?|devops|interns?|internships?|analysts?|managers?|leads?|founding|swe|full[- ]?stack|front[- ]?end|back[- ]?end|ml|ai)\b/i;
const EMPLOYMENT = /\b(full[- ]?time|part[- ]?time|contract(?:or)?|intern(?:ship)?s?|new grads?|permanent)\b/gi;
const SALARY = /(\$|€|£)\s?\d|\b\d{2,3}\s?k\b|\bsalary\b|\bequity\b/i;

/** The "Company | Role | Location | ..." first line, broken into what a reader scans for. */
export function describeHnHeadline(headline: string): HnHeadline {
  const segments = headline.split("|").map((segment) => segment.trim()).filter(Boolean);
  const stage = segments[0]?.match(/\(([^)]+)\)/)?.[1];
  const rest = segments.slice(1);
  const salary = rest.find((segment) => SALARY.test(segment));
  // "Full-time, Internships" is an employment type, not a role, though "internships" is a role word.
  const onlyEmployment = (segment: string) => segment.replace(EMPLOYMENT, "").replace(/[\s,/&+]|\band\b/gi, "") === "";
  const roles = rest.filter(
    (segment) => segment !== salary && ROLE_WORDS.test(segment) && !onlyEmployment(segment) && segment.length <= 160
  );
  const employment = [...new Set([...headline.matchAll(EMPLOYMENT)].map((match) => match[0].toLowerCase().replace(/\s+/g, "-")))];
  return { roles, salary, employment, stage };
}

export type WhereToApply = { kind: HnLinkKind | "post"; url: string; label: string; note: string };

/** The best first step for a post, from its sorted links. */
export function whereToApply(links: HnLink[], hnUrl: string): WhereToApply {
  const first = links[0];
  if (!first || first.kind === "other") {
    return { kind: "post", url: hnUrl, label: "Read the post", note: "No careers link or email in the post: follow its instructions, or search for the company's careers page." };
  }
  const notes: Record<HnLinkKind, string> = {
    board: "The company's own job board. Track it to get its roles in Matches.",
    careers: "The careers page the post links to.",
    apply: "The post asks you to apply through this form.",
    email: "Email this address with a short note and your resume; a person at the company reads it.",
    company: "The company's site; look for Careers or Jobs there, or email if the post names an address.",
    other: "",
  };
  return { kind: first.kind, url: first.url, label: first.label, note: notes[first.kind] };
}

/** A web search for the company's careers page: a link for the browser, never fetched here. */
export function careersSearchUrl(company: string) {
  return `https://www.google.com/search?q=${encodeURIComponent(`"${company}" careers`)}`;
}

export type HnPost = {
  id: number;
  company: string;
  companyKey: string;
  thread: string | null;
  postedAt: number;
  author: string | null;
  headline: string;
  roles: string[];
  salary?: string;
  employment: string[];
  stage?: string;
  location: string | null;
  local: boolean;
  remote: boolean;
  entryLevel: boolean;
  body: string;
  links: HnLink[];
  hnUrl: string;
  whereToApply: WhereToApply;
  careersSearchUrl: string;
  status: LeadStatus;
  onCompanies: boolean;
};

export type HnArea = "local" | "local_remote" | "all";
export const HN_AREAS: HnArea[] = ["local_remote", "local", "all"];

export type HnFilters = {
  /** Thread month ("December 2026"); omitted means every stored thread. */
  thread?: string;
  area?: HnArea;
  entryLevelOnly?: boolean;
  /** Matched against the company, the first line, and the post text. */
  query?: string;
  /** Include posts from companies you dismissed on Leads. */
  includeDismissed?: boolean;
  limit?: number;
};

type Row = {
  id: number;
  company: string;
  companyKey: string;
  signalAt: number;
  headline: string;
  detail: string | null;
  location: string | null;
  local: number;
  remote: number;
  entryLevel: number;
  url: string;
  website: string | null;
  status: LeadStatus;
  body: string | null;
  linksJson: string | null;
  thread: string | null;
  author: string | null;
};

export function listHnPosts(filters: HnFilters = {}): HnPost[] {
  const database = getDb();
  const rows = database
    .prepare(
      `SELECT id, company, company_key AS companyKey, signal_at AS signalAt, headline, detail, location, local, remote,
              entry_level AS entryLevel, url, website, status, body, links_json AS linksJson, thread, author
       FROM company_signals WHERE source = 'hn' ORDER BY signal_at DESC`
    )
    .all() as Row[];
  const onCompanies = new Set(
    (database.prepare("SELECT company FROM monitored_companies").all() as Array<{ company: string }>).map((row) =>
      normalizeEmployerKey(row.company)
    )
  );
  const query = filters.query?.trim().toLowerCase();
  const area = filters.area ?? "all";

  return rows
    .filter((row) => !filters.thread || row.thread === filters.thread)
    .filter((row) => filters.includeDismissed || row.status !== "dismissed")
    .filter((row) => (area === "local" ? !!row.local : area === "local_remote" ? !!row.local || !!row.remote : true))
    .filter((row) => !filters.entryLevelOnly || !!row.entryLevel)
    // Defense contractors, staffing agencies and consultancies stay out here too.
    .filter((row) => !employerExclusion(row.companyKey, row.headline))
    .filter((row) => !query || `${row.company}\n${row.headline}\n${row.body ?? row.detail ?? ""}`.toLowerCase().includes(query))
    .slice(0, filters.limit ?? 300)
    .map((row) => toPost(row, onCompanies.has(row.companyKey)));
}

function toPost(row: Row, onCompanies: boolean): HnPost {
  const stored = parseLinks(row.linksJson);
  // Posts stored before full text was kept have only an excerpt and one link.
  const links = stored ?? classifyHnLinks(row.website ? [row.website] : [], row.detail ?? "");
  const headline = describeHnHeadline(row.headline);
  return {
    id: row.id,
    company: row.company,
    companyKey: row.companyKey,
    thread: row.thread,
    postedAt: row.signalAt,
    author: row.author,
    headline: row.headline,
    ...headline,
    location: row.location,
    local: !!row.local,
    remote: !!row.remote,
    entryLevel: !!row.entryLevel,
    body: row.body ?? row.detail ?? "",
    links,
    hnUrl: row.url,
    whereToApply: whereToApply(links, row.url),
    careersSearchUrl: careersSearchUrl(row.company),
    status: row.status,
    onCompanies,
  };
}

function parseLinks(value: string | null): HnLink[] | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? (parsed as HnLink[]) : null;
  } catch {
    return null;
  }
}

/** Stored threads, newest first, with how many posts each has. */
export function listHnThreads(): Array<{ thread: string; posts: number }> {
  return getDb()
    .prepare(
      `SELECT thread, COUNT(*) AS posts FROM company_signals
       WHERE source = 'hn' AND thread IS NOT NULL GROUP BY thread ORDER BY MAX(signal_at) DESC`
    )
    .all() as Array<{ thread: string; posts: number }>;
}

/** "Ask HN: Who is hiring? (December 2026)" → "December 2026". */
export function threadMonth(title: string) {
  return title.match(/\(([^)]+)\)\s*$/)?.[1] ?? title;
}
