// Finds the hosted job board behind a company's marketing site so it can be
// synced through a supported ATS API instead of being left as a manual page.
//
// Usage: npx tsx scripts/resolve-company-ats.ts [--all] [--out=tmp/ats-resolution.json]
// By default only inactive `custom` companies are checked. Results are a
// report; apply them with scripts/apply-ats-resolution.ts after review.

import fs from "node:fs";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { getDb } from "../src/lib/db";

loadEnvConfig(process.cwd());

type Board = { atsType: "greenhouse" | "lever" | "ashby" | "workday" | "smartrecruiters" | "custom"; slug: string; careersUrl: string; jobs: number };
type Resolution = { id: number; company: string; homepage: string; board: Board | null; careersPage?: string; note?: string };

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36";

// Hosted-board URLs that reveal the ATS and its board slug.
const SIGNATURES: Array<{ atsType: Board["atsType"]; pattern: RegExp }> = [
  { atsType: "greenhouse", pattern: /(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board(?:\/js)?\?for=)?([a-z0-9_-]+)/i },
  { atsType: "greenhouse", pattern: /boards-api\.greenhouse\.io\/v1\/boards\/([a-z0-9_-]+)/i },
  { atsType: "lever", pattern: /jobs\.(?:eu\.)?lever\.co\/([a-z0-9_.-]+)/i },
  { atsType: "ashby", pattern: /jobs\.ashbyhq\.com\/([a-z0-9_.%-]+)/i },
  { atsType: "ashby", pattern: /api\.ashbyhq\.com\/posting-api\/job-board\/([a-z0-9_.-]+)/i },
  { atsType: "smartrecruiters", pattern: /(?:jobs|careers)\.smartrecruiters\.com\/([a-z0-9_-]+)/i },
  { atsType: "workday", pattern: /(https:\/\/[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?[A-Za-z0-9_-]+)/ },
  { atsType: "greenhouse", pattern: /greenhouseBoard(?:&quot;|["'])\s*:\s*(?:&quot;|["'])([a-z0-9_-]+)/i },
  // Hosted boards synced through the `custom` adapters.
  { atsType: "custom", pattern: /(https:\/\/[a-z0-9-]+\.bamboohr\.com)/i },
  { atsType: "custom", pattern: /(https:\/\/ats\.rippling\.com\/[a-z0-9_-]+)/i },
  { atsType: "custom", pattern: /(https:\/\/jobs\.gem\.com\/[a-z0-9_-]+)/i },
  { atsType: "custom", pattern: /(https:\/\/[a-z0-9-]+\.breezy\.hr)/i },
  { atsType: "custom", pattern: /(https:\/\/apply\.workable\.com\/[a-z0-9_-]+)/i },
  { atsType: "custom", pattern: /(https:\/\/[a-z0-9-]+\.recruitee\.com)/i },
];
const IGNORED_HOSTED = /^(?:www|resources|assets-cdn|gallery-cdn|app|help|api)$/i;
const IGNORED_SLUGS = new Set(["embed", "api", "v1", "jobs", "job_board", "js", "static", "assets", "careers"]);

async function main() {
  const all = process.argv.includes("--all");
  const out = readFlag("out") ?? path.join("tmp", "ats-resolution.json");
  const rows = getDb()
    .prepare(
      `SELECT id, company, careers_url FROM monitored_companies
       WHERE ats_type = 'custom' AND company NOT LIKE '%:%' ${all ? "" : "AND active = 0"} ORDER BY company`
    )
    .all() as Array<{ id: number; company: string; careers_url: string }>;

  const results = await mapWithConcurrency(rows, 6, async (row) => {
    try {
      const result = await resolveCompany(row.id, row.company, row.careers_url);
      process.stdout.write(`${result.board ? "✓" : "·"} ${row.company}: ${result.board ? `${result.board.atsType}/${result.board.slug} (${result.board.jobs} jobs)` : result.note ?? "not found"}\n`);
      return result;
    } catch (error) {
      process.stdout.write(`! ${row.company}: ${(error as Error).message}\n`);
      return { id: row.id, company: row.company, homepage: row.careers_url, board: null, note: (error as Error).message };
    }
  });

  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
  const found = results.filter((result) => result.board).length;
  process.stdout.write(`\nResolved ${found}/${results.length}; report written to ${out}\n`);
}

async function resolveCompany(id: number, company: string, homepage: string): Promise<Resolution> {
  const pages = [homepage];
  const home = await fetchText(homepage);
  let careersPage: string | undefined;
  if (home) {
    const fromHome = await boardFromHtml(home);
    if (fromHome) return { id, company, homepage, board: fromHome };
    careersPage = findCareersLink(home, homepage);
    if (careersPage) pages.push(careersPage);
  }
  for (const guess of ["/careers", "/jobs", "/company/careers", "/about/careers", "/join-us"]) {
    pages.push(new URL(guess, homepage).toString());
  }

  for (const page of unique(pages.slice(1))) {
    const html = await fetchText(page);
    if (!html) continue;
    const board = await boardFromHtml(html);
    if (board) return { id, company, homepage, careersPage: page, board };
  }

  // Last resort: the public APIs accept a guessed slug and fail cleanly.
  for (const slug of slugGuesses(company, homepage)) {
    const board = (await probeGreenhouse(slug)) ?? (await probeAshby(slug)) ?? (await probeLever(slug));
    if (board) return { id, company, homepage, careersPage, board, note: "matched by slug guess; confirm the board belongs to this company" };
  }
  return { id, company, homepage, careersPage, board: null, note: home ? "no hosted board found" : "homepage unreachable" };
}

async function boardFromHtml(html: string): Promise<Board | null> {
  for (const { atsType, pattern } of SIGNATURES) {
    const match = html.match(pattern);
    if (!match) continue;
    const value = decodeURIComponent(match[1]);
    if (IGNORED_SLUGS.has(value.toLowerCase())) continue;
    const board =
      atsType === "greenhouse" ? await probeGreenhouse(value)
      : atsType === "ashby" ? await probeAshby(value)
      : atsType === "lever" ? await probeLever(value)
      : atsType === "smartrecruiters" ? await probeSmartRecruiters(value)
      : atsType === "workday" ? workdayBoard(value)
      : await probeHosted(value);
    if (board) return board;
  }
  return null;
}

/** Hosted boards: validate through the same public endpoints the sync uses. */
async function probeHosted(boardUrl: string): Promise<Board | null> {
  const url = new URL(boardUrl);
  const host = url.hostname.toLowerCase();
  const sub = host.split(".")[0];
  const segment = url.pathname.split("/").filter(Boolean)[0] ?? "";
  if (IGNORED_HOSTED.test(sub) && !host.startsWith("ats.") && !host.startsWith("jobs.") && host !== "apply.workable.com") return null;
  if (host.endsWith(".bamboohr.com")) {
    const data = await fetchJson<{ result?: unknown[] }>(`https://${host}/careers/list`);
    return Array.isArray(data?.result) ? { atsType: "custom", slug: sub, careersUrl: `https://${host}/careers`, jobs: data.result.length } : null;
  }
  if (host === "ats.rippling.com") {
    const data = await fetchJson<{ items?: unknown[] }>(`https://ats.rippling.com/api/v2/board/${segment}/jobs?pageSize=100`);
    return Array.isArray(data?.items) ? { atsType: "custom", slug: segment, careersUrl: `https://ats.rippling.com/${segment}/jobs`, jobs: data.items.length } : null;
  }
  if (host === "jobs.gem.com") {
    if (segment === "gem") return null;
    const data = await fetchJson<unknown[]>(`https://api.gem.com/job_board/v0/${segment}/job_posts/`);
    return Array.isArray(data) ? { atsType: "custom", slug: segment, careersUrl: `https://jobs.gem.com/${segment}`, jobs: data.length } : null;
  }
  if (host.endsWith(".breezy.hr")) {
    const data = await fetchJson<unknown[]>(`https://${host}/json`);
    return Array.isArray(data) ? { atsType: "custom", slug: sub, careersUrl: `https://${host}/`, jobs: data.length } : null;
  }
  if (host === "apply.workable.com") {
    return { atsType: "custom", slug: segment, careersUrl: `https://apply.workable.com/${segment}/`, jobs: -1 };
  }
  return { atsType: "custom", slug: sub, careersUrl: `https://${host}/`, jobs: -1 };
}

async function probeGreenhouse(slug: string): Promise<Board | null> {
  const data = await fetchJson<{ jobs?: unknown[] }>(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`);
  return Array.isArray(data?.jobs) ? { atsType: "greenhouse", slug, careersUrl: `https://job-boards.greenhouse.io/${slug}`, jobs: data.jobs.length } : null;
}

async function probeAshby(slug: string): Promise<Board | null> {
  const data = await fetchJson<{ jobs?: unknown[] }>(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
  return Array.isArray(data?.jobs) ? { atsType: "ashby", slug, careersUrl: `https://jobs.ashbyhq.com/${slug}`, jobs: data.jobs.length } : null;
}

async function probeLever(slug: string): Promise<Board | null> {
  const data = await fetchJson<unknown[]>(`https://api.lever.co/v0/postings/${slug}?mode=json&limit=200`);
  return Array.isArray(data) ? { atsType: "lever", slug, careersUrl: `https://jobs.lever.co/${slug}`, jobs: data.length } : null;
}

async function probeSmartRecruiters(slug: string): Promise<Board | null> {
  const data = await fetchJson<{ totalFound?: number }>(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=1`);
  return typeof data?.totalFound === "number" ? { atsType: "smartrecruiters", slug, careersUrl: `https://jobs.smartrecruiters.com/${slug}`, jobs: data.totalFound } : null;
}

function workdayBoard(url: string): Board {
  const site = url.split("/").filter(Boolean).pop() ?? "";
  return { atsType: "workday", slug: site, careersUrl: url, jobs: -1 };
}

function findCareersLink(html: string, base: string) {
  const links = [...html.matchAll(/href=["']([^"'#]+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi)];
  const scored = links
    .map(([, href, text]) => {
      const label = `${href} ${text.replace(/<[^>]+>/g, " ")}`.toLowerCase();
      const score = /careers?|join (?:us|our team)|open (?:roles|positions)|jobs\b|we'?re hiring|work with us/.test(label) ? 1 : 0;
      return { href, score };
    })
    .filter((link) => link.score > 0);
  for (const { href } of scored) {
    try {
      const url = new URL(href, base);
      if (/^https?:$/.test(url.protocol)) return url.toString();
    } catch {
      // Ignore malformed hrefs.
    }
  }
  return undefined;
}

function slugGuesses(company: string, homepage: string) {
  const plain = company.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const dashed = company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const domain = new URL(homepage).hostname.replace(/^www\./, "").split(".")[0];
  return unique([plain, dashed, domain]);
}

async function fetchText(url: string) {
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(15_000) });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index]);
      }
    })
  );
  return results;
}

function unique<T>(values: T[]) {
  return [...new Set(values)];
}

function readFlag(name: string) {
  return process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

void main();
