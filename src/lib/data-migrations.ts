// One-time data backfills that SQL migrations cannot express (they need the
// identity normalizers and the eligibility engine). Each step is recorded in
// `app_metadata` and runs inside a single transaction.

import type Database from "better-sqlite3";
import { getCandidateProfile } from "@/lib/candidate-profile";
import { attachSourceJob, refreshCanonicalJob, resolveCanonicalId, retireEmptyCanonical, splitMisgroupedCanonicals } from "@/lib/canonical-jobs";
import { normalizeEmployerKey } from "@/lib/job-identity";
import { reevaluateStoredJobs, refreshRecommendationRelevance } from "@/lib/job-evaluation";
import { htmlToText } from "@/lib/html-text";
import { scoreJob } from "@/lib/job-scoring";

// Exclusions that moved from preference scoring to eligibility rules.
const RETIRED_SCORING_EXCLUSIONS = [
  "Internship role excluded",
  "PhD role excluded",
  "Outside USA",
  "Requires 3+ years of experience",
];

const DISCOVERY_SOURCE_KEYS: Record<string, string> = {
  "adzuna-discovery": "adzuna",
  "usajobs-discovery": "usajobs",
};

export function runDataMigrations(database: Database.Database) {
  runOnce(database, "data:canonical_jobs_v1", () => backfillCanonicalJobs(database));
  runOnce(database, "data:full_recommendation_descriptions_v1", () => queueTruncatedDescriptions(database));
  // Requisition ids reused across distinct postings had merged them.
  runOnce(database, "data:split_requisition_merges_v1", () => splitMisgroupedCanonicals(database));
  // Greenhouse escapes its markup, so stored descriptions kept literal tags.
  runOnce(database, "data:strip_escaped_description_markup_v1", () => cleanStoredDescriptions(database));
  // Re-attaching a source used to strand its old canonical, still open.
  runOnce(database, "data:retire_empty_canonicals_v1", () => retireEmptyCanonicals(database));
  // Getro was not treated as an aggregator, so one employer posting it
  // listed under two portfolio companies stayed split and flagged.
  runOnce(database, "data:merge_aggregator_url_duplicates_v1", () => reattachUrlConflicts(database));
  // Enrichment gave up on Greenhouse links that redirect to the client-rendered
  // board or are blocked; it now reads those through the Greenhouse API.
  runOnce(database, "data:retry_greenhouse_redirects_v1", () => retryGreenhouseRedirects(database));
  // Workday's rate limits were recorded as the board failing, so working
  // boards waited days between tries.
  runOnce(database, "data:workday_rate_limited_runs_v1", () => relabelRateLimitedRuns(database));
  // The clearance rule now reads titles and tells "must hold" from "can obtain".
  runOnce(database, "data:clearance_rule_v2", () => reevaluateClearance(database));
}

function relabelRateLimitedRuns(database: Database.Database) {
  const result = database
    .prepare(
      `UPDATE sync_runs SET status = 'rate_limited'
       WHERE status = 'failed' AND source_type = 'workday'
         AND (error LIKE '%asked us to slow down%' OR error LIKE '%429 Too Many Requests%')`
    )
    .run();
  return { relabeled: result.changes };
}

function reevaluateClearance(database: Database.Database) {
  const now = Date.now();
  const profile = getCandidateProfile(database);
  const touched = reevaluateStoredJobs(database, profile, { mentioning: /clearance|\bTS\/SCI\b|\bCTJ\b|\bpoly(?:graph)?\b|\(cleared\)/i });
  const canonicalOf = database.prepare("SELECT canonical_job_id FROM monitored_jobs WHERE id = ?").pluck();
  const canonicalIds = new Set<number>();
  for (const id of touched) {
    const canonicalId = canonicalOf.get(id) as number | null;
    if (canonicalId) canonicalIds.add(resolveCanonicalId(database, canonicalId));
  }
  for (const id of canonicalIds) refreshCanonicalJob(database, id, now);
  return { reevaluated: touched.size, ...refreshRecommendationRelevance(database, [...canonicalIds], profile.profile, now) };
}

