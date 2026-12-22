// Per-source evaluation shared by ingestion, backfill, and profile changes:
// eligibility (hard rules) plus the role type and seasons it derives.

import type Database from "better-sqlite3";
import type { CandidateProfile, StoredCandidateProfile } from "@/lib/candidate-profile";
import { evaluateEligibility, type EligibilityPosting } from "@/lib/eligibility";
import { RECOMMENDATION_SCORE_THRESHOLD } from "@/lib/job-scoring";

export type SourceEvaluation = {
  eligibilityStatus: "eligible" | "ineligible" | "unknown";
  eligibilityJson: string;
  eligibilityProfileVersion: string;
  roleType: string;
  seasonsJson: string | null;
};

export function evaluateSourceJob(
  posting: EligibilityPosting,
  profile: StoredCandidateProfile
): SourceEvaluation {
  const result = evaluateEligibility(posting, profile.profile);
  return {
    eligibilityStatus: result.status,
    eligibilityJson: JSON.stringify(result.findings),
    eligibilityProfileVersion: profile.version,
    roleType: result.roleType,
    seasonsJson: result.seasons.length ? JSON.stringify(result.seasons) : null,
  };
}

/** Whether the candidate's targeting includes this role type (a preference). */
export function isTargetedRoleType(roleType: string | null | undefined, profile: CandidateProfile) {
  if (!roleType) return true;
  return profile.targeting.roleTypes.includes(roleType as CandidateProfile["targeting"]["roleTypes"][number]);
}

type EvaluationRow = {
  id: number;
  title: string;
  location: string;
  locations_json: string | null;
  description_snippet: string | null;
  seasons_json: string | null;
  source_metadata_json: string | null;
  description: string | null;
};

/**
 * Re-evaluates stored source records against a profile version. Used after
 * the profile changes and by the initial backfill.
 */
export function reevaluateStoredJobs(
  database: Database.Database,
  profile: StoredCandidateProfile,
  options: { onlyStale?: boolean; includeClosed?: boolean; mentioning?: RegExp } = {}
) {
  const rows = database
    .prepare(
      `SELECT j.id, j.title, j.location, j.locations_json, j.description_snippet,
              j.seasons_json, j.source_metadata_json, r.description
       FROM monitored_jobs j
       LEFT JOIN job_recommendations r ON r.monitored_job_id = j.id
       WHERE (? = 1 OR j.closed_at IS NULL)
         AND (? = 0 OR j.eligibility_profile_version IS NULL OR j.eligibility_profile_version <> ?)`
    )
    .all(options.includeClosed ? 1 : 0, options.onlyStale ? 1 : 0, profile.version) as EvaluationRow[];

  const update = database.prepare(
    `UPDATE monitored_jobs SET eligibility_status = ?, eligibility_json = ?,
       eligibility_profile_version = ?, role_type = ?, seasons_json = COALESCE(?, seasons_json)
     WHERE id = ?`
  );
  const touched = new Set<number>();
  for (const row of rows) {
    if (options.mentioning && !options.mentioning.test(`${row.title}\n${row.description ?? row.description_snippet ?? ""}`)) continue;
    const evaluation = evaluateSourceJob(postingFromRow(row), profile);
    update.run(
      evaluation.eligibilityStatus,
      evaluation.eligibilityJson,
      evaluation.eligibilityProfileVersion,
      evaluation.roleType,
      evaluation.seasonsJson,
      row.id
    );
    touched.add(row.id);
  }
  return touched;
}

/**
 * Re-applies relevance (score, targeting, eligibility) to recommendations.
 * This never closes anything: closure is a separate availability signal.
 */
export function refreshRecommendationRelevance(
  database: Database.Database,
  canonicalJobIds: number[],
  profile: CandidateProfile,
  now: number
) {
  let staled = 0;
  let reactivated = 0;
  const select = database.prepare(
    `SELECT r.id, r.status, r.score, j.excluded_reason, j.role_type, c.eligibility_status, c.availability
     FROM job_recommendations r
     INNER JOIN monitored_jobs j ON j.id = r.monitored_job_id
     INNER JOIN canonical_jobs c ON c.id = r.canonical_job_id
     WHERE r.canonical_job_id = ?`
  );
  const update = database.prepare("UPDATE job_recommendations SET status = ?, updated_at = ? WHERE id = ?");
  for (const canonicalJobId of canonicalJobIds) {
    const rec = select.get(canonicalJobId) as
      | {
          id: number;
          status: string;
          score: number;
          excluded_reason: string | null;
          role_type: string | null;
          eligibility_status: string;
          availability: string;
        }
      | undefined;
    if (!rec) continue;
    const qualifies =
      !rec.excluded_reason &&
      rec.score >= RECOMMENDATION_SCORE_THRESHOLD &&
      rec.eligibility_status !== "ineligible" &&
      isTargetedRoleType(rec.role_type, profile);
    if (rec.status === "active" && !qualifies) {
      update.run("stale", now, rec.id);
      staled += 1;
    } else if (rec.status === "stale" && qualifies && rec.availability !== "closed") {
      update.run("active", now, rec.id);
      reactivated += 1;
    }
  }
  return { staled, reactivated };
}

export function postingFromRow(row: Omit<EvaluationRow, "id">): EligibilityPosting {
  const metadata = parseMetadata(row.source_metadata_json);
  return {
    title: row.title,
    description: row.description ?? row.description_snippet ?? "",
    locations: parseStrings(row.locations_json) ?? [row.location],
    seasons: parseStrings(row.seasons_json) ?? [],
    sourceHints: {
      sponsorship: typeof metadata?.sponsorship === "string" ? metadata.sponsorship : undefined,
      degrees: Array.isArray(metadata?.degrees) ? metadata.degrees.map(String) : undefined,
    },
  };
}

function parseMetadata(value: string | null) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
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
