// Who is hiring, or about to: company-level signals from two free, public
// sources, grouped into leads.
//
// - Hacker News "Ask HN: Who is hiring?" threads, through the Algolia HN API.
//   Each top-level comment is one company's post.
// - SEC Form D notices: a company raising money files one within 15 days of
//   the first sale. EDGAR full-text search finds them by state; the filing's
//   XML gives the amount sold, industry and officers. SEC requires automated
//   clients to identify themselves, so this source needs SEC_USER_AGENT.
//
// Signals are evidence about a company, not job postings: tracking a lead
// adds the company's own job board on Companies, and the board's postings
// flow into Matches through the usual sync.

import { classifyHnLinks, threadMonth, type HnLink } from "@/lib/hn-hiring";
import { boardFromJobUrl } from "@/lib/ats-links";
import { getDb } from "@/lib/db";
import { htmlToText } from "@/lib/html-text";
import { normalizeEmployerKey } from "@/lib/job-identity";
import { ensureBoardCompany } from "@/lib/job-links";
import { upsertCompany } from "@/lib/job-store";
import { locationAreasOf } from "@/lib/location-area";
import { money } from "@/lib/money";

const DAY_MS = 86_400_000;
/** The sync runs hourly; these sources change daily at most. */
const REFRESH_MS = 12 * 60 * 60 * 1000;
const HN_API = "https://hn.algolia.com/api/v1";
const EDGAR_SEARCH = "https://efts.sec.gov/LATEST/search-index";
/** SEC asks for at most 10 requests a second. */
const SEC_REQUEST_GAP_MS = 150;

export type SignalSource = "hn" | "form_d";
export type LeadStatus = "new" | "tracked" | "dismissed";

export type SignalInput = {
  source: SignalSource;
  externalId: string;
  company: string;
  signalAt: number;
  headline: string;
  detail?: string;
  location?: string;
  local: boolean;
  remote: boolean;
  entryLevel: boolean;
  url: string;
  website?: string;
  amountRaised?: number;
  industry?: string;
  /** HN only: the whole post, every link sorted, the thread month, the poster. */
  body?: string;
  links?: HnLink[];
  thread?: string;
  author?: string;
};

// ---------------------------------------------------------------------------
// Hacker News

export type HnComment = { id: number; created_at_i: number; text: string | null; author?: string | null };

const ENTRY_LEVEL = /\b(?:interns?|internships?|new[- ]grads?|junior|entry[- ]level|early[- ]career|recent (?:college )?grad(?:uate)?s?)\b/i;
const SEATTLE_AREA_TEXT = /\b(?:seattle|bellevue|redmond|kirkland|bothell|issaquah|tacoma|everett|puget sound)\b/i;
const LOCATION_SEGMENT =
  /\b(?:remote|onsite|on-site|in[- ]office|hybrid|worldwide|usa?|united states|canada|europe|emea|uk|london|berlin|nyc|new york|sf|san francisco|bay area|seattle|bellevue|austin|boston|chicago|denver|los angeles|toronto)\b|,\s*[A-Z]{2}\b/i;

/** One "Who is hiring?" post as a signal, or null when it does not follow the "Company | ..." form. */
export function parseHnPost(comment: HnComment, thread?: string): SignalInput | null {
  if (!comment.text) return null;
  const firstBreak = comment.text.search(/<p>/i);
  const headline = htmlToText(firstBreak < 0 ? comment.text : comment.text.slice(0, firstBreak)).replace(/\s+/g, " ").trim();
  const segments = headline.split("|").map((segment) => segment.trim()).filter(Boolean);
  if (segments.length < 2) return null;

  const stage = segments[0].match(/\(([^)]+)\)/)?.[1];
  const company = segments[0]
    .replace(/\([^)]*\)/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[\s:,-]+$/, "")
    .trim();
  if (!company || company.length > 60) return null;

  const text = htmlToText(comment.text);
  const places = segments.slice(1).filter((segment) => LOCATION_SEGMENT.test(segment) && segment.length <= 80);
  const links = [...comment.text.matchAll(/href="([^"]+)"/gi)]
    .map((match) => htmlToText(match[1]))
    .filter((link) => /^https?:\/\//i.test(link) && !/ycombinator\.com/i.test(link));
  const body = text.slice(headline.length).trim();
  // HN separates paragraphs with a bare <p>; keep them as blank lines.
  const fullText = htmlToText(comment.text.replace(/<p>/gi, "\n\n"));

  return {
    source: "hn",
    externalId: String(comment.id),
    company,
    signalAt: comment.created_at_i * 1000,
    headline,
    detail: [stage ? `Stage: ${stage}.` : "", body.slice(0, 400)].filter(Boolean).join(" "),
    location: places.join(" | ") || undefined,
    local: locationAreasOf(places).washington || SEATTLE_AREA_TEXT.test(text),
    remote: remoteForUs(headline),
    entryLevel: ENTRY_LEVEL.test(text),
    url: `https://news.ycombinator.com/item?id=${comment.id}`,
    // A hosted job board beats a homepage: tracking can sync it directly.
    website: links.find((link) => boardFromJobUrl(link)) ?? links[0],
    body: fullText,
    links: classifyHnLinks(
      [...comment.text.matchAll(/href="([^"]+)"/gi)].map((match) => htmlToText(match[1])),
      fullText
    ),
    thread,
    author: comment.author ?? undefined,
  };
}

