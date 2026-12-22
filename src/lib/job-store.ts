import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import {
  AGGREGATOR_SOURCES,
  attachSourceJob,
  refreshCanonicalJob,
  resolveCanonicalId,
  resolveDuplicateCandidate,
  setCanonicalUserState,
} from "@/lib/canonical-jobs";
import {
  getCandidateProfile,
  saveCandidateProfile,
  type CandidateProfile,
} from "@/lib/candidate-profile";
import { initialMonitoredCompanies } from "@/lib/company-seeds";
import { getDb } from "@/lib/db";
import type { DismissReason } from "@/lib/dismiss-reasons";
import { loadTriagePreferences, rankMatch } from "@/lib/match-rank";
import {
  RECOMMENDATION_SCORE_THRESHOLD,
  employerExclusion,
  withEmployerPolicy,
  scoreJob,
} from "@/lib/job-scoring";
import {
  evaluateSourceJob,
  isTargetedRoleType,
  postingFromRow,
  reevaluateStoredJobs,
  refreshRecommendationRelevance,
  type SourceEvaluation,
} from "@/lib/job-evaluation";
import { normalizeEmployerKey } from "@/lib/job-identity";
import { countLocationAreas, inLocationArea, type LocationArea, type LocationAreaCounts } from "@/lib/location-area";
import { listWorkdayCooldowns } from "@/lib/workday-lane";
import { countRoleKinds, inRoleKind, type RoleKind, type RoleKindCounts } from "@/lib/role-kind";
import { inEmployerSize, largeEmployerKeys, type EmployerSize, type EmployerSizeCounts } from "@/lib/employer-size";
import { postedWithin } from "@/lib/posting-dates";
import type {
  AtsType,
  EligibilityFindingSummary,
  FetchedJob,
  JobStatus,
  KnownJobForSync,
  MorningReportRole,
  MonitoredCompany,
  MonitoredJobSummary,
  RecommendationStatus,
  RecommendationSummary,
  SearchProfile,
  SearchProfileInput,
  StoreJobsOptions,
  SyncHealthSummary,
  SyncRunStatus,
  SyncCompanyResult,
  UpsertCompanyInput,
} from "@/lib/types";

type CompanyRow = {
  id: number;
  created_at: number;
  company: string;
  careers_url: string;
  ats_type: AtsType;
  source_company_key: string;
  ats_slug: string | null;
  priority: number;
  active: number;
  last_checked_at: number | null;
  notes: string | null;
};

type JobRow = {
  id: number;
  created_at: number;
  company: string;
  company_id: number | null;
  ats_type: AtsType;
  source_company_key: string;
  ats_slug: string | null;
  external_job_id: string;
  requisition_id: string | null;
  title: string;
  location: string;
  locations_json: string | null;
  department: string | null;
  departments_json: string | null;
  url: string;
  description_hash: string | null;
  description_snippet: string | null;
  source_updated_at: string | null;
  source_posted_at: string | null;
  first_seen_at: number;
  last_seen_at: number;
  closed_at: number | null;
  score: number;
  score_reasons_json: string;
  excluded_reason: string | null;
  missing_count: number;
  status: JobStatus;
  employer_key: string | null;
  canonical_job_id: number | null;
  seasons_json: string | null;
  source_metadata_json: string | null;
};

type SyncRunRow = {
  id: number;
  started_at: number;
  finished_at: number | null;
  company_id: number | null;
  company: string;
  source_type: string;
  status: SyncRunStatus;
  total_fetched: number | null;
  inserted: number | null;
  updated: number | null;
  closed: number | null;
  duration_ms: number | null;
  error: string | null;
};

type SearchProfileRow = {
  id: number;
  name: string;
  enabled: number;
  priority: number;
  queries_json: string;
  locations_json: string;
  negative_keywords_json: string;
  source_types_json: string;
  maximum_age_hours: number;
  minimum_score: number;
  remote_only: number;
};

type RecommendationRow = {
  id: number;
  created_at: number;
  monitored_job_id: number;
  company: string;
  company_id: number | null;
  ats_type: AtsType;
  source_company_key: string;
  external_job_id: string;
  title: string;
  location: string;
  department: string | null;
  url: string;
  description: string;
  description_hash: string | null;
  score: number;
  score_reasons_json: string;
  first_recommended_at: number;
  last_recommended_at: number;
  notified_at: number | null;
  status: RecommendationStatus;
  canonical_job_id: number | null;
  canonical_employer?: string | null;
  canonical_source_count?: number | null;
  canonical_eligibility_status?: "eligible" | "ineligible" | "unknown" | null;
  canonical_eligibility_json?: string | null;
  canonical_verification_state?: string | null;
  canonical_locations_json?: string | null;
  canonical_employer_key?: string | null;
  canonical_title_key?: string | null;
  role_type?: string | null;
  first_seen_at?: number | null;
  posted_at?: string | null;
  source_updated_at?: string | null;
};

type MorningReportRow = RecommendationRow & {
  first_seen_at: number;
  posted_at: string | null;
  source_updated_at: string | null;
};

type StoredJob = MonitoredJobSummary & {
  locations?: string[];
  departments?: string[];
};

const SUPPORTED_ATS = new Set<AtsType>([
  "greenhouse",
  "lever",
  "ashby",
  "workday",
  "smartrecruiters",
  "custom",
]);

export function listCompanies() {
  const rows = getDb()
    .prepare(
      `SELECT * FROM monitored_companies
       ORDER BY priority ASC, company ASC`
    )
    .all() as CompanyRow[];

  return rows.map(mapCompanyRow);
}

export function getCompanyForSync(id: number) {
  const row = getDb()
    .prepare("SELECT * FROM monitored_companies WHERE id = ?")
    .get(id) as CompanyRow | undefined;

  return row ? mapCompanyRow(row) : null;
}

export function listActiveSupportedCompanies(limit?: number) {
  const rows = getDb()
    .prepare(
      `SELECT * FROM monitored_companies
       WHERE active = 1 AND ats_type IN ('greenhouse', 'lever', 'ashby', 'workday', 'smartrecruiters', 'custom')
       ORDER BY priority ASC, company ASC, id ASC`
    )
    .all() as CompanyRow[];

  return rows
    .slice(0, limit === undefined ? rows.length : boundedLimit(limit, 1000))
    .map(mapCompanyRow);
}

type StoredEvaluationColumns = {
  eligibility_status: SourceEvaluation["eligibilityStatus"] | null;
  eligibility_json: string | null;
  eligibility_profile_version: string | null;
  role_type: string | null;
};

/**
 * Due boards, most overdue first by getNextDueAt (failure backoff included).
 * The sort is stable, so equal due times keep the priority, name, id order.
 * `workdayLimit` caps Workday boards before `limit` is applied, so the boards
 * it leaves out do not use up slots that other due boards could have.
 */
export function listDueSupportedCompanies(
  now = Date.now(),
  limit = 50,
  { workdayLimit = Infinity, skip }: { workdayLimit?: number; skip?: (company: MonitoredCompany) => boolean } = {}
) {
  const streaks = listFailureStreaks();
  let workday = 0;
  return listActiveSupportedCompanies(1000)
    .map((company) => ({ company, dueAt: getNextDueAt(company, streaks.get(company._id)) }))
    .filter(({ dueAt }) => dueAt <= now)
    .sort((a, b) => a.dueAt - b.dueAt)
    .map(({ company }) => company)
    .filter((company) => !skip?.(company))
    .filter((company) => company.atsType !== "workday" || ++workday <= workdayLimit)
    .slice(0, boundedLimit(limit, 250));
}

export type FailureStreak = {
  failures: number;
  lastAttemptAt: number;
  /** When the board was last refused by a rate limit, if it was since its last success. */
  rateLimitedAt?: number;
};

/** Longest wait between retries of a board that keeps failing. */
export const MAX_FAILURE_BACKOFF_MS = 3 * 86_400_000;

/**
 * A failed sync does not move `lastCheckedAt`, so a board that keeps failing
 * would be retried on every run. Each further failure doubles the wait from
 * the last attempt, up to MAX_FAILURE_BACKOFF_MS; one success resets it.
 * A rate limit is not the board's failure and adds no wait: it only moves the
 * board behind others that are due, so each gets its turn when it lifts.
 */
export function getNextDueAt(company: MonitoredCompany, streak?: FailureStreak) {
  // Workday boards share rate limits (see workday-lane), and their postings
  // change slowly: read them a few times a day, not every two hours.
  const hours =
    company.atsType === "workday"
      ? company.priority <= 1 ? 6 : company.priority === 2 ? 12 : 24
      : company.priority <= 1 ? 2 : company.priority === 2 ? 6 : 12;
  const interval = hours * 60 * 60 * 1000;
  const scheduled = Math.max((company.lastCheckedAt ?? 0) + interval, streak?.rateLimitedAt ?? 0);
  if (!streak?.failures) return scheduled;
  const backoff = Math.min(interval * 2 ** Math.min(streak.failures - 1, 10), MAX_FAILURE_BACKOFF_MS);
  return Math.max(scheduled, streak.lastAttemptAt + backoff);
}

/** Failed, anomalous and rate-limited runs since each company's last success. */
export function listFailureStreaks(database: Database.Database = getDb()) {
  const rows = database
    .prepare(
      `SELECT r.company_id AS id, SUM(r.status <> 'rate_limited') AS failures,
              MAX(CASE WHEN r.status <> 'rate_limited' THEN r.started_at END) AS last_attempt_at,
              MAX(CASE WHEN r.status = 'rate_limited' THEN r.started_at END) AS rate_limited_at
       FROM sync_runs r
       WHERE r.company_id IS NOT NULL AND r.status IN ('failed','anomaly','rate_limited')
         AND r.started_at > COALESCE(
           (SELECT MAX(s.started_at) FROM sync_runs s WHERE s.company_id = r.company_id AND s.status = 'success'), 0)
       GROUP BY r.company_id`
    )
    .all() as Array<{ id: number; failures: number; last_attempt_at: number | null; rate_limited_at: number | null }>;
  return new Map<number, FailureStreak>(
    rows.map((row) => [
      row.id,
      { failures: row.failures, lastAttemptAt: row.last_attempt_at ?? 0, rateLimitedAt: row.rate_limited_at ?? undefined },
    ])
  );
}

export function upsertCompany(input: UpsertCompanyInput) {
  return upsertCompanyWithDb(getDb(), input);
}