function retryGreenhouseRedirects(database: Database.Database) {
  const result = database
    .prepare(
      `UPDATE description_enrichment_queue
       SET status = 'pending', attempts = 0, next_attempt_at = 0, updated_at = ?
       WHERE status IN ('pending', 'failed') AND last_error IS NOT NULL
         AND (url LIKE '%greenhouse.io/%' OR last_error LIKE 'Redirected to https://job-boards.greenhouse.io/%')`
    )
    .run(Date.now());
  return { requeued: result.changes };
}

function reattachUrlConflicts(database: Database.Database) {
  const now = Date.now();
  const sourceIds = database
    .prepare(
      `SELECT j.id FROM monitored_jobs j
       INNER JOIN job_duplicate_candidates d
         ON j.canonical_job_id IN (d.left_canonical_job_id, d.right_canonical_job_id)
       WHERE d.status = 'pending' AND d.reasons_json LIKE '%Same application URL%'
       GROUP BY j.id ORDER BY j.id`
    )
    .pluck()
    .all() as number[];
  let merged = 0;
  for (const id of sourceIds) merged += attachSourceJob(database, id, now).merged;
  return { reattached: sourceIds.length, merged };
}

function retireEmptyCanonicals(database: Database.Database) {
  const now = Date.now();
  const ids = database
    .prepare(
      `SELECT c.id FROM canonical_jobs c
       WHERE c.merged_into_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM monitored_jobs j WHERE j.canonical_job_id = c.id)`
    )
    .pluck()
    .all() as number[];
  let droppedFlags = 0;
  for (const id of ids) droppedFlags += retireEmptyCanonical(database, id, now);
  return { retired: ids.length, droppedFlags };
}

const LEAKED_TAG_SQL = (column: string) =>
  `${column} LIKE '%<p>%' OR ${column} LIKE '%<li>%' OR ${column} LIKE '%</p>%' OR ${column} LIKE '%<br%' OR ${column} LIKE '%<div%'`;

