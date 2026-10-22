// Identity helpers shared by every ingestion path. Keys produced here decide
// which source records collapse into one canonical job, so they are strict:
// a strong key (ATS posting id, employer requisition, normalized application
// URL) auto-merges, while title/location similarity only flags for review.

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "ref",
  "referrer",
  "source",
  "src",
  "gh_src",
  "lever-source",
  "lever-origin",
  "lever-via",
  "trk",
  "trackingid",
  "fbclid",
  "gclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "_hsenc",
  "_hsmi",
  "iis",
  "iisn",
  "ccuid",
  "codes",
  "simplify",
]);

const EMPLOYER_SUFFIXES =
  /\b(incorporated|inc|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|sa|holdings?|group|technologies|technology)\b\.?/g;

export function normalizeEmployerKey(name: string) {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/\([^)]*\)/g, " ");
  const stripped = base.replace(EMPLOYER_SUFFIXES, " ");
  const key = collapse(stripped);
  return key || collapse(base);
}

export function normalizeTitleKey(title: string) {
  return collapse(
    title
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/\b(sr)\b\.?/g, "senior")
      .replace(/\b(jr)\b\.?/g, "junior")
      .replace(/\b(swe)\b/g, "software engineer")
      .replace(/\b(sde)\b/g, "software development engineer")
  );
}

/**
 * Normalizes an application URL for equality matching. Host case, `www.`,
 * fragments, trailing slashes, and known tracking parameters are discarded.
 * Every other query parameter is kept (sorted) because many boards identify
 * the role in the query string (`gh_jid`, `jobId`, `jk`, ...).
 */
export function normalizeApplicationUrl(rawUrl: string) {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  let pathname = decodeSafe(url.pathname).replace(/\/+$/, "");
  // Application sub-pages identify the same posting as the overview page.
  if (/(^|\.)(lever\.co|ashbyhq\.com)$/.test(host)) {
    pathname = pathname.replace(/\/(apply|application)$/i, "");
  }
  if (/myworkdayjobs\.com$/.test(host)) {
    pathname = pathname
      .replace(/\/(apply|apply\/.*)$/i, "")
      .replace(/^\/[a-z]{2}-[A-Z]{2}(?=\/)/, "");
  }

  const params = [...url.searchParams.entries()]
    .filter(([key]) => !TRACKING_PARAMS.has(key.toLowerCase()) && !key.toLowerCase().startsWith("utm_"))
    .sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv));
  const query = params.length
    ? `?${params.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&")}`
    : "";

  return `${host}${pathname}${query}`;
}

/**
 * Derives a board-specific posting identity from a URL. These keys let an
 * aggregator listing (for example Simplify) find the record that a direct ATS
 * sync already stored.
 */
export function atsKeyFromUrl(rawUrl: string) {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);

  const ghJid = url.searchParams.get("gh_jid");
  if (ghJid && /^\d+$/.test(ghJid)) return `greenhouse:${ghJid}`;
  if (/greenhouse\.io$/.test(host)) {
    const jobsIndex = segments.indexOf("jobs");
    const id = jobsIndex >= 0 ? segments[jobsIndex + 1] : undefined;
    if (id && /^\d+$/.test(id)) return `greenhouse:${id}`;
    const tokenId = url.searchParams.get("token");
    if (tokenId && /^\d+$/.test(tokenId)) return `greenhouse:${tokenId}`;
  }

  if (/(^|\.)lever\.co$/.test(host) && segments.length >= 2 && isUuid(segments[1])) {
    return `lever:${segments[1].toLowerCase()}`;
  }

  if (/(^|\.)ashbyhq\.com$/.test(host) && segments.length >= 2 && isUuid(segments[1])) {
    return `ashby:${segments[1].toLowerCase()}`;
  }

  if (/myworkdayjobs\.com$/.test(host)) {
    const tenant = host.split(".")[0];
    const last = segments.at(-1) === "apply" ? segments.at(-2) : segments.at(-1);
    const requisition = last?.match(/_([A-Za-z0-9-]+)$/)?.[1];
    if (tenant && requisition && isPlausibleRequisition(requisition)) {
      return `workday:${tenant}:${requisition.toLowerCase()}`;
    }
  }

  if (/smartrecruiters\.com$/.test(host)) {
    const posting = segments.find((segment) => /^\d{9,}(-|$)/.test(segment));
    const id = posting?.match(/^(\d{9,})/)?.[1];
    if (id) return `smartrecruiters:${id}`;
  }

  return null;
}