const NON_US_REGION =
  /\b(?:uk|united kingdom|canada|europe|eu|emea|apac|latam|india|germany|france|netherlands|switzerland|zurich|berlin|london|amsterdam|toronto|australia|brazil|cet|gmt)\b/i;

/** Remote work open to someone in the US: "REMOTE (US)", "Remote (Global)", not "REMOTE (UK)". */
export function remoteForUs(headline: string) {
  const segments = headline.split("|").filter((segment) => /\bremote\b/i.test(segment));
  return segments.some((segment) => /\b(?:us|usa|united states|u\.s\.|americas|north america|global|worldwide|anywhere)\b/i.test(segment) || !NON_US_REGION.test(segment));
}

async function fetchHnSignals(threads = 2): Promise<{ threads: string[]; signals: SignalInput[] }> {
  const search = (await getJson(`${HN_API}/search_by_date?tags=story,author_whoishiring&hitsPerPage=10`)) as {
    hits?: Array<{ objectID: string; title?: string }>;
  };
  const hiring = (search.hits ?? []).filter((hit) => /^Ask HN: Who is hiring\?/i.test(hit.title ?? "")).slice(0, threads);
  const signals: SignalInput[] = [];
  for (const thread of hiring) {
    const item = (await getJson(`${HN_API}/items/${thread.objectID}`, {}, 60_000)) as { children?: HnComment[] };
    for (const comment of item.children ?? []) {
      const signal = parseHnPost(comment, thread.title ? threadMonth(thread.title) : undefined);
      if (signal) signals.push(signal);
    }
  }
  return { threads: hiring.map((thread) => thread.title ?? thread.objectID), signals };
}

// ---------------------------------------------------------------------------
// SEC Form D

export type FormDFiling = {
  entityName: string;
  city?: string;
  state?: string;
  industry?: string;
  amountSold?: number;
  offeringAmount?: number;
  firstSale?: string;
  yearOfInc?: string;
  isAmendment: boolean;
  officers: string[];
};

const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim();

export function parseFormDXml(xml: string): FormDFiling | null {
  const issuer = tag(xml, "primaryIssuer");
  const entityName = issuer && tag(issuer, "entityName");
  if (!issuer || !entityName) return null;
  const amount = (value: string | undefined) => (value && /^\d+$/.test(value) ? Number(value) : undefined);
  const officers = [...xml.matchAll(/<relatedPersonInfo>([\s\S]*?)<\/relatedPersonInfo>/g)]
    .filter((match) => /Executive Officer/.test(match[1]))
    .map((match) => [tag(match[1], "firstName"), tag(match[1], "lastName")].filter(Boolean).join(" "))
    .filter(Boolean);
  return {
    entityName: decodeXml(entityName),
    city: tag(issuer, "city"),
    state: tag(issuer, "stateOrCountry"),
    industry: tag(xml, "industryGroupType"),
    amountSold: amount(tag(xml, "totalAmountSold")),
    offeringAmount: amount(tag(xml, "totalOfferingAmount")),
    firstSale: tag(tag(xml, "dateOfFirstSale") ?? "", "value"),
    yearOfInc: tag(tag(issuer, "yearOfInc") ?? "", "value"),
    isAmendment: tag(xml, "isAmendment") === "true",
    officers: officers.map(decodeXml),
  };
}

