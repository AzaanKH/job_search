// Adds roles from job links the user pastes, such as the employer links in
// Simplify recommendations. Each link is resolved to its hosted board, the
// board is added (or found) on Companies and synced through the usual
// adapter, and the pasted posting is then looked up among what it returned.
// Only employer boards are fetched: never the site the link was copied from.

import { boardFromJobUrl, boardIdentity, type AtsBoard } from "@/lib/ats-links";
import { getDb } from "@/lib/db";
import { syncCompany } from "@/lib/job-board-sync";
import { setCompanyActive, upsertCompany } from "@/lib/job-store";
import type { AtsType } from "@/lib/types";

export const MAX_LINKS = 25;

export type LinkResult = {
  url: string;
  status: "added" | "filtered" | "not_found" | "unsupported" | "failed";
  company?: string;
  title?: string;
  /** Why a found posting is not in Matches, or why the link failed. */
  note?: string;
};

type CompanyRow = { id: number; company: string; atsType: AtsType; careersUrl: string; sourceCompanyKey: string; atsSlug: string | null; active: number };

/** Splits pasted text into distinct links, in order. */
export function parseLinks(text: string) {
  const found = text.match(/https?:\/\/[^\s<>"'),]+/gi) ?? [];
  return [...new Set(found.map((link) => link.replace(/[.;]+$/, "")))];
}

export async function addRolesFromLinks(
  links: string[],
  deps: { sync?: typeof syncCompany } = {}
): Promise<LinkResult[]> {
  if (links.length > MAX_LINKS) throw new Error(`Paste at most ${MAX_LINKS} links at a time`);
  const sync = deps.sync ?? syncCompany;
  const results: LinkResult[] = [];
  const groups = new Map<string, { board: AtsBoard; urls: string[]; company?: CompanyRow }>();

  for (const url of links) {
    let host = "";
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      results.push({ url, status: "unsupported", note: "Not a link" });
      continue;
    }
    if (/(?:^|\.)simplify\.jobs$/.test(host)) {
      results.push({ url, status: "unsupported", note: "A Simplify page. Open it, then paste the employer's apply link instead." });
      continue;
    }
    const board = boardFromJobUrl(url);
    if (!board) {
      // Boards embedded in a company's own site ("careers.acme.com/jobs?gh_jid=1"):
      // a posting the app already has, or a company already on Companies.
      const known = knownPosting(url);
      if (known) {
        results.push(known);
        continue;
      }
      const company = companyForSite(host);
      if (company) {
        const key = `company:${company.id}`;
        const group = groups.get(key) ?? { board: siteBoard(company), urls: [], company };
        group.urls.push(url);
        groups.set(key, group);
        continue;
      }
      results.push({
        url,
        status: "unsupported",
        note: "Not a supported job board (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Rippling, Gem, BambooHR, Workable…). Add the company on Matches instead.",
      });
      continue;
    }
    const key = boardIdentity(board);
    const group = groups.get(key) ?? { board, urls: [] };
    group.urls.push(url);
    groups.set(key, group);
  }

  for (const { board, urls, company: known } of groups.values()) {
    let company: CompanyRow;
    try {
      company = known ?? ensureBoardCompany(board);
      if (!company.active) {
        setCompanyActive(company.id, true);
        company = { ...company, active: 1 };
      }
      await sync(company.id, { detailFetchLimit: 50 });
    } catch (error) {
      const note = error instanceof Error ? error.message : String(error);
      for (const url of urls) results.push({ url, status: "failed", company: board.companyGuess, note });
      continue;
    }
    for (const url of urls) results.push(lookUpPosting(company, url));
  }

  // Keep the order the links were pasted in.
  const order = new Map(links.map((link, index) => [link, index]));
  return results.sort((a, b) => (order.get(a.url) ?? 0) - (order.get(b.url) ?? 0));
}

/** The board's company on Companies, added and switched on if needed. */
export function ensureBoardCompany(board: AtsBoard, name = board.companyGuess, notes = "Added from a pasted job link."): CompanyRow {
  const database = getDb();
  const identity = boardIdentity(board);
  const existing = (database.prepare(`${SELECT_COMPANY} WHERE ats_type = ?`).all(board.atsType) as CompanyRow[]).find(
    (row) => boardIdentity(row) === identity
  );
  if (existing) {
    if (!existing.active) setCompanyActive(existing.id, true);
    return { ...existing, active: 1 };
  }
  const { id } = upsertCompany({
    company: name,
    careersUrl: board.careersUrl,
    atsType: board.atsType,
    sourceCompanyKey: board.sourceCompanyKey,
    atsSlug: board.atsType === "custom" ? undefined : board.atsSlug,
    priority: 2,
    active: true,
    notes,
  });
  return database.prepare(`${SELECT_COMPANY} WHERE id = ?`).get(id) as CompanyRow;
}

const SELECT_COMPANY = `SELECT id, company, ats_type AS atsType, careers_url AS careersUrl, source_company_key AS sourceCompanyKey,
                               ats_slug AS atsSlug, active
                        FROM monitored_companies`;

/** A posting already stored under exactly this link. */
function knownPosting(url: string): LinkResult | null {
  const row = getDb()
    .prepare(
      `SELECT m.title, m.excluded_reason AS excludedReason, COALESCE(m.employer, m.company) AS company, r.status AS recommendation
       FROM monitored_jobs m LEFT JOIN job_recommendations r ON r.monitored_job_id = m.id
       WHERE m.url = ? AND m.closed_at IS NULL
       ORDER BY r.status IS NULL, m.last_seen_at DESC LIMIT 1`
    )
    .get(url) as { title: string; excludedReason: string | null; company: string; recommendation: string | null } | undefined;
  if (!row) return null;
  return row.recommendation
    ? { url, status: "added", company: row.company, title: row.title, note: "Already in Matches." }
    : { url, status: "filtered", company: row.company, title: row.title, note: row.excludedReason ?? "Already saved, below your match threshold." };
}

/** The company on Companies whose careers site is on this host, when exactly one is. */
function companyForSite(host: string): CompanyRow | null {
  const bare = host.replace(/^www\./, "");
  const matches = (getDb().prepare(SELECT_COMPANY).all() as CompanyRow[]).filter((row) => {
    try {
      return new URL(row.careersUrl).hostname.replace(/^www\./, "") === bare;
    } catch {
      return false;
    }
  });
  return matches.length === 1 ? matches[0] : null;
}

function siteBoard(company: CompanyRow): AtsBoard {
  return { ...company, atsSlug: company.atsSlug ?? undefined, companyGuess: company.company };
}

function lookUpPosting(company: CompanyRow, url: string): LinkResult {
  const database = getDb();
  const wanted = comparable(url);
  const rows = database
    .prepare(
      `SELECT m.id, m.title, m.url, m.external_job_id AS externalJobId, m.excluded_reason AS excludedReason,
              m.employer, r.status AS recommendation
       FROM monitored_jobs m LEFT JOIN job_recommendations r ON r.monitored_job_id = m.id
       WHERE m.company_id = ? AND m.closed_at IS NULL`
    )
    .all(company.id) as Array<{ id: number; title: string; url: string; externalJobId: string; excludedReason: string | null; employer: string | null; recommendation: string | null }>;
  const match =
    rows.find((row) => comparable(row.url) === wanted) ??
    // Boards link the same posting from several paths; the posting id is the stable part.
    rows.find((row) => row.externalJobId.length >= 5 && wanted.includes(row.externalJobId.toLowerCase()));
  const name = match?.employer || company.company;
  if (!match) {
    return {
      url,
      status: "not_found",
      company: name,
      note: "The board synced but no open posting matches this link; it may have closed.",
    };
  }
  if (match.recommendation) return { url, status: "added", company: name, title: match.title };
  return {
    url,
    status: "filtered",
    company: name,
    title: match.title,
    note: match.excludedReason ?? "Below your search profiles' match threshold, so it is on Sync health, not Matches.",
  };
}

/** Tracking parameters; anything else ("gh_jid=123") can be the posting's identity. */
const TRACKING_PARAM = /^(?:utm_.*|ref|source|src|gh_src|lever-source|lever-origin|ashby_jid_source|trk|refid)$/i;

function comparable(url: string) {
  try {
    const parsed = new URL(url);
    const params = [...parsed.searchParams.entries()]
      .filter(([name]) => !TRACKING_PARAM.test(name))
      .map(([name, value]) => `${name.toLowerCase()}=${value}`)
      .sort();
    const path = `${parsed.hostname.replace(/^www\./, "")}${parsed.pathname}`.toLowerCase().replace(/\/(?:apply|application)?\/?$/, "");
    return params.length ? `${path}?${params.join("&")}` : path;
  } catch {
    return url.toLowerCase();
  }
}
