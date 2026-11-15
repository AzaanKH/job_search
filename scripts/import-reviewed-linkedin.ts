import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { getDb } from "../src/lib/db";
import { evaluateEligibility } from "../src/lib/eligibility";
import { parseJobbieListings } from "../src/lib/feed-adapters";
import { listDiscoveryFeeds, syncDiscoveryFeed, upsertDiscoveryFeed } from "../src/lib/discovery-sync";
import { normalizeEmployerKey, strongIdentityKeys } from "../src/lib/job-identity";
import { closeSourceJobFromVerification, readCandidateProfile, recordSourceVerification } from "../src/lib/job-store";

const FEED_NAME = "LinkedIn browser review";
const SOURCE_KEY = "jobbie-feed-linkedin-browser-review";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rowId(value: unknown): number {
  if (!record(value) || typeof value.id !== "number") throw new Error("Expected a database row id");
  return value.id;
}

function closuresFrom(input: unknown) {
  if (!record(input) || input.closures === undefined) return [];
  if (!Array.isArray(input.closures)) throw new Error("closures must be an array");
  return input.closures.map((value: unknown) => {
    if (!record(value) || typeof value.url !== "string" || typeof value.evidence !== "string" || !value.evidence.trim()) {
      throw new Error("A browser-verified closure needs a posting URL and explicit evidence");
    }
    const url = new URL(value.url);
    if (url.protocol !== "https:") throw new Error("Closure URLs must use HTTPS");
    return { url: value.url, evidence: value.evidence };
  });
}

async function main() {
  const args = process.argv.slice(2);
  const filename = args.find((arg) => !arg.startsWith("--"));
  if (!filename) throw new Error("Usage: npx tsx scripts/import-reviewed-linkedin.ts <reviewed.json> [--write]");
  loadEnvConfig(process.cwd());
  const inputPath = path.resolve(filename);
  const input: unknown = JSON.parse(fs.readFileSync(inputPath, "utf8").replace(/^\uFEFF/, ""));
  const parsed = parseJobbieListings(input);
  if (parsed.issues.length || parsed.jobs.length === 0) {
    throw new Error(`Invalid reviewed listings: ${JSON.stringify(parsed.issues)}`);
  }
  const closures = closuresFrom(input);
  const database = getDb();
  const candidate = readCandidateProfile();

  function matches(url: string, employer = "") {
    const keys = strongIdentityKeys({ employerKey: normalizeEmployerKey(employer), url });
    if (!keys.length) return [];
    return database.prepare(
      `SELECT DISTINCT c.id, c.title, c.user_state, c.availability
       FROM canonical_job_keys k JOIN canonical_jobs c ON c.id = k.canonical_job_id
       WHERE k.key IN (${keys.map(() => "?").join(",")})`
    ).all(...keys);
  }

  const preview = parsed.jobs.map((job) => ({
    externalJobId: job.externalJobId,
    employer: job.employer,
    title: job.title,
    url: job.url,
    score: job.score,
    excludedReason: job.excludedReason,
    eligibility: evaluateEligibility({
      title: job.title, description: job.description, locations: job.locations ?? [job.location], seasons: job.seasons,
    }, candidate.profile),
    existing: matches(job.url, job.employer),
  }));
  const closurePreview = closures.map((closure) => ({ ...closure, existing: matches(closure.url) }));
  if (!args.includes("--write")) {
    process.stdout.write(`${JSON.stringify({ dryRun: true, candidateVersion: candidate.version, jobs: preview, closures: closurePreview }, null, 2)}\n`);
    return;
  }

  const protectedStateDigest = () => createHash("sha256").update(JSON.stringify(database.prepare(
    "SELECT id, user_state FROM canonical_jobs WHERE user_state IN ('applied', 'dismissed') ORDER BY id"
  ).all())).digest("hex");
  const before = protectedStateDigest();
  upsertDiscoveryFeed({
    name: FEED_NAME, kind: "jobbie", location: inputPath, seasons: [],
    // A reviewed snapshot is imported explicitly, never advertised as a live feed.
    enabled: false, completeFeed: false,
  });
  const feed = listDiscoveryFeeds().find((entry) => entry.name === FEED_NAME);
  if (!feed) throw new Error("Reviewed feed was not created");
  const report = await syncDiscoveryFeed(feed);

  for (const job of parsed.jobs) {
    const verification = job.sourceMetadata?.employerVerification;
    if (!record(verification) || verification.result !== "open" || typeof verification.evidence !== "string") continue;
    const source = database.prepare(
      "SELECT id FROM monitored_jobs WHERE source_company_key = ? AND external_job_id = ?"
    ).get(SOURCE_KEY, job.externalJobId);
    if (source) recordSourceVerification(rowId(source), {
      result: "open", evidence: `Browser employer-page check: ${verification.evidence} URL: ${job.url}`,
    });
  }

  const closedSources: number[] = [];
  for (const closure of closurePreview) {
    const ids = closure.existing.map(rowId);
    if (!ids.length) continue;
    const sources = database.prepare(
      `SELECT id FROM monitored_jobs WHERE canonical_job_id IN (${ids.map(() => "?").join(",")}) AND closed_at IS NULL`
    ).all(...ids);
    for (const source of sources) {
      const id = rowId(source);
      closeSourceJobFromVerification(id, { evidence: closure.evidence });
      closedSources.push(id);
    }
  }

  const protectedStatesUnchanged = before === protectedStateDigest();
  const stored = database.prepare(
    `SELECT m.id AS source_id, m.external_job_id, m.canonical_job_id, m.employer, m.title,
            m.url, m.score, m.excluded_reason, m.eligibility_status, m.verification_state,
            c.user_state, c.availability
     FROM monitored_jobs m JOIN canonical_jobs c ON c.id = m.canonical_job_id
     WHERE m.source_company_key = ? ORDER BY m.id`
  ).all(SOURCE_KEY);
  const result = { importedAt: new Date().toISOString(), inputPath, candidateVersion: candidate.version,
    report, closedSources, protectedStatesUnchanged, stored, preview, closurePreview };
  const reportPath = inputPath.replace(/\.json$/i, ".import-report.json");
  fs.writeFileSync(reportPath, `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ reportPath, report, closedSources, protectedStatesUnchanged, stored }, null, 2)}\n`);
  if (!protectedStatesUnchanged) throw new Error("Applied/dismissed state changed; review the saved report");
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