/** Industries worth showing a software engineer by default. */
export const TECH_INDUSTRIES = new Set(["Computers", "Telecommunications", "Other Technology", "Business Services"]);

type EdgarHit = {
  _source: {
    adsh: string;
    ciks: string[];
    display_names: string[];
    file_date: string;
    biz_locations?: string[];
    biz_states?: string[];
    items?: string[];
  };
};

/** Pooled funds file Form D under the 3(c) exemptions; they are not employers. */
export function isFundFiling(hit: Pick<EdgarHit["_source"], "items" | "display_names">) {
  if ((hit.items ?? []).some((item) => item.startsWith("3C"))) return true;
  return /\b(?:fund|funds|series of|spv|feeder|holdings? lp|l\.?p\.?)\s*(?:\(cik|$)/i.test(hit.display_names[0] ?? "");
}

async function fetchFormDSignals(options: { userAgent: string; states: string[]; since: Date; known: Set<string> }) {
  const headers = { "User-Agent": options.userAgent };
  const startdt = options.since.toISOString().slice(0, 10);
  const enddt = new Date().toISOString().slice(0, 10);
  const signals: SignalInput[] = [];
  let searched = 0;
  let funds = 0;

  for (const state of options.states) {
    for (let from = 0; from < 2000; from += 100) {
      const page = (await getJson(
        `${EDGAR_SEARCH}?forms=D&locationCodes=${encodeURIComponent(state)}&dateRange=custom&startdt=${startdt}&enddt=${enddt}&from=${from}`,
        headers
      )) as { hits?: { total?: { value?: number }; hits?: EdgarHit[] } };
      const hits = page.hits?.hits ?? [];
      for (const { _source: hit } of hits) {
        searched += 1;
        if (options.known.has(hit.adsh)) continue;
        if (isFundFiling(hit)) {
          funds += 1;
          continue;
        }
        const cik = String(Number(hit.ciks[0]));
        const folder = `https://www.sec.gov/Archives/edgar/data/${cik}/${hit.adsh.replace(/-/g, "")}`;
        await sleep(SEC_REQUEST_GAP_MS);
        const filing = parseFormDXml(await getText(`${folder}/primary_doc.xml`, headers));
        if (!filing || filing.industry === "Pooled Investment Fund") {
          funds += 1;
          continue;
        }
        const name = (hit.display_names[0] ?? filing.entityName).replace(/\s*\(CIK[^)]*\)\s*$/, "").trim();
        const location = hit.biz_locations?.[0] ?? [filing.city, filing.state].filter(Boolean).join(", ");
        const raised = filing.amountSold ? `Raised ${money(filing.amountSold)}` : "Filed to raise money";
        signals.push({
          source: "form_d",
          externalId: hit.adsh,
          company: name,
          signalAt: Date.parse(`${hit.file_date}T12:00:00Z`),
          headline: `${raised}${filing.isAmendment ? " (amended filing)" : ""}${filing.industry ? `, ${filing.industry.toLowerCase()}` : ""}`,
          detail: [
            filing.offeringAmount ? `Offering ${money(filing.offeringAmount)}.` : "",
            filing.firstSale ? `First sale ${filing.firstSale}.` : "",
            filing.yearOfInc ? `Incorporated ${filing.yearOfInc}.` : "",
            filing.officers.length ? `Officers: ${filing.officers.slice(0, 4).join(", ")}.` : "",
          ]
            .filter(Boolean)
            .join(" "),
          location,
          local: locationAreasOf([location]).washington,
          remote: false,
          entryLevel: false,
          url: `${folder}/${hit.adsh}-index.htm`,
          amountRaised: filing.amountSold,
          industry: filing.industry,
        });
      }
      const total = page.hits?.total?.value ?? 0;
      if (hits.length < 100 || from + 100 >= total) break;
      await sleep(SEC_REQUEST_GAP_MS);
    }
  }
  return { searched, funds, signals };
}