export function setCompanyActive(id: number, active: boolean) {
  const result = getDb()
    .prepare(
      `UPDATE monitored_companies
       SET active = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(active ? 1 : 0, Date.now(), id);

  if (result.changes === 0) {
    throw new Error("Company not found");
  }
}

export function seedInitialCompanies() {
  const database = getDb();
  const seed = database.transaction(() => {
    let inserted = 0;
    let updated = 0;

    for (const company of initialMonitoredCompanies) {
      const result = upsertCompanyWithDb(database, {
        ...company,
        active: company.active ?? true,
      });

      if (result.inserted) {
        inserted += 1;
      } else {
        updated += 1;
      }
    }

    return { inserted, updated };
  });

  return seed();
}

export function listKnownJobsForSyncCandidates(
  companyId: number,
  externalJobIds: string[]
) {
  if (externalJobIds.length === 0) return [];

  const database = getDb();
  const statement = database.prepare(
    `SELECT external_job_id, source_updated_at, description_hash,
            description_snippet, score, score_reasons_json, excluded_reason
     FROM monitored_jobs
     WHERE company_id = ? AND external_job_id = ?`
  );

  return externalJobIds
    .map((externalJobId) =>
      statement.get(companyId, externalJobId) as
        | {
            external_job_id: string;
            source_updated_at: string | null;
            description_hash: string | null;
            description_snippet: string | null;
            score: number;
            score_reasons_json: string;
            excluded_reason: string | null;
          }
        | undefined
    )
    .filter((row): row is NonNullable<typeof row> => !!row)
    .map<KnownJobForSync>((row) => ({
      externalJobId: row.external_job_id,
      sourceUpdatedAt: row.source_updated_at ?? undefined,
      descriptionHash: row.description_hash ?? undefined,
      descriptionSnippet: row.description_snippet ?? undefined,
      score: row.score,
      scoreReasons: parseStringArray(row.score_reasons_json),
      excludedReason: row.excluded_reason ?? undefined,
    }));
}

export function storeCompanyJobs(
  company: MonitoredCompany,
  jobs: FetchedJob[],
  checkedAt: number,
  options: StoreJobsOptions
): SyncCompanyResult {
  const database = getDb();
  const discoverySource = options.discoverySource ?? company.atsType;
  const isAggregator = AGGREGATOR_SOURCES.has(discoverySource);
  const transaction = database.transaction(() => {
    const profile = getCandidateProfile(database);
    let inserted = 0;
    let updated = 0;
    let closed = 0;
    const touchedCanonical = new Set<number>();

    for (let job of jobs) {
      const existing = database
        .prepare(
          `SELECT * FROM monitored_jobs
           WHERE ats_type = ? AND source_company_key = ? AND external_job_id = ?`
        )
        .get(
          company.atsType,
          company.sourceCompanyKey,
          job.externalJobId
        ) as JobRow | undefined;

      // A source that explicitly marks a listing inactive is closure evidence
      // for a posting we know; unseen inactive listings are not imported.
      if (job.sourceActive === false) {
        if (existing && existing.closed_at === null) {
          closeSourceJob(database, existing.id, checkedAt, {
            method: "source_flag",
            evidence: `${discoverySource} marks the listing inactive`,
          });
          closed += 1;
          if (existing.canonical_job_id) touchedCanonical.add(existing.canonical_job_id);
        }
        continue;
      }

      // Sparse sources (aggregators) carry no description; keep one that a
      // previous enrichment stored instead of treating it as missing.
      if (!job.description && existing?.description_hash) {
        job = {
          ...job,
          descriptionHash: existing.description_hash,
          descriptionSnippet: job.descriptionSnippet ?? existing.description_snippet ?? undefined,
          preserveRecommendation: true,
        };
      }

      // A posting that arrives without its text (a cached detail, a sparse
      // feed) is judged on the full text stored with its recommendation. The
      // snippet alone stops before most requirement sections.
      const storedText =
        !job.description && existing
          ? (
              database
                .prepare(
                  `SELECT description FROM job_recommendations
                   WHERE (monitored_job_id = ? OR canonical_job_id = ?) AND description IS NOT NULL
                   ORDER BY LENGTH(description) DESC LIMIT 1`
                )
                .get(existing.id, existing.canonical_job_id ?? -1) as { description: string } | undefined
            )?.description
          : undefined;
      // A board's cached detail brings nothing new, so the judgment made
      // when the full text was read stands. Feeds that carry their own hints
      // (seasons, sponsorship flags) are always judged again.
      const judged = existing as (JobRow & Partial<StoredEvaluationColumns>) | undefined;
      const keepsEvaluation =
        !job.description &&
        !!judged?.description_hash &&
        !!judged.eligibility_status &&
        !!judged.eligibility_json &&
        !!judged.role_type &&
        judged.eligibility_profile_version === profile.version &&
        judged.title === job.title &&
        !job.seasons?.length &&
        !job.sourceMetadata;
      const evaluation: SourceEvaluation = keepsEvaluation
        ? {
            eligibilityStatus: judged.eligibility_status!,
            eligibilityJson: judged.eligibility_json!,
            eligibilityProfileVersion: profile.version,
            roleType: judged.role_type!,
            seasonsJson: judged.seasons_json,
          }
        : evaluateSourceJob(
            {
              title: job.title,
              description: job.description ?? storedText ?? job.descriptionSnippet ?? "",
              locations: job.locations ?? [job.location],
              seasons: job.seasons,
              sourceHints: sourceHintsFrom(job.sourceMetadata),
            },
            profile
          );
      const employer = job.employer?.trim() || company.company;
      const employerKey = normalizeEmployerKey(employer);
      const policyExclusion = job.excludedReason ? undefined : employerExclusion(employerKey, job.title);
      if (policyExclusion) job = { ...job, excludedReason: policyExclusion };
      const jobFields = {
        ...toStoredJobFields(company, job, checkedAt),
        employer,
        employerKey,
        discoverySource,
        sourceMetadataJson: job.sourceMetadata ? JSON.stringify(job.sourceMetadata) : null,
        ...evaluation,
        // Presence in the employer's own complete board is verification; an
        // aggregator's "active" flag is a claim, not a check of the posting.
        verifiedAt: options.feedComplete && !isAggregator ? checkedAt : null,
        verificationEvidence:
          options.feedComplete && !isAggregator ? `Present in complete ${discoverySource} feed` : null,
      };
      let monitoredJobId: number;

      if (existing) {
        database
          .prepare(
            `UPDATE monitored_jobs
             SET company = @company,
                 company_id = @companyId,
                 ats_type = @atsType,
                 source_company_key = @sourceCompanyKey,
                 ats_slug = @atsSlug,
                 requisition_id = @requisitionId,
                 title = @title,
                 location = @location,
                 locations_json = @locationsJson,
                 department = @department,
                 departments_json = @departmentsJson,
                 url = @url,
                 description_hash = COALESCE(@descriptionHash, description_hash),
                 description_snippet = COALESCE(@descriptionSnippet, description_snippet),
                 source_updated_at = @sourceUpdatedAt,
                 source_posted_at = @sourcePostedAt,
                 last_seen_at = @lastSeenAt,
                 closed_at = NULL,
                 score = @score,
                 score_reasons_json = @scoreReasonsJson,
                 excluded_reason = @excludedReason,
                 missing_count = 0,
                 status = CASE WHEN status = 'closed' THEN 'seen' ELSE status END,
                 employer = @employer,
                 employer_key = @employerKey,
                 discovery_source = @discoverySource,
                 source_metadata_json = COALESCE(@sourceMetadataJson, source_metadata_json),
                 seasons_json = @seasonsJson,
                 role_type = @roleType,
                 eligibility_status = @eligibilityStatus,
                 eligibility_json = @eligibilityJson,
                 eligibility_profile_version = @eligibilityProfileVersion,
                 verification_state = CASE
                   WHEN @verifiedAt IS NOT NULL THEN 'open'
                   WHEN closed_at IS NOT NULL THEN 'unverified'
                   ELSE verification_state END,
                 verified_at = COALESCE(@verifiedAt, verified_at),
                 verification_evidence = COALESCE(@verificationEvidence, verification_evidence),
                 updated_at = @updatedAt
             WHERE id = @id`
          )
          .run({ ...jobFields, id: existing.id });

        if (existing.closed_at !== null) {
          recordVerification(database, existing.id, checkedAt, {
            method: options.feedComplete ? "complete_feed" : "source_flag",
            result: "open",
            evidence: `Listing reappeared in ${discoverySource}`,
          });
        }
        monitoredJobId = existing.id;
        updated += 1;
      } else {
        const status: JobStatus =
          job.excludedReason || job.score < RECOMMENDATION_SCORE_THRESHOLD
            ? "seen"
            : "new";

        const result = database
          .prepare(
            `INSERT INTO monitored_jobs (
              created_at, updated_at, company, company_id, ats_type,
              source_company_key, ats_slug, external_job_id, requisition_id,
              title, location, locations_json, department, departments_json,
              url, description_hash, description_snippet, source_updated_at,
              source_posted_at, first_seen_at, last_seen_at, closed_at, score,
              score_reasons_json, excluded_reason, missing_count, status,
              employer, employer_key, discovery_source, source_metadata_json,
              seasons_json, role_type, eligibility_status, eligibility_json,
              eligibility_profile_version, verification_state, verified_at,
              verification_evidence
            ) VALUES (
              @createdAt, @updatedAt, @company, @companyId, @atsType,
              @sourceCompanyKey, @atsSlug, @externalJobId, @requisitionId,
              @title, @location, @locationsJson, @department, @departmentsJson,
              @url, @descriptionHash, @descriptionSnippet, @sourceUpdatedAt,
              @sourcePostedAt, @firstSeenAt, @lastSeenAt, NULL, @score,
              @scoreReasonsJson, @excludedReason, 0, @status,
              @employer, @employerKey, @discoverySource, @sourceMetadataJson,
              @seasonsJson, @roleType, @eligibilityStatus, @eligibilityJson,
              @eligibilityProfileVersion,
              CASE WHEN @verifiedAt IS NULL THEN 'unverified' ELSE 'open' END,
              @verifiedAt, @verificationEvidence
            )`
          )
          .run({
            ...jobFields,
            externalJobId: job.externalJobId,
            firstSeenAt: checkedAt,
            status,
          });

        monitoredJobId = Number(result.lastInsertRowid);
        inserted += 1;
      }

      const attached = attachSourceJob(database, monitoredJobId, checkedAt, {
        flagDuplicates: isAggregator,
      });
      touchedCanonical.add(attached.canonicalJobId);
      upsertRecommendation(
        database,
        company,
        job,
        monitoredJobId,
        attached.canonicalJobId,
        evaluation,
        profile.profile,
        checkedAt
      );
      // Exclusions come from the title, department, or employer, so a fetched
      // description cannot bring an excluded role back.
      if (!job.description && !job.descriptionHash && !job.excludedReason) {
        queueDescriptionEnrichment(database, monitoredJobId, job.url, checkedAt);
      }
    }

    // Only a complete feed can count absence toward closure. Search results,
    // filtered fetches, and truncated pages say nothing about missing jobs.
    if (options.feedComplete) {
      closed += closeStaleJobs(database, company._id, checkedAt, discoverySource, touchedCanonical);
    }
    for (const canonicalJobId of touchedCanonical) {
      const resolved = resolveCanonicalId(database, canonicalJobId);
      refreshCanonicalJob(database, resolved, checkedAt);
      syncRecommendationAvailability(database, resolved, checkedAt);
    }
    database
      .prepare(
        `UPDATE monitored_companies
         SET last_checked_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(checkedAt, checkedAt, company._id);

    return {
      company: company.company,
      totalFetched: jobs.length,
      inserted,
      updated,
      closed,
    };
  });

  return transaction();
}