/** Board identity for a record stored by a direct ATS sync. */
export function atsKeyFromSource(input: {
  atsType: string;
  externalJobId: string;
  requisitionId?: string | null;
  url: string;
}) {
  const external = input.externalJobId.trim();
  if (input.atsType === "greenhouse" && /^\d+$/.test(external)) {
    return `greenhouse:${external}`;
  }
  if ((input.atsType === "lever" || input.atsType === "ashby") && isUuid(external)) {
    return `${input.atsType}:${external.toLowerCase()}`;
  }
  if (input.atsType === "smartrecruiters" && /^\d{9,}$/.test(external)) {
    return `smartrecruiters:${external}`;
  }
  // Workday and custom sources: derive from the canonical posting URL.
  return atsKeyFromUrl(input.url);
}

export function requisitionKey(employerKey: string, requisitionId?: string | null) {
  const value = requisitionId?.trim();
  if (!employerKey || !value || !isPlausibleRequisition(value)) return null;
  return `req:${employerKey}:${value.toLowerCase()}`;
}

/** Rejects placeholder requisition ids such as `0`, `N/A`, or `TBD`. */
export function isPlausibleRequisition(value: string) {
  const trimmed = value.trim();
  if (trimmed.length < 3 || trimmed.length > 64) return false;
  if (/^0+$/.test(trimmed)) return false;
  if (/^(n\/?a|none|null|tbd|unknown|req)$/i.test(trimmed)) return false;
  return /[0-9]/.test(trimmed);
}

export type IdentityKeyInput = {
  employerKey: string;
  atsType?: string;
  externalJobId?: string;
  requisitionId?: string | null;
  url: string;
};

/** Strong keys in priority order: ATS id, employer requisition, URL. */
export function strongIdentityKeys(input: IdentityKeyInput) {
  const keys: string[] = [];
  const ats = input.atsType && input.externalJobId
    ? atsKeyFromSource({
        atsType: input.atsType,
        externalJobId: input.externalJobId,
        requisitionId: input.requisitionId,
        url: input.url,
      })
    : atsKeyFromUrl(input.url);
  if (ats) keys.push(ats);
  const requisition = requisitionKey(input.employerKey, input.requisitionId);
  if (requisition) keys.push(requisition);
  const url = normalizeApplicationUrl(input.url);
  if (url) keys.push(`url:${url}`);
  return Array.from(new Set(keys));
}

/** Token-set Jaccard similarity over normalized titles. */
export function titleSimilarity(left: string, right: string) {
  const a = new Set(normalizeTitleKey(left).split(" ").filter(Boolean));
  const b = new Set(normalizeTitleKey(right).split(" ").filter(Boolean));
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

// Words that set a role's level. Titles that differ in any of them are
// different jobs even when the employer files them under one requisition.
const LEVEL_TOKENS = new Set([
  "intern", "junior", "associate", "senior", "staff", "principal", "lead", "distinguished", "fellow",
  "manager", "director", "head", "vp", "chief", "i", "ii", "iii", "iv", "v",
]);
const SAME_ROLE_SIMILARITY = 0.8;

/**
 * Whether two titles name the same role, e.g. one requisition posted in
 * several locations ("Backend Engineer (NYC)" / "Backend Engineer, Remote").
 * Some employers reuse a requisition id across distinct postings, so a shared
 * requisition is only trusted when this holds. Parenthesised qualifiers and
 * gender markers ("m/f/d") are ignored; level words must match exactly.
 */
export function sameRoleTitle(left: string, right: string) {
  const a = coreTitleTokens(left);
  const b = coreTitleTokens(right);
  if (a.length === 0 || b.length === 0) return normalizeTitleKey(left) === normalizeTitleKey(right);
  const levels = (tokens: string[]) => tokens.filter((token) => LEVEL_TOKENS.has(token)).sort().join(" ");
  if (levels(a) !== levels(b)) return false;
  return titleSimilarity(a.join(" "), b.join(" ")) >= SAME_ROLE_SIMILARITY;
}

function coreTitleTokens(title: string) {
  const stripped = title
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\b[mfwhd]\s*\/\s*[mfwhd](?:\s*\/\s*[mfwhd])?\b/gi, " ");
  return [...new Set(normalizeTitleKey(stripped).split(" ").filter(Boolean))];
}

export function isUuid(value: string | undefined) {
  return !!value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function collapse(value: string) {
  return value.replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function decodeSafe(value: string) {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}