export function formDConfigFromEnv(env: Record<string, string | undefined> = process.env) {
  const userAgent = env.SEC_USER_AGENT?.trim();
  // SEC rejects automated requests that do not name a contact.
  if (!userAgent || !/@/.test(userAgent)) return null;
  const states = (env.FORM_D_STATES?.trim() || "WA").split(",").map((state) => state.trim().toUpperCase()).filter(Boolean);
  const lookback = Number(env.FORM_D_LOOKBACK_DAYS ?? 60);
  return { userAgent, states, lookbackDays: Number.isFinite(lookback) && lookback > 0 ? lookback : 60 };
}

// ---------------------------------------------------------------------------
// Storage

export function storeSignals(signals: SignalInput[], now = Date.now()) {
  const database = getDb();
  const priorStatus = database.prepare(
    `SELECT status FROM company_signals WHERE company_key = ? AND status <> 'new' ORDER BY updated_at DESC LIMIT 1`
  );
  const insert = database.prepare(
    `INSERT INTO company_signals (created_at, updated_at, source, external_id, company, company_key, signal_at, headline, detail,
                                  location, local, remote, entry_level, url, website, amount_raised, industry, status,
                                  body, links_json, thread, author)
     VALUES (@now, @now, @source, @externalId, @company, @companyKey, @signalAt, @headline, @detail,
             @location, @local, @remote, @entryLevel, @url, @website, @amountRaised, @industry, @status,
             @body, @linksJson, @thread, @author)
     ON CONFLICT(source, external_id) DO UPDATE SET
       updated_at = excluded.updated_at, headline = excluded.headline, detail = excluded.detail,
       location = excluded.location, local = excluded.local, remote = excluded.remote,
       entry_level = excluded.entry_level, website = excluded.website,
       body = COALESCE(excluded.body, body), links_json = COALESCE(excluded.links_json, links_json),
       thread = COALESCE(excluded.thread, thread), author = COALESCE(excluded.author, author)`
  );
  const exists = database.prepare("SELECT 1 FROM company_signals WHERE source = ? AND external_id = ?");
  let added = 0;
  database.transaction(() => {
    for (const signal of signals) {
      const companyKey = normalizeEmployerKey(signal.company);
      if (!companyKey) continue;
      if (!exists.get(signal.source, signal.externalId)) added += 1;
      // A decision about a company carries over to its later signals.
      const status = (priorStatus.get(companyKey) as { status: LeadStatus } | undefined)?.status ?? "new";
      // The links array is stored as JSON below, not bound as a parameter.
      const { links, ...fields } = signal;
      insert.run({
        now,
        ...fields,
        companyKey,
        detail: signal.detail ?? null,
        location: signal.location ?? null,
        local: signal.local ? 1 : 0,
        remote: signal.remote ? 1 : 0,
        entryLevel: signal.entryLevel ? 1 : 0,
        website: signal.website ?? null,
        amountRaised: signal.amountRaised ?? null,
        industry: signal.industry ?? null,
        status,
        body: signal.body ?? null,
        linksJson: links ? JSON.stringify(links) : null,
        thread: signal.thread ?? null,
        author: signal.author ?? null,
      });
    }
  })();
  return added;
}

export type SignalsReport = {
  hn: { threads: string[]; posts: number; added: number } | { skipped: string } | { error: string };
  formD: { searched: number; funds: number; added: number } | { skipped: string } | { error: string };
};

/** Refreshes both sources, each at most twice a day unless forced. */
export async function syncCompanySignals(options: { force?: boolean; now?: number } = {}): Promise<SignalsReport> {
  const now = options.now ?? Date.now();
  const report: SignalsReport = { hn: { skipped: "checked recently" }, formD: { skipped: "checked recently" } };

  if (options.force || isDue("signals:hn:last_run", now)) {
    try {
      const { threads, signals } = await fetchHnSignals();
      report.hn = { threads, posts: signals.length, added: storeSignals(signals, now) };
      markRun("signals:hn:last_run", now);
    } catch (error) {
      report.hn = { error: errorMessage(error) };
    }
  }

  const config = formDConfigFromEnv();
  if (!config) {
    report.formD = { skipped: "Set SEC_USER_AGENT (a name and contact email) in .env.local to read Form D filings" };
  } else if (options.force || isDue("signals:form_d:last_run", now)) {
    try {
      const last = lastRun("signals:form_d:last_run");
      const since = new Date(last ? last - 3 * DAY_MS : now - config.lookbackDays * DAY_MS);
      const known = new Set(
        (getDb().prepare("SELECT external_id AS id FROM company_signals WHERE source = 'form_d'").all() as Array<{ id: string }>).map(
          (row) => row.id
        )
      );
      const result = await fetchFormDSignals({ userAgent: config.userAgent, states: config.states, since, known });
      report.formD = { searched: result.searched, funds: result.funds, added: storeSignals(result.signals, now) };
      markRun("signals:form_d:last_run", now);
    } catch (error) {
      report.formD = { error: errorMessage(error) };
    }
  }
  return report;
}

