// Per-source evaluation shared by ingestion, backfill, and profile changes:
// eligibility (hard rules) plus the role type and seasons it derives.

import type Database from "better-sqlite3";
import type { CandidateProfile, StoredCandidateProfile } from "@/lib/candidate-profile";
import { evaluateEligibility, type EligibilityPosting } from "@/lib/eligibility";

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
  options: { onlyStale?: boolean; includeClosed?: boolean } = {}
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