function cleanStoredDescriptions(database: Database.Database) {
  const clean = (table: string, column: string) => {
    const rows = database
      .prepare(`SELECT id, ${column} AS text FROM ${table} WHERE ${LEAKED_TAG_SQL(column)}`)
      .all() as Array<{ id: number; text: string }>;
    const update = database.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`);
    for (const row of rows) update.run(htmlToText(row.text), row.id);
    return rows.length;
  };
  return {
    jobs: clean("monitored_jobs", "description_snippet"),
    recommendations: clean("job_recommendations", "description"),
  };
}

/**
 * Recommendation descriptions used to be cut at 800 characters, which drops
 * the requirements most postings list later. Queue live ones for enrichment
 * so tailoring and eligibility see the full text.
 */
function queueTruncatedDescriptions(database: Database.Database) {
  const now = Date.now();
  const result = database
    .prepare(
      `INSERT INTO description_enrichment_queue (created_at, updated_at, monitored_job_id, url, status, attempts, next_attempt_at)
       SELECT ?, ?, j.id, j.url, 'pending', 0, 0
       FROM job_recommendations r INNER JOIN monitored_jobs j ON j.id = r.monitored_job_id
       WHERE r.status = 'active' AND length(r.description) BETWEEN 780 AND 800 AND j.closed_at IS NULL
       ON CONFLICT(monitored_job_id) DO UPDATE SET status = 'pending', attempts = 0, next_attempt_at = 0, updated_at = excluded.updated_at`
    )
    .run(now, now);
  return { queued: result.changes };
}

function runOnce(database: Database.Database, key: string, step: () => unknown) {
  const done = database.prepare("SELECT 1 FROM app_metadata WHERE key = ?").get(key);
  if (done) return;
  const run = database.transaction(() => {
    const result = step();
    database
      .prepare("INSERT INTO app_metadata (key, value, updated_at) VALUES (?, ?, ?)")
      .run(key, JSON.stringify(result ?? null), Date.now());
  });
  run();
}

export function backfillCanonicalJobs(database: Database.Database) {
  const now = Date.now();
  const profile = getCandidateProfile(database);

  // 1. Provenance: separate employer from discovery source.
  const sources = database
    .prepare("SELECT id, company, ats_type, source_company_key FROM monitored_jobs WHERE discovery_source IS NULL")
    .all() as Array<{ id: number; company: string; ats_type: string; source_company_key: string }>;
  const setProvenance = database.prepare(
    "UPDATE monitored_jobs SET employer = COALESCE(employer, ?), employer_key = COALESCE(employer_key, ?), discovery_source = ? WHERE id = ?"
  );
  for (const row of sources) {
    const discovery = DISCOVERY_SOURCE_KEYS[row.source_company_key];
    // Legacy discovery rows never stored the hiring employer; the source name
    // is kept until the next discovery sync supplies it.
    setProvenance.run(row.company, normalizeEmployerKey(row.company), discovery ?? row.ats_type, row.id);
  }

  // 2. Rescore rows excluded by rules that are now eligibility checks.
  const retired = database
    .prepare(
      `SELECT j.id, j.title, j.location, j.locations_json, j.department, j.departments_json,
              COALESCE(r.description, j.description_snippet, '') AS description
       FROM monitored_jobs j LEFT JOIN job_recommendations r ON r.monitored_job_id = j.id
       WHERE j.excluded_reason IN (${RETIRED_SCORING_EXCLUSIONS.map(() => "?").join(", ")})`
    )
    .all(...RETIRED_SCORING_EXCLUSIONS) as Array<{
      id: number;
      title: string;
      location: string;
      locations_json: string | null;
      department: string | null;
      departments_json: string | null;
      description: string;
    }>;
  const rescore = database.prepare(
    "UPDATE monitored_jobs SET score = ?, score_reasons_json = ?, excluded_reason = ? WHERE id = ?"
  );
  for (const row of retired) {
    const result = scoreJob(
      row.title,
      parseStrings(row.locations_json) ?? [row.location],
      parseStrings(row.departments_json) ?? (row.department ? [row.department] : []),
      row.description
    );
    rescore.run(result.score, JSON.stringify(result.reasons), result.excludedReason ?? null, row.id);
  }

  // 3. Eligibility for every source record, closed ones included, so history
  //    and analytics share one definition.
  reevaluateStoredJobs(database, profile, { includeClosed: true });

  // 4. Canonical identity. Strong keys only; fuzzy review is for new imports.
  const ids = database
    .prepare("SELECT id FROM monitored_jobs WHERE canonical_job_id IS NULL ORDER BY id")
    .all() as Array<{ id: number }>;
  let created = 0;
  let merged = 0;
  for (const { id } of ids) {
    const result = attachSourceJob(database, id, now);
    if (result.created) created += 1;
    merged += result.merged;
  }

  // 5. Closed source rows that were already applied/dismissed keep their
  //    human state on the canonical job; record applications for history.
  const applied = database
    .prepare(
      `SELECT c.id, c.primary_source_job_id, c.user_state_updated_at, j.discovery_source, j.role_type
       FROM canonical_jobs c LEFT JOIN monitored_jobs j ON j.id = c.primary_source_job_id
       WHERE c.user_state = 'applied' AND c.merged_into_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.canonical_job_id = c.id)`
    )
    .all() as Array<{
      id: number;
      primary_source_job_id: number | null;
      user_state_updated_at: number | null;
      discovery_source: string | null;
      role_type: string | null;
    }>;
  for (const row of applied) {
    const result = database
      .prepare(
        `INSERT INTO applications (created_at, updated_at, canonical_job_id, attributed_source_job_id,
           discovery_source, application_channel, role_category, resume_variant_id, submitted_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, NULL)`
      )
      .run(now, now, row.id, row.primary_source_job_id, row.discovery_source, row.role_type);
    database
      .prepare(
        `INSERT INTO application_events (created_at, application_id, event_type, occurred_at, source, notes)
         VALUES (?, ?, 'submitted', ?, 'backfill', 'Applied before application history was recorded; submission time unknown')`
      )
      .run(now, Number(result.lastInsertRowid), row.user_state_updated_at ?? now);
  }

  // Merges may have changed rollups after later rows attached.
  const canonicalIds = database
    .prepare("SELECT id FROM canonical_jobs WHERE merged_into_id IS NULL AND source_count > 1")
    .all() as Array<{ id: number }>;
  for (const { id } of canonicalIds) refreshCanonicalJob(database, id, now);

  return {
    sources: ids.length,
    canonicalCreated: created,
    canonicalMerged: merged,
    rescored: retired.length,
    applicationsBackfilled: applied.length,
    profileVersion: profile.version,
  };
}

function parseStrings(value: string | null) {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : undefined;
  } catch {
    return undefined;
  }
}