// ---------------------------------------------------------------------------
// Leads: signals grouped by company

export type LeadSignal = {
  id: number;
  source: SignalSource;
  signalAt: number;
  headline: string;
  detail: string | null;
  location: string | null;
  url: string;
  website: string | null;
  amountRaised: number | null;
  industry: string | null;
  entryLevel: boolean;
  local: boolean;
  remote: boolean;
};

export type Lead = {
  companyKey: string;
  company: string;
  status: LeadStatus;
  latestAt: number;
  local: boolean;
  remote: boolean;
  entryLevel: boolean;
  /** Largest Form D amount sold in the window; amendments restate a running total, so they are not summed. */
  raised: number;
  sources: SignalSource[];
  website: string | null;
  /** Already on Companies under this name. */
  onCompanies: boolean;
  signals: LeadSignal[];
};

export type LeadArea = "local" | "local_remote" | "all";
export const LEAD_AREAS: LeadArea[] = ["local_remote", "local", "all"];

export type LeadFilters = {
  status?: LeadStatus;
  /** "local": Washington and the Seattle area; "local_remote" adds remote work open to the US. */
  area?: LeadArea;
  source?: SignalSource | "all";
  entryLevelOnly?: boolean;
  /** Form D signals outside technology industries are hidden unless false. */
  techOnly?: boolean;
  sinceDays?: number;
  limit?: number;
  now?: number;
};

export function listLeads(filters: LeadFilters = {}): Lead[] {
  const now = filters.now ?? Date.now();
  const database = getDb();
  const rows = database
    .prepare(
      `SELECT id, source, company, company_key AS companyKey, signal_at AS signalAt, headline, detail, location, local, remote,
              entry_level AS entryLevel, url, website, amount_raised AS amountRaised, industry, status
       FROM company_signals
       WHERE status = ? AND signal_at >= ?
       ORDER BY signal_at DESC`
    )
    .all(filters.status ?? "new", now - (filters.sinceDays ?? 90) * DAY_MS) as Array<
    Omit<LeadSignal, "entryLevel" | "local" | "remote"> & {
      company: string;
      companyKey: string;
      status: LeadStatus;
      entryLevel: number;
      local: number;
      remote: number;
    }
  >;
  const tracked = new Set(
    (database.prepare("SELECT company FROM monitored_companies").all() as Array<{ company: string }>).map((row) =>
      normalizeEmployerKey(row.company)
    )
  );

  const leads = new Map<string, Lead>();
  for (const row of rows) {
    if (filters.source && filters.source !== "all" && row.source !== filters.source) continue;
    if (row.source === "form_d" && filters.techOnly !== false && !TECH_INDUSTRIES.has(row.industry ?? "")) continue;
    const signal: LeadSignal = {
      id: row.id,
      source: row.source,
      signalAt: row.signalAt,
      headline: row.headline,
      detail: row.detail,
      location: row.location,
      url: row.url,
      website: row.website,
      amountRaised: row.amountRaised,
      industry: row.industry,
      entryLevel: !!row.entryLevel,
      local: !!row.local,
      remote: !!row.remote,
    };
    const lead =
      leads.get(row.companyKey) ??
      ({
        companyKey: row.companyKey,
        company: row.company,
        status: row.status,
        latestAt: row.signalAt,
        local: false,
        remote: false,
        entryLevel: false,
        raised: 0,
        sources: [],
        website: null,
        onCompanies: tracked.has(row.companyKey),
        signals: [],
      } satisfies Lead);
    // Companies write their own name in an HN post; filings use the legal
    // name, often in capitals ("HARBOR LABS INC").
    if (signal.source === "hn" && !lead.sources.includes("hn")) lead.company = row.company;
    lead.signals.push(signal);
    lead.local ||= signal.local;
    lead.remote ||= signal.remote;
    lead.entryLevel ||= signal.entryLevel;
    lead.raised = Math.max(lead.raised, signal.amountRaised ?? 0);
    lead.website ??= signal.website;
    if (!lead.sources.includes(signal.source)) lead.sources.push(signal.source);
    leads.set(row.companyKey, lead);
  }

  return [...leads.values()]
    .filter((lead) => !filters.entryLevelOnly || lead.entryLevel)
    .filter((lead) => (filters.area === "local" ? lead.local : filters.area === "local_remote" ? lead.local || lead.remote : true))
    .sort((a, b) => leadRank(b, now) - leadRank(a, now) || b.latestAt - a.latestAt)
    .slice(0, filters.limit ?? 150);
}

