// Applies a reviewed report from resolve-company-ats.ts: resolved companies
// switch to their hosted board and become active; unresolved ones keep the
// manual flag but point at the careers page that was found. Updates both the
// live database and company-seeds.ts so a reseed does not undo the change.
//
// Usage: npx tsx scripts/apply-ats-resolution.ts [--report=tmp/ats-resolution.json] [--skip=Centific,Other]

import fs from "node:fs";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { getDb } from "../src/lib/db";

loadEnvConfig(process.cwd());

type Resolution = {
  id: number;
  company: string;
  homepage: string;
  careersPage?: string;
  board: { atsType: string; slug: string; careersUrl: string; jobs: number } | null;
};

const SEEDS_PATH = path.join("src", "lib", "company-seeds.ts");
const MANUAL_NOTE = "Manual career page; sync not supported yet.";

function main() {
  const report = JSON.parse(fs.readFileSync(readFlag("report") ?? path.join("tmp", "ats-resolution.json"), "utf8")) as Resolution[];
  const skip = new Set((readFlag("skip") ?? "").split(",").map((name) => name.trim()).filter(Boolean));
  const database = getDb();
  let seeds = fs.readFileSync(SEEDS_PATH, "utf8");
  const activate = database.prepare(
    `UPDATE monitored_companies
     SET careers_url = ?, ats_type = ?, ats_slug = ?, active = 1, notes = ?, updated_at = ?
     WHERE id = ?`
  );
  const repoint = database.prepare("UPDATE monitored_companies SET careers_url = ?, updated_at = ? WHERE id = ?");
  const now = Date.now();
  let activated = 0;
  let repointed = 0;

  database.transaction(() => {
    for (const entry of report) {
      if (skip.has(entry.company)) continue;
      const row = database.prepare("SELECT notes FROM monitored_companies WHERE id = ?").get(entry.id) as { notes: string | null } | undefined;
      if (!row) continue;
      if (entry.board) {
        const label = entry.board.atsType === "custom" ? new URL(entry.board.careersUrl).hostname : entry.board.atsType;
        const notes = (row.notes ?? "").replace(MANUAL_NOTE, `${label} board.`).trim() || `${label} board.`;
        const slug = entry.board.atsType === "custom" ? null : entry.board.slug;
        activate.run(entry.board.careersUrl, entry.board.atsType, slug, notes, now, entry.id);
        seeds = rewriteSeed(seeds, entry.company, {
          careersUrl: entry.board.careersUrl,
          atsType: entry.board.atsType,
          atsSlug: slug,
          activate: true,
          notes,
        });
        activated += 1;
      } else if (entry.careersPage && entry.careersPage !== entry.homepage) {
        repoint.run(entry.careersPage, now, entry.id);
        seeds = rewriteSeed(seeds, entry.company, { careersUrl: entry.careersPage });
        repointed += 1;
      }
    }
  })();

  fs.writeFileSync(SEEDS_PATH, seeds);
  process.stdout.write(`Activated ${activated} companies; repointed ${repointed} manual careers pages.\n`);
}

/** Edits one seed object literal, located by its `company` field. */
function rewriteSeed(
  source: string,
  company: string,
  change: { careersUrl: string; atsType?: string; atsSlug?: string | null; activate?: boolean; notes?: string }
) {
  const marker = `company: ${JSON.stringify(company)},`;
  const start = source.indexOf(marker);
  if (start < 0) return source;
  const end = source.indexOf("\n    },", start);
  let block = source.slice(start, end);
  block = block.replace(/careersUrl: "[^"]*"/, `careersUrl: ${JSON.stringify(change.careersUrl)}`);
  if (change.atsType) block = block.replace(/atsType: "[^"]*"/, `atsType: ${JSON.stringify(change.atsType)}`);
  if (change.atsSlug) {
    block = /atsSlug: "/.test(block)
      ? block.replace(/atsSlug: "[^"]*"/, `atsSlug: ${JSON.stringify(change.atsSlug)}`)
      : block.replace(/(sourceCompanyKey: "[^"]*",)/, `$1\n      atsSlug: ${JSON.stringify(change.atsSlug)},`);
  }
  if (change.activate) block = block.replace(/\n\s*active: false,/, "");
  if (change.notes) block = block.replace(/notes: "[^"]*"/, `notes: ${JSON.stringify(change.notes)}`);
  return source.slice(0, start) + block + source.slice(end);
}

function readFlag(name: string) {
  return process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

main();