export function listJobs(options: {
  status?: JobStatus;
  limit?: number;
  offset?: number;
}) {
  const limit = boundedLimit(options.limit, 100);
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const database = getDb();
  const rows = (
    options.status
      ? database
          .prepare(
            `SELECT * FROM monitored_jobs
             WHERE status = ?
             ORDER BY last_seen_at DESC, id DESC
             LIMIT ? OFFSET ?`
          )
          .all(options.status, limit + 1, offset)
      : database
          .prepare(
            `SELECT * FROM monitored_jobs
             ORDER BY last_seen_at DESC, id DESC
             LIMIT ? OFFSET ?`
          )
          .all(limit + 1, offset)
  ) as JobRow[];

  return {
    jobs: rows.slice(0, limit).map((row) => toJobSummary(mapJobRow(row))),
    hasMore: rows.length > limit,
    nextOffset: offset + limit,
  };
}

const RECOMMENDATION_SELECT = `
  SELECT r.*, c.employer AS canonical_employer, c.source_count AS canonical_source_count,
         c.eligibility_status AS canonical_eligibility_status,
         c.eligibility_json AS canonical_eligibility_json,
         c.verification_state AS canonical_verification_state,
         c.locations_json AS canonical_locations_json,
         c.employer_key AS canonical_employer_key,
         c.title_key AS canonical_title_key,
         COALESCE(c.role_type, j.role_type) AS role_type,
         j.first_seen_at, j.source_updated_at,
         COALESCE(c.source_posted_at, j.source_posted_at) AS posted_at
  FROM job_recommendations r
  LEFT JOIN monitored_jobs j ON j.id = r.monitored_job_id
  LEFT JOIN canonical_jobs c ON c.id = r.canonical_job_id`;

// Active recommendations never surface an explicitly ineligible job; unknown
// eligibility stays visible and is labelled.
const VISIBLE_ACTIVE = `(r.status <> 'active' OR c.eligibility_status IS NULL OR c.eligibility_status <> 'ineligible')`;

type RecommendationFilters = {
  area?: LocationArea;
  roleKind?: RoleKind;
  /** Hide postings older than this many days (see postedWithin). */
  maxAgeDays?: number;
  /** Active matches only: keep these employers (normalized keys). */
  employerKeys?: ReadonlySet<string>;
  /** "smaller" hides the largest employers (see employer-size). */
  employerSize?: EmployerSize;
  /** Active matches only: one entry per employer and title, the rest under `openings`. */
  groupRepeats?: boolean;
  now?: number;
};

export function getRecommendations(options: RecommendationFilters & { status?: RecommendationStatus; limit?: number }) {
  const limit = boundedLimit(options.limit, 250);
  const database = getDb();
  if (options.status === "active") {
    return listActiveRecommendations({ ...options, limit }, database);
  }
  // Location strings and posted dates need parsing, so those filters read
  // every row and apply the limit afterwards.
  const area = options.area ?? "all";
  const roleKind = options.roleKind ?? "all";
  const employerSize = options.employerSize ?? "all";
  const queryLimit =
    area === "all" && roleKind === "all" && employerSize === "all" && options.maxAgeDays === undefined ? limit : -1;
  const largeKeys = employerSize === "all" ? new Set<string>() : largeEmployerKeys(database);
  let rows: RecommendationRow[];

  if (options.status) {
    rows = database
      .prepare(
        `${RECOMMENDATION_SELECT}
         WHERE r.status = ?
         ORDER BY r.score DESC, r.last_recommended_at DESC, r.id DESC
         LIMIT ?`
      )
      .all(options.status, queryLimit) as RecommendationRow[];
  } else {
    rows = database
      .prepare(
        `${RECOMMENDATION_SELECT}
         WHERE ${VISIBLE_ACTIVE}
         ORDER BY r.last_recommended_at DESC, r.id DESC
         LIMIT ?`
      )
      .all(queryLimit) as RecommendationRow[];
  }

  if (queryLimit === -1) {
    rows = rows
      .filter(
        (row) =>
          (area === "all" || inLocationArea(recommendationLocations(row), area)) &&
          inRoleKind(row.role_type, roleKind) &&
          inEmployerSize(row.canonical_employer_key, employerSize, largeKeys) &&
          postedWithin({ postedAt: row.posted_at, firstSeenAt: row.first_seen_at }, options.maxAgeDays, options.now)
      )
      .slice(0, limit);
  }
  return rows.map((row) => mapRecommendationRow(row));
}

/**
 * Rank all matching roles before applying the optional page limit. Digests
 * and company summaries need the full set, including lower-ranked matches.
 */
export function listActiveRecommendations(
  options: RecommendationFilters & {
    limit?: number;
    firstRecommended?: { after: number; through: number };
  } = {},
  database: Database.Database = getDb()
): RecommendationSummary[] {
  const now = options.now ?? Date.now();
  const area = options.area ?? "all";
  const roleKind = options.roleKind ?? "all";
  const employerSize = options.employerSize ?? "all";
  const largeKeys = employerSize === "all" ? new Set<string>() : largeEmployerKeys(database);
  const window = options.firstRecommended;
  const interval = window ? "AND r.first_recommended_at > ? AND r.first_recommended_at <= ?" : "";
  const rows = database
    .prepare(`${RECOMMENDATION_SELECT} WHERE r.status = 'active' AND r.score >= ? AND ${VISIBLE_ACTIVE} ${interval}`)
    .all(RECOMMENDATION_SCORE_THRESHOLD, ...(window ? [window.after, window.through] : [])) as RecommendationRow[];
  if (!rows.length) return [];
  const preferences = loadTriagePreferences(database);
  const people = new Map<string, string[]>();
  for (const row of database
    .prepare("SELECT employer_key, name FROM contacts WHERE archived_at IS NULL AND name IS NOT NULL AND name <> '' ORDER BY id")
    .all() as Array<{ employer_key: string; name: string }>) {
    people.set(row.employer_key, [...(people.get(row.employer_key) ?? []), row.name]);
  }
  const inMail = new Map(
    (
      database
        .prepare(
          `SELECT id, canonical_job_id, applied_at, rejected_at FROM mail_application_suggestions
           WHERE status = 'pending' AND canonical_job_id IS NOT NULL`
        )
        .all() as Array<{ id: number; canonical_job_id: number; applied_at: number | null; rejected_at: number | null }>
    ).map((row) => [
      row.canonical_job_id,
      { suggestionId: row.id, appliedAt: row.applied_at ?? undefined, rejectedAt: row.rejected_at ?? undefined },
    ])
  );
  const ranked = rows
    .filter(
      (row) =>
        (!options.employerKeys || options.employerKeys.has(row.canonical_employer_key ?? "")) &&
        inEmployerSize(row.canonical_employer_key, employerSize, largeKeys) &&
        (area === "all" || inLocationArea(recommendationLocations(row), area)) &&
        inRoleKind(row.role_type, roleKind) &&
        postedWithin({ postedAt: row.posted_at, firstSeenAt: row.first_seen_at }, options.maxAgeDays, now)
    )
    .map((row) => ({
      row,
      rank: rankMatch(
        {
          score: row.score,
          scoreReasons: parseStringArray(row.score_reasons_json),
          title: row.title,
          description: row.description,
          employerKey: row.canonical_employer_key,
          eligibilityStatus: row.canonical_eligibility_status,
          postedAt: row.posted_at,
          firstSeenAt: row.first_seen_at,
          people: people.get(row.canonical_employer_key ?? ""),
          appliedInMail: inMail.has(row.canonical_job_id ?? 0),
        },
        preferences,
        now
      ),
    }))
    .sort((a, b) => b.rank.rank - a.rank.rank || b.row.last_recommended_at - a.row.last_recommended_at || b.row.id - a.row.id);
  // Grouped before the limit, so repeats of one role do not use up the page.
  const groups = options.groupRepeats ? groupRepeats(ranked) : ranked.map((entry) => ({ ...entry, repeats: [] }));
  return (options.limit === undefined ? groups : groups.slice(0, options.limit)).map(({ row, rank, repeats }) => ({
    ...mapRecommendationRow(row),
    rank: rank.rank,
    rankNotes: rank.notes,
    people: people.get(row.canonical_employer_key ?? ""),
    appliedInMail: inMail.get(row.canonical_job_id ?? 0),
    openings: repeats.length
      ? repeats.map((repeat) => ({
          monitoredJobId: repeat.monitored_job_id,
          canonicalJobId: repeat.canonical_job_id!,
          location: repeat.location,
          url: repeat.url,
          postedAt: repeat.posted_at ?? undefined,
        }))
      : undefined,
  }));
}

/** Folds an employer's openings with the same title into the best-ranked one. */
function groupRepeats<T extends { row: RecommendationRow }>(ranked: T[]) {
  const groups: Array<T & { repeats: RecommendationRow[] }> = [];
  const byRole = new Map<string, T & { repeats: RecommendationRow[] }>();
  for (const entry of ranked) {
    const { canonical_job_id, canonical_employer_key, canonical_title_key, role_type } = entry.row;
    const key =
      canonical_job_id && canonical_employer_key && canonical_title_key
        ? JSON.stringify([canonical_employer_key, canonical_title_key, role_type])
        : null;
    const lead = key ? byRole.get(key) : undefined;
    if (lead) {
      lead.repeats.push(entry.row);
      continue;
    }
    const group = { ...entry, repeats: [] };
    groups.push(group);
    if (key) byRole.set(key, group);
  }
  return groups;
}

export type BulkDismissFilter = {
  /** Postings older than this many days (by posted date, else first seen). */
  olderThanDays?: number;
  /** Every active match at this employer (canonical employer name). */
  employer?: string;
  /** Exactly these roles, by source job id. */
  monitoredJobIds?: number[];
};