/** Near home first, then open to new grads, then funded, then fresh. */
function leadRank(lead: Lead, now: number) {
  const ageDays = (now - lead.latestAt) / DAY_MS;
  return (
    (lead.local ? 4 : 0) +
    (lead.entryLevel ? 3 : 0) +
    (lead.raised >= 1_000_000 ? 2 : lead.raised >= 100_000 ? 1 : 0) +
    (lead.sources.length > 1 ? 1 : 0) +
    Math.max(0, 2 - ageDays / 30)
  );
}

export function setLeadStatus(companyKey: string, status: LeadStatus, now = Date.now()) {
  const result = getDb()
    .prepare("UPDATE company_signals SET status = ?, updated_at = ? WHERE company_key = ?")
    .run(status, now, companyKey);
  if (!result.changes) throw new Error("Lead not found");
}

/**
 * Puts a lead's company on Companies. A hosted job-board link is synced right
 * away; a homepage is added paused, for scripts/resolve-company-ats.ts to find
 * the board behind it.
 */
export function trackLead(companyKey: string, link: string) {
  const row = getDb().prepare("SELECT company FROM company_signals WHERE company_key = ? LIMIT 1").get(companyKey) as
    | { company: string }
    | undefined;
  if (!row) throw new Error("Lead not found");
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    throw new Error("Enter the company's careers page, job board, or homepage");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Use an http(s) link");

  const board = boardFromJobUrl(url.toString());
  let company: { id: number; active: boolean; board: boolean };
  if (board) {
    const created = ensureBoardCompany(board, row.company, "Added from Leads.");
    company = { id: created.id, active: true, board: true };
  } else {
    const { id } = upsertCompany({
      company: row.company,
      careersUrl: url.toString(),
      atsType: "custom",
      sourceCompanyKey: `lead-${companyKey.replace(/\s+/g, "-")}`,
      priority: 2,
      active: false,
      notes: "Added from Leads. Manual career page; find its board with scripts/resolve-company-ats.ts.",
    });
    company = { id, active: false, board: false };
  }
  setLeadStatus(companyKey, "tracked");
  return company;
}

// ---------------------------------------------------------------------------

function isDue(key: string, now: number) {
  const last = lastRun(key);
  return !last || now - last >= REFRESH_MS;
}

function lastRun(key: string) {
  const row = getDb().prepare("SELECT value FROM app_metadata WHERE key = ?").get(key) as { value: string } | undefined;
  const value = Number(row?.value);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function markRun(key: string, now: number) {
  getDb()
    .prepare(
      `INSERT INTO app_metadata (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(key, String(now), now);
}

async function getJson(url: string, headers: Record<string, string> = {}, timeoutMs = 30_000) {
  return JSON.parse(await getText(url, { Accept: "application/json", ...headers }, timeoutMs)) as unknown;
}

/** EDGAR search answers an intermittent 500 to requests that succeed a moment later. */
async function getText(url: string, headers: Record<string, string> = {}, timeoutMs = 30_000) {
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { headers, signal: controller.signal });
      if (response.ok) return await response.text();
      const retryable = response.status >= 500 || response.status === 429;
      if (!retryable || attempt >= 4) throw new Error(`${new URL(url).hostname} answered HTTP ${response.status}`);
    } finally {
      clearTimeout(timeout);
    }
    await sleep(1000 * attempt);
  }
}

function decodeXml(value: string) {
  return value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
