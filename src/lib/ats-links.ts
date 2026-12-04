// Recognizes a job posting link on a hosted applicant-tracking board and
// names the board behind it, in the shape monitored_companies stores. Only
// the URL is read; nothing is fetched here.

import type { AtsType } from "@/lib/types";

export type AtsBoard = {
  atsType: AtsType;
  sourceCompanyKey: string;
  atsSlug?: string;
  /** The board's public listing page. */
  careersUrl: string;
  /** The board's own name for the company, made readable ("acme-robotics" → "Acme Robotics"). */
  companyGuess: string;
};

const IGNORED_SLUGS = new Set(["embed", "api", "v1", "jobs", "job_board", "js", "static", "assets", "careers", "en-us"]);

export function boardFromJobUrl(raw: string): AtsBoard | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
  const first = segments[0]?.toLowerCase() ?? "";
  const board = (atsType: AtsType, slug: string, careersUrl: string, atsSlug: string | undefined = slug): AtsBoard | null =>
    slug && !IGNORED_SLUGS.has(slug.toLowerCase())
      ? { atsType, sourceCompanyKey: slug.toLowerCase(), atsSlug, careersUrl, companyGuess: readable(slug) }
      : null;

  if (/^(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io$/.test(host)) {
    // .../embed/job_app?for=acme&token=123 or .../acme/jobs/123
    const slug = first === "embed" ? (url.searchParams.get("for") ?? "") : first;
    return board("greenhouse", slug, `https://job-boards.greenhouse.io/${slug}`);
  }
  if (/^jobs\.(?:eu\.)?lever\.co$/.test(host)) return board("lever", first, `https://jobs.lever.co/${first}`);
  if (host === "jobs.ashbyhq.com") return board("ashby", first, `https://jobs.ashbyhq.com/${first}`);
  if (host === "jobs.smartrecruiters.com" || host === "careers.smartrecruiters.com") {
    return board("smartrecruiters", first, `https://jobs.smartrecruiters.com/${first}`);
  }
  const workday = host.match(/^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/);
  if (workday) {
    // .../en-US/External/job/... : the site follows an optional locale.
    const site = /^[a-z]{2}-[a-z]{2}$/i.test(segments[0] ?? "") ? segments[1] : segments[0];
    if (!site) return null;
    return board("workday", workday[1], `https://${host}/${site}`, site);
  }

  // Hosted boards synced through the `custom` adapters, keyed by their host.
  if (host.endsWith(".bamboohr.com")) return custom(host.split(".")[0], `https://${host}/careers`);
  if (host.endsWith(".breezy.hr")) return custom(host.split(".")[0], `https://${host}`);
  if (host.endsWith(".recruitee.com")) return custom(host.split(".")[0], `https://${host}`);
  if (host === "ats.rippling.com" && first) return custom(first, `https://ats.rippling.com/${first}`);
  if (host === "jobs.gem.com" && first) return custom(first, `https://jobs.gem.com/${first}`);
  if (host === "apply.workable.com" && first) return custom(first, `https://apply.workable.com/${first}`);
  return null;

  function custom(slug: string, careersUrl: string): AtsBoard | null {
    if (!slug || IGNORED_SLUGS.has(slug.toLowerCase())) return null;
    return { atsType: "custom", sourceCompanyKey: new URL(careersUrl).host + new URL(careersUrl).pathname.replace(/\/$/, ""), careersUrl, companyGuess: readable(slug) };
  }
}

/**
 * One string per board, comparable across how a company was entered: seeded
 * hosted boards carry arbitrary source keys, so the board's own address
 * decides ("ats.rippling.com/shipium" for ".../shipium/jobs").
 */
export function boardIdentity(company: { atsType: AtsType; careersUrl: string; sourceCompanyKey: string; atsSlug?: string | null }) {
  if (company.atsType === "greenhouse" || company.atsType === "lever" || company.atsType === "ashby" || company.atsType === "smartrecruiters") {
    return `${company.atsType}:${(company.atsSlug || company.sourceCompanyKey).toLowerCase()}`;
  }
  try {
    const url = new URL(company.careersUrl);
    const host = url.hostname.toLowerCase();
    const segments = url.pathname.split("/").filter(Boolean);
    if (company.atsType === "workday") {
      const site = /^[a-z]{2}-[a-z]{2}$/i.test(segments[0] ?? "") ? segments[1] : segments[0];
      return `workday:${host.split(".")[0]}/${(company.atsSlug || site || "").toLowerCase()}`;
    }
    const pathKey = /^(?:ats\.rippling\.com|jobs\.gem\.com|apply\.workable\.com)$/.test(host) ? `/${(segments[0] ?? "").toLowerCase()}` : "";
    return `custom:${host}${pathKey}`;
  } catch {
    return `${company.atsType}:${company.sourceCompanyKey.toLowerCase()}`;
  }
}

function readable(slug: string) {
  return slug
    .replace(/[-_]+/g, " ")
    .replace(/\b(?:inc|llc|jobs|careers|hq)\b/gi, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}