/** Roles a bulk dismissal would cover: one per canonical job. */
function bulkDismissTargets(database: Database.Database, filter: BulkDismissFilter, now: number) {
  if (filter.olderThanDays === undefined && !filter.employer && !filter.monitoredJobIds?.length) throw new Error("Choose what to dismiss");
  const only = filter.monitoredJobIds ? new Set(filter.monitoredJobIds) : null;
  const rows = database
    .prepare(
      `SELECT r.monitored_job_id, r.canonical_job_id, c.employer AS employer, j.first_seen_at,
              COALESCE(c.source_posted_at, j.source_posted_at) AS posted_at
       FROM job_recommendations r
       LEFT JOIN monitored_jobs j ON j.id = r.monitored_job_id
       LEFT JOIN canonical_jobs c ON c.id = r.canonical_job_id
       WHERE r.status = 'active' AND r.score >= ? AND ${VISIBLE_ACTIVE}`
    )
    .all(RECOMMENDATION_SCORE_THRESHOLD) as Array<{
    monitored_job_id: number;
    canonical_job_id: number | null;
    employer: string | null;
    first_seen_at: number | null;
    posted_at: string | null;
  }>;
  const seen = new Set<number>();
  return rows.filter((row) => {
    if (only && !only.has(row.monitored_job_id)) return false;
    if (filter.employer && row.employer !== filter.employer) return false;
    if (
      filter.olderThanDays !== undefined &&
      postedWithin({ postedAt: row.posted_at, firstSeenAt: row.first_seen_at }, filter.olderThanDays, now)
    ) {
      return false;
    }
    const key = row.canonical_job_id ?? -row.monitored_job_id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function countBulkDismiss(filter: BulkDismissFilter, now = Date.now()) {
  return bulkDismissTargets(getDb(), filter, now).length;
}

/** Dismisses every matching role and returns their source job ids, for Undo. */
export function bulkDismiss(filter: BulkDismissFilter, now = Date.now()) {
  const database = getDb();
  const run = database.transaction(() => {
    const targets = bulkDismissTargets(database, filter, now);
    // Clearing out one employer is a statement about the employer.
    const dismissReason = filter.employer && filter.olderThanDays === undefined && !filter.monitoredJobIds ? ("company" as const) : undefined;
    for (const target of targets) setJobStatus(target.monitored_job_id, "dismissed", { dismissReason });
    return targets.map((target) => target.monitored_job_id);
  });
  return run();
}

/** Undo for a bulk dismissal. */
export function restoreDismissed(monitoredJobIds: number[]) {
  const database = getDb();
  const ids = uniquePositiveIds(monitoredJobIds);
  const run = database.transaction(() => {
    let restored = 0;
    for (const id of ids) {
      const row = database.prepare("SELECT status FROM monitored_jobs WHERE id = ?").get(id) as { status: string } | undefined;
      if (row?.status !== "dismissed") continue;
      setJobStatus(id, "new");
      restored += 1;
    }
    return restored;
  });
  return run();
}

type CountFilter = { maxAgeDays?: number; employerSize?: EmployerSize; now?: number };

function countableActiveRecommendations({ maxAgeDays, employerSize = "all", now }: CountFilter) {
  const database = getDb();
  const largeKeys = employerSize === "all" ? new Set<string>() : largeEmployerKeys(database);
  const rows = database
    .prepare(
      `SELECT r.location, c.locations_json AS canonical_locations_json, j.first_seen_at,
              c.employer_key AS canonical_employer_key,
              COALESCE(c.role_type, j.role_type) AS role_type,
              COALESCE(c.source_posted_at, j.source_posted_at) AS posted_at
       FROM job_recommendations r
       LEFT JOIN monitored_jobs j ON j.id = r.monitored_job_id
       LEFT JOIN canonical_jobs c ON c.id = r.canonical_job_id
       WHERE r.status = 'active' AND r.score >= ? AND ${VISIBLE_ACTIVE}`
    )
    .all(RECOMMENDATION_SCORE_THRESHOLD) as Array<
    Pick<
      RecommendationRow,
      "location" | "canonical_locations_json" | "posted_at" | "first_seen_at" | "role_type" | "canonical_employer_key"
    >
  >;
  return rows.filter(
    (row) =>
      inEmployerSize(row.canonical_employer_key, employerSize, largeKeys) &&
      postedWithin({ postedAt: row.posted_at, firstSeenAt: row.first_seen_at }, maxAgeDays, now)
  );
}

/** How many active recommendations fall in each home area, within one role type. */
export function getRecommendationAreaCounts(
  options: CountFilter & { roleKind?: RoleKind } = {}
): LocationAreaCounts {
  return countLocationAreas(
    countableActiveRecommendations(options)
      .filter((row) => inRoleKind(row.role_type, options.roleKind ?? "all"))
      .map(recommendationLocations)
  );
}

/** How many active recommendations are internships or full-time, within one area. */
export function getRecommendationRoleCounts(
  options: CountFilter & { area?: LocationArea } = {}
): RoleKindCounts {
  const area = options.area ?? "all";
  return countRoleKinds(
    countableActiveRecommendations(options)
      .filter((row) => area === "all" || inLocationArea(recommendationLocations(row), area))
      .map((row) => row.role_type)
  );
}

/** How many active recommendations are at any employer, and at smaller ones, within one area and role type. */
export function getRecommendationSizeCounts(
  options: { maxAgeDays?: number; area?: LocationArea; roleKind?: RoleKind; now?: number } = {}
): EmployerSizeCounts {
  const area = options.area ?? "all";
  const rows = countableActiveRecommendations({ maxAgeDays: options.maxAgeDays, now: options.now }).filter(
    (row) =>
      (area === "all" || inLocationArea(recommendationLocations(row), area)) &&
      inRoleKind(row.role_type, options.roleKind ?? "all")
  );
  const largeKeys = largeEmployerKeys(getDb());
  return {
    all: rows.length,
    smaller: rows.filter((row) => inEmployerSize(row.canonical_employer_key, "smaller", largeKeys)).length,
  };
}

function recommendationLocations(row: Pick<RecommendationRow, "location" | "canonical_locations_json">) {
  return [row.location, ...(row.canonical_locations_json ? parseStringArray(row.canonical_locations_json) : [])];
}

export function getMorningReportRoles(options: { limit?: number } = {}) {
  const limit =
    options.limit === undefined ? 500 : boundedLimit(options.limit, 500);
  const rows = getDb()
    .prepare(
      `SELECT r.*, j.first_seen_at, j.source_updated_at,
              COALESCE(c.source_posted_at, j.source_posted_at) AS posted_at,
              c.employer AS canonical_employer,
              c.source_count AS canonical_source_count,
              c.eligibility_status AS canonical_eligibility_status,
              c.eligibility_json AS canonical_eligibility_json,
              c.verification_state AS canonical_verification_state
       FROM job_recommendations r
       INNER JOIN monitored_jobs j ON j.id = r.monitored_job_id
       LEFT JOIN canonical_jobs c ON c.id = r.canonical_job_id
       WHERE r.status = 'active'
         AND r.notified_at IS NULL
         AND r.score >= ?
         AND ${VISIBLE_ACTIVE}
       ORDER BY r.score DESC, j.first_seen_at DESC, r.id DESC
       LIMIT ?`
    )
    .all(RECOMMENDATION_SCORE_THRESHOLD, limit) as MorningReportRow[];

  return rows.map<MorningReportRole>((row) => {
    const recommendation = mapRecommendationRow(row);
    return {
      _id: recommendation._id,
      monitoredJobId: recommendation.monitoredJobId,
      company: recommendation.company,
      title: recommendation.title,
      location: recommendation.location,
      firstSeenAt: row.first_seen_at,
      postedAt: row.posted_at ?? undefined,
      updatedAt: row.source_updated_at ?? undefined,
      url: recommendation.url,
      score: recommendation.score,
      reason: buildMorningReportReason(recommendation.scoreReasons, recommendation.eligibilityStatus),
    };
  });
}

export function markMorningReportRolesNotified(recommendationIds: number[]) {
  const ids = uniquePositiveIds(recommendationIds);
  const notifiedAt = Date.now();

  if (ids.length === 0) {
    return { marked: 0, notifiedAt };
  }

  const placeholders = ids.map(() => "?").join(", ");
  const result = getDb()
    .prepare(
      `UPDATE job_recommendations
       SET notified_at = ?, updated_at = ?
       WHERE id IN (${placeholders})
         AND status = 'active'
         AND notified_at IS NULL`
    )
    .run(notifiedAt, notifiedAt, ...ids);

  return { marked: result.changes, notifiedAt };
}

export type ApplicationContext = {
  resumeVariantId?: string;
  applicationChannel?: string;
  /** When the application was actually submitted, if not now (logged after the fact). */
  submittedAt?: number;
  /** Why the role was dismissed, when the user said; ranking learns from it. */
  dismissReason?: DismissReason;
};

/**
 * Human state belongs to the canonical job, so dismissing or applying via any
 * source applies to every duplicate. `closed` is a manual availability
 * verification, not a human state.
 */
export function setJobStatus(id: number, status: JobStatus, context: ApplicationContext = {}) {
  const database = getDb();
  const transaction = database.transaction(() => {
    const now = Date.now();
    const row = database
      .prepare("SELECT id, canonical_job_id FROM monitored_jobs WHERE id = ?")
      .get(id) as { id: number; canonical_job_id: number | null } | undefined;
    if (!row) throw new Error("Job not found");
    const canonicalJobId = row.canonical_job_id
      ? resolveCanonicalId(database, row.canonical_job_id)
      : attachSourceJob(database, id, now).canonicalJobId;

    if (status === "closed") {
      closeSourceJob(database, id, now, { method: "manual", evidence: "Marked closed by user" });
      refreshCanonicalJob(database, canonicalJobId, now);
      syncRecommendationAvailability(database, canonicalJobId, now);
      return;
    }

    database
      .prepare("UPDATE monitored_jobs SET status = ?, updated_at = ? WHERE id = ?")
      .run(status, now, id);
    setCanonicalUserState(database, canonicalJobId, status, now);

    if (status === "dismissed" && context.dismissReason) {
      database
        .prepare(
          `INSERT INTO job_dismissals (canonical_job_id, reason, created_at) VALUES (?, ?, ?)
           ON CONFLICT(canonical_job_id) DO UPDATE SET reason = excluded.reason, created_at = excluded.created_at`
        )
        .run(canonicalJobId, context.dismissReason, now);
    } else {
      database.prepare("DELETE FROM job_dismissals WHERE canonical_job_id = ?").run(canonicalJobId);
    }

    if (status === "new" || status === "seen") {
      // Undoing a dismissal or application reactivates the recommendation.
      database
        .prepare(
          `UPDATE job_recommendations SET status = 'active', updated_at = ?
           WHERE canonical_job_id = ? AND status IN ('dismissed', 'applied')`
        )
        .run(now, canonicalJobId);
      database
        .prepare(
          `UPDATE monitored_jobs SET status = ?, updated_at = ?
           WHERE canonical_job_id = ? AND status IN ('dismissed', 'applied')`
        )
        .run(status, now, canonicalJobId);
    }

    if (status === "applied") {
      recordApplicationSubmitted(database, canonicalJobId, id, now, context);
    }
  });

  transaction();
}

/**
 * Attribution: one application per canonical job (duplicates never inflate
 * counts). `discovery_source` is first-touch — the source that surfaced the
 * job earliest — and is frozen at submission with the resume variant.
 */
export function recordApplicationSubmitted(
  database: Database.Database,
  canonicalJobId: number,
  actedOnSourceJobId: number,
  now: number,
  context: ApplicationContext,
  source: "user" | "tracker" = "user"
) {
  const firstTouch = database
    .prepare(
      `SELECT id, discovery_source, role_type FROM monitored_jobs
       WHERE canonical_job_id = ? ORDER BY first_seen_at ASC, id ASC LIMIT 1`
    )
    .get(canonicalJobId) as { id: number; discovery_source: string | null; role_type: string | null } | undefined;
  // Without an explicit variant, attribute the latest variant built for this
  // job so outcomes can be compared by resume version.
  const latestVariant = context.resumeVariantId
    ? undefined
    : (database
        .prepare("SELECT id FROM resume_variants WHERE canonical_job_id = ? ORDER BY created_at DESC, id DESC LIMIT 1")
        .get(canonicalJobId) as { id: number } | undefined);
  const result = database
    .prepare(
      `INSERT INTO applications (
         created_at, updated_at, canonical_job_id, attributed_source_job_id,
         discovery_source, application_channel, role_category, resume_variant_id, submitted_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(canonical_job_id) DO NOTHING`
    )
    .run(
      now,
      now,
      canonicalJobId,
      firstTouch?.id ?? actedOnSourceJobId,
      firstTouch?.discovery_source ?? null,
      context.applicationChannel ?? null,
      firstTouch?.role_type ?? null,
      context.resumeVariantId ?? (latestVariant ? `variant:${latestVariant.id}` : null),
      context.submittedAt ?? now
    );
  if (result.changes === 0) return;
  const applicationId = Number(result.lastInsertRowid);
  database
    .prepare(
      `INSERT INTO application_events (created_at, application_id, event_type, occurred_at, source, notes)
       VALUES (?, ?, 'submitted', ?, ?, NULL)`
    )
    .run(now, applicationId, context.submittedAt ?? now, source);
  // Outreach that started before applying is tracked against the application.
  database
    .prepare("UPDATE outreach_threads SET application_id = ? WHERE canonical_job_id = ? AND application_id IS NULL")
    .run(applicationId, canonicalJobId);
}

export function rescoreStoredJobs(limit?: number) {
  const database = getDb();
  const rows = database
    .prepare(
      // Email stand-ins record an application, not a posting to rank.
      `SELECT * FROM monitored_jobs
       WHERE discovery_source IS NOT 'email'
       ORDER BY last_seen_at DESC, id DESC
       LIMIT ?`
    )
    .all(limit === undefined ? -1 : boundedLimit(limit, 1_000_000)) as JobRow[];
  const transaction = database.transaction(() => {
    const profile = getCandidateProfile(database);
    const now = Date.now();
    const canonicalIds = new Set<number>();
    const promotions: Array<{
      row: JobRow;
      job: ReturnType<typeof mapJobRow>;
      scoreResult: ReturnType<typeof scoreJob>;
      roleType: string;
      description: string;
    }> = [];

    for (const row of rows) {
      const job = mapJobRow(row);
      const recommendation = database
        .prepare("SELECT description FROM job_recommendations WHERE monitored_job_id = ?")
        .get(job._id) as { description: string } | undefined;
      const description = recommendation?.description ?? job.descriptionSnippet ?? "";
      const scoreResult = withEmployerPolicy(
        scoreJob(
          job.title,
          job.locations ?? [job.location],
          job.departments ?? (job.department ? [job.department] : []),
          description
        ),
        row.employer_key,
        job.title
      );
      const evaluation = evaluateSourceJob(
        postingFromRow({ ...row, description: recommendation?.description ?? null }),
        profile
      );
      const hidden =
        !!scoreResult.excludedReason ||
        scoreResult.score < RECOMMENDATION_SCORE_THRESHOLD ||
        evaluation.eligibilityStatus === "ineligible";

      database
        .prepare(
          `UPDATE monitored_jobs
           SET score = ?, score_reasons_json = ?, excluded_reason = ?,
               status = CASE WHEN status = 'new' AND ? = 1 THEN 'seen' ELSE status END,
               eligibility_status = ?, eligibility_json = ?, eligibility_profile_version = ?,
               role_type = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          scoreResult.score,
          JSON.stringify(scoreResult.reasons),
          scoreResult.excludedReason ?? null,
          hidden ? 1 : 0,
          evaluation.eligibilityStatus,
          evaluation.eligibilityJson,
          evaluation.eligibilityProfileVersion,
          evaluation.roleType,
          now,
          job._id
        );
      database
        .prepare(
          `UPDATE job_recommendations SET score = ?, score_reasons_json = ?, updated_at = ?
           WHERE monitored_job_id = ?`
        )
        .run(scoreResult.score, JSON.stringify(scoreResult.reasons), now, job._id);
      if (row.canonical_job_id) canonicalIds.add(resolveCanonicalId(database, row.canonical_job_id));
      // Sync only fetches descriptions for roles that pass the title gate, so a
      // role a looser gate now admits has none and cannot reach the threshold.
      if (
        row.excluded_reason &&
        !scoreResult.excludedReason &&
        !row.closed_at &&
        !row.description_hash &&
        !description &&
        evaluation.eligibilityStatus !== "ineligible"
      ) {
        queueDescriptionEnrichment(database, job._id, job.url, now);
      }
      if (!hidden && !row.closed_at && !recommendation) {
        promotions.push({ row, job, scoreResult, roleType: evaluation.roleType, description });
      }
    }

    for (const id of canonicalIds) refreshCanonicalJob(database, id, now);

    // Sync only creates recommendations from freshly fetched detail, and
    // cached boards (Greenhouse) skip that. Without this, a role that newly
    // qualifies under updated scoring would never reach the queue.
    let promoted = 0;
    for (const { row, job, scoreResult, roleType, description } of promotions) {
      if (!row.canonical_job_id) continue;
      const canonicalJobId = resolveCanonicalId(database, row.canonical_job_id);
      const hasRecommendation = database
        .prepare("SELECT 1 FROM job_recommendations WHERE canonical_job_id = ? OR monitored_job_id = ?")
        .get(canonicalJobId, job._id);
      if (hasRecommendation) continue;
      // Snippets are capped at 800 characters; fetch the full posting.
      if (description.length < 2000) queueDescriptionEnrichment(database, job._id, job.url, now);
      const company = row.company_id ? getCompanyForSync(row.company_id) : null;
      if (!company) continue;
      upsertRecommendation(
        database,
        company,
        {
          externalJobId: job.externalJobId,
          title: job.title,
          location: job.location,
          locations: job.locations,
          department: job.department,
          url: job.url,
          description,
          descriptionHash: row.description_hash ?? undefined,
          score: scoreResult.score,
          scoreReasons: scoreResult.reasons,
          excludedReason: scoreResult.excludedReason,
        },
        job._id,
        canonicalJobId,
        { roleType },
        profile.profile,
        now
      );
      promoted += 1;
    }

    const relevance = refreshRecommendationRelevance(database, [...canonicalIds], profile.profile, now);
    return { rescored: rows.length, promotedRecommendations: promoted, staleRecommendations: relevance.staled };
  });

  return transaction();
}

/** Saves a new profile version and re-evaluates eligibility everywhere. */
export function updateCandidateProfile(input: Partial<CandidateProfile>) {
  const database = getDb();
  const transaction = database.transaction(() => {
    const stored = saveCandidateProfile(input, database);
    const touched = reevaluateStoredJobs(database, stored, { onlyStale: true });
    const now = Date.now();
    const canonicalIds = new Set<number>();
    const lookup = database.prepare("SELECT canonical_job_id FROM monitored_jobs WHERE id = ?");
    for (const id of touched) {
      const row = lookup.get(id) as { canonical_job_id: number | null } | undefined;
      if (row?.canonical_job_id) canonicalIds.add(resolveCanonicalId(database, row.canonical_job_id));
    }
    for (const id of canonicalIds) refreshCanonicalJob(database, id, now);
    const relevance = refreshRecommendationRelevance(database, [...canonicalIds], stored.profile, now);
    return { profile: stored, reevaluated: touched.size, ...relevance };
  });
  return transaction();
}

export function readCandidateProfile() {
  return getCandidateProfile(getDb());
}

/**
 * Stores an enriched description for a sparse source record and re-runs
 * scoring, eligibility, and recommendation with the full text.
 */
export function applyEnrichedDescription(monitoredJobId: number, description: string, now = Date.now()) {
  const database = getDb();
  const transaction = database.transaction(() => {
    const row = database.prepare("SELECT * FROM monitored_jobs WHERE id = ?").get(monitoredJobId) as JobRow | undefined;
    if (!row) return;
    const company = row.company_id ? getCompanyForSync(row.company_id) : null;
    if (!company) return;
    const profile = getCandidateProfile(database);
    const job = mapJobRow(row);
    const descriptionHash = createHash("sha256").update(description).digest("hex");
    const score = withEmployerPolicy(
      scoreJob(
        job.title,
        job.locations ?? [job.location],
        job.departments ?? (job.department ? [job.department] : []),
        description
      ),
      row.employer_key,
      job.title
    );
    const evaluation = evaluateSourceJob(postingFromRow({ ...row, description }), profile);
    database
      .prepare(
        `UPDATE monitored_jobs SET description_hash = ?, description_snippet = ?, score = ?,
           score_reasons_json = ?, excluded_reason = ?, eligibility_status = ?, eligibility_json = ?,
           eligibility_profile_version = ?, role_type = ?, seasons_json = COALESCE(?, seasons_json),
           updated_at = ?
         WHERE id = ?`
      )
      .run(
        descriptionHash,
        description.slice(0, 800),
        score.score,
        JSON.stringify(score.reasons),
        score.excludedReason ?? null,
        evaluation.eligibilityStatus,
        evaluation.eligibilityJson,
        evaluation.eligibilityProfileVersion,
        evaluation.roleType,
        evaluation.seasonsJson,
        now,
        monitoredJobId
      );
    const canonicalJobId = attachSourceJob(database, monitoredJobId, now).canonicalJobId;
    upsertRecommendation(
      database,
      company,
      {
        externalJobId: job.externalJobId,
        title: job.title,
        location: job.location,
        locations: job.locations,
        department: job.department,
        url: job.url,
        description,
        descriptionHash,
        score: score.score,
        scoreReasons: score.reasons,
        excludedReason: score.excludedReason,
      },
      monitoredJobId,
      canonicalJobId,
      evaluation,
      profile.profile,
      now
    );
  });
  transaction();
}

export function closeSourceJobFromVerification(
  monitoredJobId: number,
  detail: { evidence: string; httpStatus?: number },
  now = Date.now()
) {
  const database = getDb();
  const transaction = database.transaction(() => {
    closeSourceJob(database, monitoredJobId, now, { method: "http", ...detail });
    const row = database
      .prepare("SELECT canonical_job_id FROM monitored_jobs WHERE id = ?")
      .get(monitoredJobId) as { canonical_job_id: number | null } | undefined;
    if (row?.canonical_job_id) {
      const id = resolveCanonicalId(database, row.canonical_job_id);
      refreshCanonicalJob(database, id, now);
      syncRecommendationAvailability(database, id, now);
    }
  });
  transaction();
}

/** Records a non-closing verification (open, blocked, inconclusive). */
export function recordSourceVerification(
  monitoredJobId: number,
  detail: { result: "open" | "blocked" | "inconclusive"; evidence: string; httpStatus?: number },
  now = Date.now()
) {
  const database = getDb();
  const transaction = database.transaction(() => {
    recordVerification(database, monitoredJobId, now, { method: "http", ...detail });
    // Blocked and inconclusive checks are recorded but never change availability.
    database
      .prepare(
        `UPDATE monitored_jobs SET verification_state = ?, verified_at = ?, verification_evidence = ?
         WHERE id = ?`
      )
      .run(detail.result, now, detail.evidence.slice(0, 2000), monitoredJobId);
    const row = database
      .prepare("SELECT canonical_job_id FROM monitored_jobs WHERE id = ?")
      .get(monitoredJobId) as { canonical_job_id: number | null } | undefined;
    if (row?.canonical_job_id) refreshCanonicalJob(database, resolveCanonicalId(database, row.canonical_job_id), now);
  });
  transaction();
}

export function cleanupLegacyDescriptions() {
  return {
    scanned: 0,
    updated: 0,
    batches: 0,
    done: true,
  };
}

export function startSyncRun(company: MonitoredCompany) {
  const startedAt = Date.now();
  const result = getDb()
    .prepare(
      `INSERT INTO sync_runs (
        created_at, started_at, company_id, company, source_type, status
      ) VALUES (?, ?, ?, ?, ?, 'running')`
    )
    .run(startedAt, startedAt, company._id, company.company, company.atsType);
  return { id: Number(result.lastInsertRowid), startedAt };
}

export function finishSyncRun(
  id: number,
  startedAt: number,
  status: Exclude<SyncRunStatus, "running">,
  result?: Partial<SyncCompanyResult>,
  error?: string
) {
  const finishedAt = Date.now();
  getDb()
    .prepare(
      `UPDATE sync_runs SET
        finished_at = ?, status = ?, total_fetched = ?, inserted = ?,
        updated = ?, closed = ?, duration_ms = ?, error = ?
       WHERE id = ?`
    )
    .run(
      finishedAt,
      status,
      result?.totalFetched ?? null,
      result?.inserted ?? null,
      result?.updated ?? null,
      result?.closed ?? null,
      finishedAt - startedAt,
      error ?? null,
      id
    );
}

/**
 * Drops runs older than `keepDays`, except each company's latest success and
 * everything after it, which the health page counts as consecutive failures.
 */
export function pruneSyncHistory(now = Date.now(), keepDays = 30) {
  return getDb()
    .prepare(
      `DELETE FROM sync_runs
       WHERE started_at < ?
         AND (company_id IS NULL OR started_at < (
           SELECT MAX(s.started_at) FROM sync_runs s
           WHERE s.company_id = sync_runs.company_id AND s.status = 'success'
         ))`
    )
    .run(now - keepDays * 86_400_000).changes;
}

/** Folds the write-ahead log back into the database file and shrinks it. */
export function checkpointDatabase() {
  return getDb().pragma("wal_checkpoint(TRUNCATE)", { simple: false }) as Array<{
    busy: number;
    log: number;
    checkpointed: number;
  }>;
}

export function getCompanyOpenJobCount(companyId: number) {
  return (
    getDb()
      .prepare(
        `SELECT COUNT(*) AS count FROM monitored_jobs
         WHERE company_id = ? AND status IN ('new', 'seen')`
      )
      .get(companyId) as { count: number }
  ).count;
}

export function listSearchProfiles(): SearchProfile[] {
  const rows = getDb()
    .prepare("SELECT * FROM search_profiles ORDER BY priority, name")
    .all() as SearchProfileRow[];
  return rows.map(mapSearchProfileRow);
}

export function upsertSearchProfile(input: SearchProfileInput, id?: number) {
  const normalized = normalizeSearchProfile(input);
  const database = getDb();
  const now = Date.now();
  if (id) {
    const result = database
      .prepare(
        `UPDATE search_profiles SET name = @name, enabled = @enabled,
         priority = @priority, queries_json = @queriesJson,
         locations_json = @locationsJson,
         negative_keywords_json = @negativeKeywordsJson,
         source_types_json = @sourceTypesJson,
         maximum_age_hours = @maximumAgeHours, minimum_score = @minimumScore,
         remote_only = @remoteOnly, updated_at = @updatedAt WHERE id = @id`
      )
      .run({ ...normalized, id, updatedAt: now });
    if (!result.changes) throw new Error("Search profile not found");
    return { id };
  }
  const result = database
    .prepare(
      `INSERT INTO search_profiles (
        created_at, updated_at, name, enabled, priority, queries_json,
        locations_json, negative_keywords_json, source_types_json,
        maximum_age_hours, minimum_score, remote_only
      ) VALUES (@createdAt, @updatedAt, @name, @enabled, @priority, @queriesJson,
        @locationsJson, @negativeKeywordsJson, @sourceTypesJson,
        @maximumAgeHours, @minimumScore, @remoteOnly)
      ON CONFLICT(name) DO UPDATE SET enabled=excluded.enabled,
        priority=excluded.priority, queries_json=excluded.queries_json,
        locations_json=excluded.locations_json,
        negative_keywords_json=excluded.negative_keywords_json,
        source_types_json=excluded.source_types_json,
        maximum_age_hours=excluded.maximum_age_hours,
        minimum_score=excluded.minimum_score, remote_only=excluded.remote_only,
        updated_at=excluded.updated_at`
    )
    .run({ ...normalized, createdAt: now, updatedAt: now });
  return { id: Number(result.lastInsertRowid) };
}

export function seedDefaultSearchProfiles() {
  const defaults: SearchProfileInput[] = [
    {
      name: "Seattle early-career software",
      enabled: true,
      priority: 1,
      queries: ["software engineer", "software developer", "SDE", "new grad software"],
      locations: ["Seattle, WA", "Bellevue, WA", "Redmond, WA", "Kirkland, WA"],
      negativeKeywords: ["senior", "staff", "principal", "manager"],
      sourceTypes: ["adzuna", "usajobs"],
      maximumAgeHours: 168,
      minimumScore: 12,
      remoteOnly: false,
    },
    {
      name: "US remote backend and platform",
      enabled: true,
      priority: 2,
      queries: ["backend engineer", "platform engineer", "infrastructure engineer", "site reliability engineer", "developer tools"],
      locations: ["United States"],
      negativeKeywords: ["senior", "staff", "principal", "lead", "manager"],
      sourceTypes: ["adzuna"],
      maximumAgeHours: 168,
      minimumScore: 12,
      remoteOnly: true,
    },
  ];
  defaults.push({
    name: "Software engineering internships",
    enabled: true,
    priority: 1,
    queries: ["software engineer intern", "software engineering internship", "backend intern"],
    locations: ["Seattle, WA", "United States"],
    negativeKeywords: ["phd", "senior"],
    sourceTypes: ["adzuna"],
    maximumAgeHours: 336,
    minimumScore: 12,
    remoteOnly: false,
  });
  for (const profile of defaults) upsertSearchProfile(profile);
  return { seeded: defaults.length };
}

export function getSyncHealth(): SyncHealthSummary {
  const database = getDb();
  const companies = listActiveSupportedCompanies(1000);
  const recentRuns = database
    .prepare("SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT 100")
    .all() as SyncRunRow[];
  const latestRuns = database
    .prepare(
      `SELECT r.* FROM sync_runs r
       INNER JOIN (
         SELECT company_id, MAX(started_at) AS max_started
         FROM sync_runs WHERE company_id IS NOT NULL GROUP BY company_id
       ) latest ON latest.company_id = r.company_id AND latest.max_started = r.started_at`
    )
    .all() as SyncRunRow[];
  const latestByCompany = new Map<number, SyncRunRow>();
  for (const run of latestRuns) {
    if (run.company_id && !latestByCompany.has(run.company_id)) latestByCompany.set(run.company_id, run);
  }
  const streaks = listFailureStreaks(database);
  const companyHealth = companies.map((company) => {
    const run = latestByCompany.get(company._id);
    const streak = streaks.get(company._id);
    return {
      id: company._id,
      company: company.company,
      atsType: company.atsType,
      priority: company.priority,
      lastCheckedAt: company.lastCheckedAt,
      lastStatus: run?.status,
      lastError: run?.error ?? undefined,
      consecutiveFailures: streak?.failures ?? 0,
      nextDueAt: getNextDueAt(company, streak),
    };
  });
  const now = Date.now();
  const jobsLast24Hours = (
    database.prepare("SELECT COUNT(*) AS count FROM monitored_jobs WHERE first_seen_at >= ?").get(now - 86_400_000) as { count: number }
  ).count;
  return {
    generatedAt: now,
    totals: {
      activeCompanies: companies.length,
      healthyCompanies: companyHealth.filter((item) => item.lastStatus === "success" && item.nextDueAt > now).length,
      staleCompanies: companyHealth.filter((item) => item.nextDueAt <= now).length,
      failingCompanies: companyHealth.filter((item) => item.consecutiveFailures > 0).length,
      rateLimitedCompanies: companyHealth.filter((item) => item.lastStatus === "rate_limited").length,
      customCompanies: companyHealth.filter((item) => item.atsType === "custom").length,
      jobsLast24Hours,
    },
    recentRuns: recentRuns.map(mapSyncRunRow),
    companies: companyHealth,
    workdayPauses: listWorkdayCooldowns(now),
  };
}

function upsertCompanyWithDb(
  database: Database.Database,
  input: UpsertCompanyInput
) {
  const normalized = normalizeCompanyInput(input);
  const now = Date.now();
  const existing = database
    .prepare(
      `SELECT id FROM monitored_companies
       WHERE ats_type = ? AND source_company_key = ?`
    )
    .get(normalized.atsType, normalized.sourceCompanyKey) as
    | { id: number }
    | undefined;

  if (existing) {
    database
      .prepare(
        `UPDATE monitored_companies
         SET company = @company,
             careers_url = @careersUrl,
             ats_type = @atsType,
             source_company_key = @sourceCompanyKey,
             ats_slug = @atsSlug,
             priority = @priority,
             active = @active,
             notes = @notes,
             updated_at = @updatedAt
         WHERE id = @id`
      )
      .run({
        ...normalized,
        id: existing.id,
        updatedAt: now,
      });

    return { id: existing.id, inserted: false };
  }

  const result = database
    .prepare(
      `INSERT INTO monitored_companies (
        created_at, updated_at, company, careers_url, ats_type,
        source_company_key, ats_slug, priority, active, notes
      ) VALUES (
        @createdAt, @updatedAt, @company, @careersUrl, @atsType,
        @sourceCompanyKey, @atsSlug, @priority, @active, @notes
      )`
    )
    .run({
      ...normalized,
      createdAt: now,
      updatedAt: now,
    });

  return { id: Number(result.lastInsertRowid), inserted: true };
}

function normalizeCompanyInput(input: UpsertCompanyInput) {
  if (!SUPPORTED_ATS.has(input.atsType)) {
    throw new Error("Unsupported ATS type");
  }

  assertSafeUrl(input.careersUrl);

  const company = input.company.trim();
  const careersUrl = input.careersUrl.trim();
  const sourceCompanyKey = input.sourceCompanyKey.trim();

  if (!company) throw new Error("Company is required");
  if (!sourceCompanyKey) throw new Error("Source company key is required");

  return {
    company,
    careersUrl,
    atsType: input.atsType,
    sourceCompanyKey,
    atsSlug: optionalString(input.atsSlug),
    priority: Math.max(1, Math.min(5, Math.floor(input.priority))),
    active: input.active === false ? 0 : 1,
    notes: optionalString(input.notes),
  };
}

function assertSafeUrl(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Careers URL must use http or https");
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("http")) throw error;
    throw new Error("Invalid careers URL");
  }
}

function toStoredJobFields(
  company: MonitoredCompany,
  job: FetchedJob,
  checkedAt: number
) {
  return {
    createdAt: checkedAt,
    updatedAt: checkedAt,
    company: company.company,
    companyId: company._id,
    atsType: company.atsType,
    sourceCompanyKey: company.sourceCompanyKey,
    atsSlug: company.atsSlug ?? null,
    requisitionId: job.requisitionId ?? null,
    title: job.title,
    location: job.location,
    locationsJson: job.locations ? JSON.stringify(job.locations) : null,
    department: job.department ?? null,
    departmentsJson: job.departments ? JSON.stringify(job.departments) : null,
    url: job.url,
    descriptionHash: job.descriptionHash ?? null,
    descriptionSnippet: job.descriptionSnippet ?? null,
    sourceUpdatedAt: job.sourceUpdatedAt ?? null,
    sourcePostedAt: job.sourcePostedAt ?? null,
    lastSeenAt: checkedAt,
    score: job.score,
    scoreReasonsJson: JSON.stringify(job.scoreReasons),
    excludedReason: job.excludedReason ?? null,
  };
}

/**
 * One recommendation per canonical job. Relevance changes (score, role-type
 * targeting, eligibility) move a recommendation to `stale`; only source
 * availability moves it to `closed` (see syncRecommendationAvailability).
 */
function upsertRecommendation(
  database: Database.Database,
  company: MonitoredCompany,
  job: FetchedJob,
  monitoredJobId: number,
  canonicalJobId: number,
  evaluation: { roleType: string },
  profile: CandidateProfile,
  checkedAt: number
) {
  const canonical = database
    .prepare("SELECT user_state, availability, eligibility_status, employer FROM canonical_jobs WHERE id = ?")
    .get(canonicalJobId) as
    | { user_state: string; availability: string; eligibility_status: string; employer: string }
    | undefined;
  const existing = database
    .prepare("SELECT * FROM job_recommendations WHERE canonical_job_id = ? OR monitored_job_id = ? ORDER BY id LIMIT 1")
    .get(canonicalJobId, monitoredJobId) as RecommendationRow | undefined;
  const isRecommended =
    !job.excludedReason &&
    job.score >= RECOMMENDATION_SCORE_THRESHOLD &&
    canonical?.eligibility_status !== "ineligible" &&
    isTargetedRoleType(evaluation.roleType, profile);

  if (isRecommended) {
    const fields = {
      updatedAt: checkedAt,
      monitoredJobId,
      canonicalJobId,
      company: canonical?.employer ?? company.company,
      companyId: company._id,
      atsType: company.atsType,
      sourceCompanyKey: company.sourceCompanyKey,
      externalJobId: job.externalJobId,
      title: job.title,
      location: job.location,
      department: job.department ?? null,
      url: job.url,
      // A role without a description is still worth applying to quickly;
      // enrichment fills the text in later.
      description: job.description ?? "",
      descriptionHash: job.descriptionHash ?? null,
      score: job.score,
      scoreReasonsJson: JSON.stringify(job.scoreReasons),
      lastRecommendedAt: checkedAt,
    };

    if (existing) {
      // Another source already carries this canonical recommendation; only
      // take it over when that one is no longer live.
      const ownedByThisSource = existing.monitored_job_id === monitoredJobId;
      if (!ownedByThisSource && existing.status !== "closed" && existing.status !== "stale") return;
      database
        .prepare(
          `UPDATE job_recommendations
           SET monitored_job_id = @monitoredJobId,
               canonical_job_id = @canonicalJobId,
               company = @company,
               company_id = @companyId,
               ats_type = @atsType,
               source_company_key = @sourceCompanyKey,
               external_job_id = @externalJobId,
               title = @title,
               location = @location,
               department = @department,
               url = @url,
               description = CASE WHEN @description <> '' THEN @description ELSE description END,
               description_hash = CASE WHEN @description <> '' THEN @descriptionHash ELSE description_hash END,
               score = @score,
               score_reasons_json = @scoreReasonsJson,
               last_recommended_at = @lastRecommendedAt,
               status = CASE
                 WHEN status IN ('closed', 'stale') THEN 'active'
                 ELSE status
               END,
               updated_at = @updatedAt
           WHERE id = @id`
        )
        .run({ ...fields, id: existing.id });
    } else {
      const status =
        canonical?.user_state === "applied" || canonical?.user_state === "dismissed"
          ? canonical.user_state
          : "active";
      database
        .prepare(
          `INSERT INTO job_recommendations (
            created_at, updated_at, monitored_job_id, canonical_job_id, company, company_id,
            ats_type, source_company_key, external_job_id, title, location,
            department, url, description, description_hash, score,
            score_reasons_json, first_recommended_at, last_recommended_at,
            notified_at, status
          ) VALUES (
            @createdAt, @updatedAt, @monitoredJobId, @canonicalJobId, @company, @companyId,
            @atsType, @sourceCompanyKey, @externalJobId, @title, @location,
            @department, @url, @description, @descriptionHash, @score,
            @scoreReasonsJson, @firstRecommendedAt, @lastRecommendedAt,
            NULL, @status
          )`
        )
        .run({
          ...fields,
          description: fields.description || job.descriptionSnippet || "",
          createdAt: checkedAt,
          firstRecommendedAt: checkedAt,
          status,
        });
    }
  } else if (
    existing &&
    existing.monitored_job_id === monitoredJobId &&
    existing.status === "active" &&
    !job.preserveRecommendation
  ) {
    database
      .prepare(
        `UPDATE job_recommendations
         SET status = 'stale', last_recommended_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(checkedAt, checkedAt, existing.id);
  }
}

/** Closes or reopens the canonical recommendation to match availability. */
function syncRecommendationAvailability(
  database: Database.Database,
  canonicalJobId: number,
  now: number
) {
  const canonical = database
    .prepare("SELECT availability FROM canonical_jobs WHERE id = ?")
    .get(canonicalJobId) as { availability: string } | undefined;
  if (canonical?.availability === "closed") {
    database
      .prepare(
        `UPDATE job_recommendations SET status = 'closed', updated_at = ?
         WHERE canonical_job_id = ? AND status = 'active'`
      )
      .run(now, canonicalJobId);
  }
}

function closeStaleJobs(
  database: Database.Database,
  companyId: number,
  checkedAt: number,
  discoverySource: string,
  touchedCanonical: Set<number>
) {
  // Availability is tracked for every source row, including applied and
  // dismissed ones; human state lives on the canonical job.
  const staleRows = database
    .prepare(
      `SELECT id, missing_count, canonical_job_id FROM monitored_jobs
       WHERE company_id = ?
         AND closed_at IS NULL
         AND last_seen_at < ?`
    )
    .all(companyId, checkedAt) as { id: number; missing_count: number; canonical_job_id: number | null }[];

  if (staleRows.length === 0) return 0;

  const incrementMissing = database.prepare(
    `UPDATE monitored_jobs SET missing_count = missing_count + 1, updated_at = ? WHERE id = ?`
  );
  let closed = 0;

  for (const row of staleRows) {
    incrementMissing.run(checkedAt, row.id);
    if (row.missing_count + 1 >= 2) {
      closeSourceJob(database, row.id, checkedAt, {
        method: "complete_feed",
        evidence: `Missing from ${row.missing_count + 1} consecutive complete ${discoverySource} feeds`,
      });
      closed += 1;
      if (row.canonical_job_id) touchedCanonical.add(row.canonical_job_id);
    }
  }

  return closed;
}

function closeSourceJob(
  database: Database.Database,
  monitoredJobId: number,
  now: number,
  detail: { method: "complete_feed" | "source_flag" | "http" | "manual"; evidence: string; httpStatus?: number }
) {
  database
    .prepare(
      `UPDATE monitored_jobs
       SET closed_at = ?,
           status = CASE WHEN status IN ('new', 'seen') THEN 'closed' ELSE status END,
           verification_state = 'closed', verified_at = ?, verification_evidence = ?,
           updated_at = ?
       WHERE id = ?`
    )
    .run(now, now, detail.evidence, now, monitoredJobId);
  recordVerification(database, monitoredJobId, now, { ...detail, result: "closed" });
}

export function recordVerification(
  database: Database.Database,
  monitoredJobId: number,
  now: number,
  detail: {
    method: "complete_feed" | "source_flag" | "http" | "manual";
    result: "open" | "closed" | "blocked" | "inconclusive";
    evidence: string;
    httpStatus?: number;
  }
) {
  database
    .prepare(
      `INSERT INTO job_verifications (
         checked_at, monitored_job_id, canonical_job_id, method, result, http_status, evidence
       ) VALUES (?, ?, (SELECT canonical_job_id FROM monitored_jobs WHERE id = ?), ?, ?, ?, ?)`
    )
    .run(now, monitoredJobId, monitoredJobId, detail.method, detail.result, detail.httpStatus ?? null, detail.evidence.slice(0, 2000));
}

function queueDescriptionEnrichment(
  database: Database.Database,
  monitoredJobId: number,
  url: string,
  now: number
) {
  database
    .prepare(
      `INSERT INTO description_enrichment_queue (
         created_at, updated_at, monitored_job_id, url, status, attempts, next_attempt_at
       ) VALUES (?, ?, ?, ?, 'pending', 0, 0)
       ON CONFLICT(monitored_job_id) DO UPDATE SET
         url = excluded.url, updated_at = excluded.updated_at
       WHERE description_enrichment_queue.status = 'pending'`
    )
    .run(now, now, monitoredJobId, url);
}

function sourceHintsFrom(metadata: Record<string, unknown> | undefined) {
  if (!metadata) return undefined;
  return {
    sponsorship: typeof metadata.sponsorship === "string" ? metadata.sponsorship : undefined,
    degrees: Array.isArray(metadata.degrees) ? metadata.degrees.map(String) : undefined,
  };
}

function mapCompanyRow(row: CompanyRow): MonitoredCompany {
  return {
    _id: row.id,
    _creationTime: row.created_at,
    company: row.company,
    careersUrl: row.careers_url,
    atsType: row.ats_type,
    sourceCompanyKey: row.source_company_key,
    atsSlug: row.ats_slug ?? undefined,
    priority: row.priority,
    active: row.active === 1,
    lastCheckedAt: row.last_checked_at ?? undefined,
    notes: row.notes ?? undefined,
  };
}

function mapJobRow(row: JobRow): StoredJob {
  return {
    _id: row.id,
    _creationTime: row.created_at,
    company: row.company,
    companyId: row.company_id ?? undefined,
    atsType: row.ats_type,
    sourceCompanyKey: row.source_company_key,
    atsSlug: row.ats_slug ?? undefined,
    externalJobId: row.external_job_id,
    requisitionId: row.requisition_id ?? undefined,
    title: row.title,
    location: row.location,
    locations: parseOptionalStringArray(row.locations_json),
    department: row.department ?? undefined,
    departments: parseOptionalStringArray(row.departments_json),
    url: row.url,
    descriptionHash: row.description_hash ?? undefined,
    descriptionSnippet: row.description_snippet ?? undefined,
    sourceUpdatedAt: row.source_updated_at ?? undefined,
    sourcePostedAt: row.source_posted_at ?? undefined,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    closedAt: row.closed_at ?? undefined,
    score: row.score,
    scoreReasons: parseStringArray(row.score_reasons_json),
    excludedReason: row.excluded_reason ?? undefined,
    missingCount: row.missing_count,
    status: row.status,
  };
}

function toJobSummary(job: StoredJob): MonitoredJobSummary {
  return {
    _id: job._id,
    _creationTime: job._creationTime,
    company: job.company,
    companyId: job.companyId,
    atsType: job.atsType,
    sourceCompanyKey: job.sourceCompanyKey,
    atsSlug: job.atsSlug,
    externalJobId: job.externalJobId,
    requisitionId: job.requisitionId,
    title: job.title,
    location: job.location,
    department: job.department,
    url: job.url,
    descriptionHash: job.descriptionHash,
    descriptionSnippet: job.descriptionSnippet,
    sourceUpdatedAt: job.sourceUpdatedAt,
    sourcePostedAt: job.sourcePostedAt,
    firstSeenAt: job.firstSeenAt,
    lastSeenAt: job.lastSeenAt,
    closedAt: job.closedAt,
    score: job.score,
    scoreReasons: job.scoreReasons,
    excludedReason: job.excludedReason,
    missingCount: job.missingCount,
    status: job.status,
  };
}

function mapRecommendationRow(row: RecommendationRow): RecommendationSummary {
  return {
    _id: row.id,
    _creationTime: row.created_at,
    monitoredJobId: row.monitored_job_id,
    company: row.company,
    companyId: row.company_id ?? undefined,
    atsType: row.ats_type,
    sourceCompanyKey: row.source_company_key,
    externalJobId: row.external_job_id,
    title: row.title,
    location: row.location,
    department: row.department ?? undefined,
    url: row.url,
    description: row.description,
    descriptionHash: row.description_hash ?? undefined,
    score: row.score,
    scoreReasons: parseStringArray(row.score_reasons_json),
    firstRecommendedAt: row.first_recommended_at,
    lastRecommendedAt: row.last_recommended_at,
    notifiedAt: row.notified_at ?? undefined,
    status: row.status,
    canonicalJobId: row.canonical_job_id ?? undefined,
    employer: row.canonical_employer ?? undefined,
    sourceCount: row.canonical_source_count ?? undefined,
    eligibilityStatus: row.canonical_eligibility_status ?? undefined,
    eligibilityFindings: parseFindings(row.canonical_eligibility_json ?? null),
    verificationState: row.canonical_verification_state ?? undefined,
    postedAt: row.posted_at ?? undefined,
    updatedAt: row.source_updated_at ?? undefined,
    firstSeenAt: row.first_seen_at ?? undefined,
  };
}

function parseFindings(value: string | null): EligibilityFindingSummary[] | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? (parsed as EligibilityFindingSummary[]) : undefined;
  } catch {
    return undefined;
  }
}

function buildMorningReportReason(scoreReasons: string[], eligibility?: string) {
  const suffix =
    eligibility === "unknown" ? " Eligibility is unconfirmed; review the requirements." : "";
  return buildFitReason(scoreReasons) + suffix;
}

function buildFitReason(scoreReasons: string[]) {
  const reasons = scoreReasons
    .filter(
      (reason) =>
        reason !== "Below recommendation threshold" &&
        !reason.startsWith("Skipped scoring")
    )
    .slice(0, 3)
    .map((reason) => reason.charAt(0).toLowerCase() + reason.slice(1));

  if (reasons.length === 0) {
    return "Matches your target role filters and passed the recommendation threshold.";
  }

  return `Matches your target search because it signals ${formatReasonList(
    reasons
  )}.`;
}

function formatReasonList(reasons: string[]) {
  if (reasons.length === 1) return reasons[0];
  if (reasons.length === 2) return `${reasons[0]} and ${reasons[1]}`;

  return `${reasons.slice(0, -1).join(", ")}, and ${reasons.at(-1)}`;
}

function uniquePositiveIds(values: number[]) {
  return Array.from(
    new Set(
      values.filter((value) => Number.isInteger(value) && value > 0)
    )
  );
}

function parseOptionalStringArray(value: string | null) {
  if (!value) return undefined;
  const parsed = parseStringArray(value);
  return parsed.length > 0 ? parsed : undefined;
}

function parseStringArray(value: string) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function optionalString(value: string | undefined) {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function boundedLimit(limit: number | undefined, max = 100) {
  if (limit === undefined || !Number.isFinite(limit)) return 50;
  return Math.max(1, Math.min(max, Math.floor(limit)));
}

function mapSyncRunRow(row: SyncRunRow) {
  return {
    id: row.id,
    startedAt: row.started_at,
    finishedAt: row.finished_at ?? undefined,
    companyId: row.company_id ?? undefined,
    company: row.company,
    sourceType: row.source_type,
    status: row.status,
    totalFetched: row.total_fetched ?? undefined,
    inserted: row.inserted ?? undefined,
    updated: row.updated ?? undefined,
    closed: row.closed ?? undefined,
    durationMs: row.duration_ms ?? undefined,
    error: row.error ?? undefined,
  };
}

function mapSearchProfileRow(row: SearchProfileRow): SearchProfile {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled === 1,
    priority: row.priority,
    queries: parseStringArray(row.queries_json),
    locations: parseStringArray(row.locations_json),
    negativeKeywords: parseStringArray(row.negative_keywords_json),
    sourceTypes: parseStringArray(row.source_types_json).filter(
      (value): value is "adzuna" | "usajobs" => value === "adzuna" || value === "usajobs"
    ),
    maximumAgeHours: row.maximum_age_hours,
    minimumScore: row.minimum_score,
    remoteOnly: row.remote_only === 1,
  };
}

function normalizeSearchProfile(input: SearchProfileInput) {
  const name = input.name.trim();
  const queries = uniqueTrimmedStrings(input.queries);
  if (!name) throw new Error("Profile name is required");
  if (!queries.length) throw new Error("At least one search query is required");
  return {
    name,
    enabled: input.enabled ? 1 : 0,
    priority: Math.max(1, Math.min(5, Math.floor(input.priority))),
    queriesJson: JSON.stringify(queries),
    locationsJson: JSON.stringify(uniqueTrimmedStrings(input.locations)),
    negativeKeywordsJson: JSON.stringify(uniqueTrimmedStrings(input.negativeKeywords)),
    sourceTypesJson: JSON.stringify(
      Array.from(new Set(input.sourceTypes.filter((source) => source === "adzuna" || source === "usajobs")))
    ),
    maximumAgeHours: Math.max(1, Math.min(24 * 30, Math.floor(input.maximumAgeHours))),
    minimumScore: Math.max(-20, Math.min(100, Math.floor(input.minimumScore))),
    remoteOnly: input.remoteOnly ? 1 : 0,
  };
}

function uniqueTrimmedStrings(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
}

export type DuplicateCandidateSummary = {
  id: number;
  similarity: number;
  reasons: string[];
  jobs: Array<{ canonicalJobId: number; employer: string; title: string; location: string; sourceCount: number; url?: string }>;
};

export function listDuplicateCandidates(limit = 50): DuplicateCandidateSummary[] {
  const database = getDb();
  const rows = database
    .prepare(
      `SELECT * FROM job_duplicate_candidates WHERE status = 'pending'
       ORDER BY similarity DESC, id DESC LIMIT ?`
    )
    .all(boundedLimit(limit, 200)) as Array<{
      id: number;
      left_canonical_job_id: number;
      right_canonical_job_id: number;
      similarity: number;
      reasons_json: string;
    }>;
  const canonical = database.prepare(
    `SELECT c.id, c.employer, c.title, c.location, c.source_count, j.url
     FROM canonical_jobs c LEFT JOIN monitored_jobs j ON j.id = c.primary_source_job_id
     WHERE c.id = ?`
  );
  return rows.map((row) => ({
    id: row.id,
    similarity: row.similarity,
    reasons: parseStringArray(row.reasons_json),
    jobs: [row.left_canonical_job_id, row.right_canonical_job_id].map((id) => {
      const job = canonical.get(id) as
        | { id: number; employer: string; title: string; location: string; source_count: number; url: string | null }
        | undefined;
      return {
        canonicalJobId: id,
        employer: job?.employer ?? "",
        title: job?.title ?? "",
        location: job?.location ?? "",
        sourceCount: job?.source_count ?? 0,
        url: job?.url ?? undefined,
      };
    }),
  }));
}

export function resolveDuplicate(id: number, decision: "merged" | "distinct") {
  resolveDuplicateCandidate(getDb(), id, decision);
}
