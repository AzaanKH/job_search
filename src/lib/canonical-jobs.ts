// Canonical job identity. Every source record (`monitored_jobs`) attaches to
// one canonical job; recommendations, queue items, and application state hang
// off the canonical job so a role found by three sources is recommended once.
//
// Matching order:
//   1. ATS posting id / employer requisition (strong; auto-merge)
//   2. normalized application URL (strong; auto-merge when the URL is specific)
//   3. employer + title + location similarity (weak; flagged for review only)
//
// This module receives the database handle explicitly so db.ts can run the
// backfill without a circular import.

import type Database from "better-sqlite3";
import { getCandidateProfile } from "@/lib/candidate-profile";
import { evaluateEligibility, type EligibilityFinding, type EligibilityStatus } from "@/lib/eligibility";
import { postingFromRow } from "@/lib/job-evaluation";
import {
  normalizeEmployerKey,
  normalizeTitleKey,
  sameRoleTitle,
  strongIdentityKeys,
  titleSimilarity,
} from "@/lib/job-identity";
import { normalizeLocations } from "@/lib/locations";

export const AGGREGATOR_SOURCES = new Set(["simplify", "jobbie", "adzuna", "usajobs", "getro"]);

const USER_STATE_RANK: Record<string, number> = { new: 0, seen: 1, dismissed: 2, applied: 3 };
const RECOMMENDATION_RANK: Record<string, number> = {
  applied: 5,
  dismissed: 4,
  active: 3,
  stale: 2,
  closed: 1,
};
const DUPLICATE_TITLE_THRESHOLD = 0.8;

type SourceRow = {
  id: number;
  company_id: number | null;
  company: string;
  ats_type: string;
  source_company_key: string;
  external_job_id: string;
  requisition_id: string | null;
  title: string;
  location: string;
  locations_json: string | null;
  url: string;
  source_posted_at: string | null;
  first_seen_at: number;
  last_seen_at: number;
  closed_at: number | null;
  score: number;
  score_reasons_json: string;
  excluded_reason: string | null;
  status: string;
  employer: string | null;
  employer_key: string | null;
  discovery_source: string | null;
  seasons_json: string | null;
  source_metadata_json: string | null;
  description_snippet: string | null;
  role_type: string | null;
  canonical_job_id: number | null;
  eligibility_status: EligibilityStatus | null;
  eligibility_json: string | null;
  eligibility_profile_version: string | null;
  verification_state: string;
  verified_at: number | null;
  verification_evidence: string | null;
};

type CanonicalRow = {
  id: number;
  employer_key: string;
  title: string;
  title_key: string;
  locations_json: string | null;
  user_state: string;
  user_state_updated_at: number | null;
  merged_into_id: number | null;
};

export type AttachResult = { canonicalJobId: number; created: boolean; merged: number; flagged: number };

export function sourceKeysFor(row: Pick<SourceRow,
  "ats_type" | "external_job_id" | "requisition_id" | "url" | "employer" | "employer_key" | "company" | "discovery_source"
>) {
  const employerKey = row.employer_key ?? normalizeEmployerKey(row.employer ?? row.company);
  const isAggregator = AGGREGATOR_SOURCES.has(row.discovery_source ?? "");
  const keys = strongIdentityKeys({
    employerKey,
    // Aggregator external ids are the aggregator's own, not the employer's ATS.
    atsType: isAggregator ? undefined : row.ats_type,
    externalJobId: isAggregator ? undefined : row.external_job_id,
    requisitionId: row.requisition_id,
    url: row.url,
  });
  return keys.filter((key) => !key.startsWith("url:") || isSpecificJobUrl(key.slice(4)));
}

/** Generic careers pages are shared by many postings and must not merge them. */
export function isSpecificJobUrl(normalizedUrl: string) {
  const [pathPart, query] = normalizedUrl.split("?");
  const segments = pathPart.split("/").slice(1).filter(Boolean);
  if (query) return true;
  if (segments.length === 0) return false;
  const last = segments.at(-1)!.toLowerCase();
  if (/^(careers?|jobs?|openings|positions|join-us|work-with-us|apply|search|opportunities|en|en-us)$/.test(last)) {
    return false;
  }
  return segments.length >= 2 || /\d/.test(last);
}

export function attachSourceJob(
  database: Database.Database,
  monitoredJobId: number,
  now: number,
  options: { flagDuplicates?: boolean } = {}
): AttachResult {
  const row = getSourceRow(database, monitoredJobId);
  if (!row) throw new Error(`Source job ${monitoredJobId} not found`);

  const keys = sourceKeysFor(row);
  // canonical id → identity kinds that matched it ("existing" = prior link).
  const matched = new Map<number, Set<string>>();
  const addMatch = (id: number, kind: string) => {
    const resolved = resolveCanonicalId(database, id);
    matched.set(resolved, (matched.get(resolved) ?? new Set()).add(kind));
  };
  const lookup = database.prepare("SELECT canonical_job_id FROM canonical_job_keys WHERE key = ?");
  for (const key of keys) {
    const hit = lookup.get(key) as { canonical_job_id: number } | undefined;
    if (!hit) continue;
    const kind = keyKind(key);
    // Some employers file distinct postings under one requisition id, so a
    // requisition match alone joins only when the titles name the same role.
    if (kind === "req" && !requisitionMatchHolds(database, row, hit.canonical_job_id)) {
      // The key points at whichever role claimed the requisition first; a
      // same-role sibling on this board may live on another canonical.
      const sibling = sameRoleRequisitionSibling(database, row);
      if (sibling) addMatch(sibling, kind);
      continue;
    }
    addMatch(hit.canonical_job_id, kind);
  }
  if (row.canonical_job_id) addMatch(row.canonical_job_id, "existing");

  let created = false;
  let merged = 0;
  let canonicalJobId: number;
  // An aggregator re-lists employer postings, so a specific posting URL is
  // the employer's identity there, not a link two requisitions might share.
  const urlIsStrong = AGGREGATOR_SOURCES.has(row.discovery_source ?? "");
  const strongMatch = (id: number) => [...(matched.get(id) ?? [])].some((kind) => kind !== "url" || urlIsStrong);
  // A different posting from the same board may join only through a
  // requisition/ATS key (one requisition posted in several locations). A URL
  // match alone would risk merging distinct requisitions, so such a match is
  // only flagged and never chosen as the target.
  const urlConflicts: number[] = [];
  const ordered = [...matched.keys()]
    .sort((a, b) => a - b)
    .filter((id) => {
      if (strongMatch(id) || sourceCompatibleWithCanonical(database, row, id)) return true;
      urlConflicts.push(id);
      return false;
    });

  if (ordered.length === 0) {
    canonicalJobId = insertCanonical(database, row, now);
    created = true;
  } else {
    canonicalJobId = ordered[0];
    for (const other of ordered.slice(1)) {
      const allowSameBoard = strongMatch(other) && strongMatch(canonicalJobId);
      if (canMergeCanonicals(database, canonicalJobId, other, allowSameBoard)) {
        mergeCanonicalJobs(database, canonicalJobId, other, now);
        merged += 1;
      } else {
        flagDuplicate(database, canonicalJobId, other, 100, ["Shares a strong identity key but has conflicting sources"], now);
      }
    }
  }
  for (const conflicting of urlConflicts) {
    flagDuplicate(database, conflicting, canonicalJobId, 100, ["Same application URL as a different posting on the same board"], now);
  }

  database
    .prepare("UPDATE monitored_jobs SET canonical_job_id = ?, employer_key = COALESCE(employer_key, ?) WHERE id = ?")
    .run(canonicalJobId, normalizeEmployerKey(row.employer ?? row.company), row.id);

  const insertKey = database.prepare(
    `INSERT INTO canonical_job_keys (key, canonical_job_id, kind, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO NOTHING`
  );
  for (const key of keys) insertKey.run(key, canonicalJobId, keyKind(key), now);

  linkRecommendation(database, row.id, canonicalJobId, now);
  refreshCanonicalJob(database, canonicalJobId, now);
  // The source may have left a canonical that now has no sources.
  const previous = row.canonical_job_id ? resolveCanonicalId(database, row.canonical_job_id) : null;
  if (previous && previous !== canonicalJobId) refreshCanonicalJob(database, previous, now);

  let flagged = 0;
  if (options.flagDuplicates) flagged = flagSimilarCanonicals(database, canonicalJobId, now);
  return { canonicalJobId, created, merged, flagged };
}

export function resolveCanonicalId(database: Database.Database, id: number) {
  let current = id;
  const statement = database.prepare("SELECT merged_into_id FROM canonical_jobs WHERE id = ?");
  for (let depth = 0; depth < 20; depth += 1) {
    const row = statement.get(current) as { merged_into_id: number | null } | undefined;
    if (!row?.merged_into_id) return current;
    current = row.merged_into_id;
  }
  return current;
}

/** Recomputes the canonical rollup from its live source records. */
export function refreshCanonicalJob(database: Database.Database, canonicalJobId: number, now: number) {
  const sources = database
    .prepare("SELECT * FROM monitored_jobs WHERE canonical_job_id = ? ORDER BY id")
    .all(canonicalJobId) as SourceRow[];
  if (sources.length === 0) {
    retireEmptyCanonical(database, canonicalJobId, now);
    return;
  }

  const primary = choosePrimarySource(sources);
  // Availability is independent of human state: an applied job can still close.
  const allClosed = sources.every(isSourceClosed);
  const locations = uniqueStrings(sources.flatMap((source) => parseStrings(source.locations_json) ?? [source.location]));
  const seasons = uniqueStrings(sources.flatMap((source) => parseStrings(source.seasons_json) ?? []));
  const postedTimes = sources
    .map((source) => source.source_posted_at)
    .filter((value): value is string => !!value)
    .sort((a, b) => Date.parse(a) - Date.parse(b));

  const eligibility = rollUpEligibility(database, sources, primary);
  const verified = sources
    .filter((source) => source.verified_at)
    .sort((a, b) => (b.verified_at ?? 0) - (a.verified_at ?? 0))[0];

  database
    .prepare(
      `UPDATE canonical_jobs SET
         updated_at = @now,
         employer = @employer,
         employer_key = @employerKey,
         title = @title,
         title_key = @titleKey,
         location = @location,
         locations_json = @locationsJson,
         seasons_json = @seasonsJson,
         role_type = @roleType,
         primary_source_job_id = @primaryId,
         source_count = @sourceCount,
         first_seen_at = @firstSeenAt,
         last_seen_at = @lastSeenAt,
         source_posted_at = @postedAt,
         deadline_at = @deadlineAt,
         score = @score,
         score_reasons_json = @scoreReasonsJson,
         excluded_reason = @excludedReason,
         eligibility_status = @eligibilityStatus,
         eligibility_json = @eligibilityJson,
         eligibility_profile_version = @eligibilityProfileVersion,
         availability = @availability,
         closed_at = @closedAt,
         verification_state = @verificationState,
         verified_at = @verifiedAt,
         verification_evidence = @verificationEvidence
       WHERE id = @id`
    )
    .run({
      id: canonicalJobId,
      now,
      employer: primary.employer ?? primary.company,
      employerKey: primary.employer_key ?? normalizeEmployerKey(primary.employer ?? primary.company),
      title: primary.title,
      titleKey: normalizeTitleKey(primary.title),
      location: primary.location,
      locationsJson: JSON.stringify(locations),
      seasonsJson: seasons.length ? JSON.stringify(seasons) : null,
      roleType: primary.role_type,
      primaryId: primary.id,
      sourceCount: sources.length,
      firstSeenAt: Math.min(...sources.map((source) => source.first_seen_at)),
      lastSeenAt: Math.max(...sources.map((source) => source.last_seen_at)),
      postedAt: postedTimes[0] ?? null,
      deadlineAt: earliestDeadline(sources),
      score: primary.score,
      scoreReasonsJson: primary.score_reasons_json,
      excludedReason: primary.excluded_reason,
      eligibilityStatus: eligibility.status,
      eligibilityJson: JSON.stringify(eligibility.findings),
      eligibilityProfileVersion: eligibility.profileVersion,
      availability: allClosed ? "closed" : "open",
      closedAt: allClosed ? Math.max(...sources.map((source) => source.closed_at ?? 0)) || now : null,
      verificationState: verified?.verification_state ?? (allClosed ? "closed" : "unverified"),
      verifiedAt: verified?.verified_at ?? null,
      verificationEvidence: verified?.verification_evidence ?? null,
    });
}

/**
 * A canonical whose sources all moved elsewhere no longer names a posting.
 * Close it and drop its pending review pairs, which compared nothing real.
 */
export function retireEmptyCanonical(database: Database.Database, canonicalJobId: number, now: number) {
  database
    .prepare(
      `UPDATE canonical_jobs
       SET availability = 'closed', closed_at = COALESCE(closed_at, ?), source_count = 0, updated_at = ?
       WHERE id = ? AND merged_into_id IS NULL AND availability <> 'closed'`
    )
    .run(now, now, canonicalJobId);
  return database
    .prepare(
      `DELETE FROM job_duplicate_candidates
       WHERE status = 'pending' AND (left_canonical_job_id = ? OR right_canonical_job_id = ?)`
    )
    .run(canonicalJobId, canonicalJobId).changes;
}

export function mergeCanonicalJobs(
  database: Database.Database,
  winnerId: number,
  loserId: number,
  now: number
) {
  if (winnerId === loserId) return;
  const winner = getCanonical(database, winnerId);
  const loser = getCanonical(database, loserId);
  if (!winner || !loser) return;

  database.prepare("UPDATE monitored_jobs SET canonical_job_id = ? WHERE canonical_job_id = ?").run(winnerId, loserId);
  database.prepare("UPDATE canonical_job_keys SET canonical_job_id = ? WHERE canonical_job_id = ?").run(winnerId, loserId);
  database.prepare("UPDATE job_verifications SET canonical_job_id = ? WHERE canonical_job_id = ?").run(winnerId, loserId);
  database.prepare("UPDATE contacts SET canonical_job_id = ? WHERE canonical_job_id = ?").run(winnerId, loserId);
  database.prepare("UPDATE contact_sources SET canonical_job_id = ? WHERE canonical_job_id = ?").run(winnerId, loserId);
  // A contact with threads on both jobs keeps both; the loser's thread is
  // still found through the merged job.
  database.prepare("UPDATE OR IGNORE outreach_threads SET canonical_job_id = ? WHERE canonical_job_id = ?").run(winnerId, loserId);

  // Human state is monotonic across a merge: applied > dismissed > seen > new.
  const keepLoserState = USER_STATE_RANK[loser.user_state] > USER_STATE_RANK[winner.user_state];
  if (keepLoserState) {
    database
      .prepare("UPDATE canonical_jobs SET user_state = ?, user_state_updated_at = ? WHERE id = ?")
      .run(loser.user_state, loser.user_state_updated_at ?? now, winnerId);
  }

  mergeRecommendations(database, winnerId, loserId, now);
  mergeApplications(database, winnerId, loserId, now);

  database
    .prepare("UPDATE OR IGNORE daily_queue_items SET canonical_job_id = ? WHERE canonical_job_id = ?")
    .run(winnerId, loserId);
  database.prepare("DELETE FROM daily_queue_items WHERE canonical_job_id = ?").run(loserId);

  const deferrals = database
    .prepare("SELECT canonical_job_id, until_date FROM job_deferrals WHERE canonical_job_id IN (?, ?)")
    .all(winnerId, loserId) as Array<{ canonical_job_id: number; until_date: string }>;
  if (deferrals.length) {
    const latest = deferrals.map((row) => row.until_date).sort().at(-1)!;
    database.prepare("DELETE FROM job_deferrals WHERE canonical_job_id IN (?, ?)").run(winnerId, loserId);
    database
      .prepare("INSERT INTO job_deferrals (canonical_job_id, until_date, created_at) VALUES (?, ?, ?)")
      .run(winnerId, latest, now);
  }

  database
    .prepare(
      `UPDATE job_duplicate_candidates SET status = 'merged', updated_at = ?
       WHERE (left_canonical_job_id = ? AND right_canonical_job_id = ?)
          OR (left_canonical_job_id = ? AND right_canonical_job_id = ?)`
    )
    .run(now, Math.min(winnerId, loserId), Math.max(winnerId, loserId), Math.min(winnerId, loserId), Math.max(winnerId, loserId));
  database
    .prepare("UPDATE canonical_jobs SET merged_into_id = ?, source_count = 0, updated_at = ? WHERE id = ?")
    .run(winnerId, now, loserId);

  syncUserStateToSources(database, winnerId, now);
  refreshCanonicalJob(database, winnerId, now);
}

/**
 * Splits canonical jobs that grouped distinct postings only because the
 * employer reused a requisition id. The posting the user acted on stays (the
 * one an application is attributed to, else the primary), together with every
 * source naming the same role or sharing a posting identity with a kept one.
 * The rest are detached, start as new (the human state belonged to the role
 * the user saw), and re-attach under the current matching rules. Cached
 * descriptions are cleared so the next sync rebuilds their recommendations.
 */
export function splitMisgroupedCanonicals(database: Database.Database, now = Date.now()) {
  const groups = database
    .prepare(
      `SELECT c.id, c.primary_source_job_id FROM canonical_jobs c
       WHERE c.merged_into_id IS NULL
         AND (SELECT COUNT(DISTINCT j.title) FROM monitored_jobs j WHERE j.canonical_job_id = c.id) > 1`
    )
    .all() as Array<{ id: number; primary_source_job_id: number | null }>;
  const sourcesOf = database.prepare("SELECT * FROM monitored_jobs WHERE canonical_job_id = ? ORDER BY id");
  const attributedSource = database.prepare(
    "SELECT attributed_source_job_id AS id FROM applications WHERE canonical_job_id = ? AND attributed_source_job_id IS NOT NULL"
  );
  const deleteKey = database.prepare("DELETE FROM canonical_job_keys WHERE key = ? AND canonical_job_id = ?");
  const resetRecommendation = database.prepare(
    `UPDATE job_recommendations SET status = 'active', updated_at = ?
     WHERE monitored_job_id = ? AND status IN ('applied', 'dismissed')`
  );
  const detach = database.prepare(
    `UPDATE monitored_jobs
     SET canonical_job_id = NULL,
         status = CASE WHEN status IN ('applied', 'dismissed') THEN 'new' ELSE status END,
         updated_at = ?
     WHERE id = ?`
  );
  const clearCachedDetail = database.prepare("UPDATE monitored_jobs SET description_hash = NULL WHERE canonical_job_id = ?");
  const postingKeys = (source: SourceRow) => sourceKeysFor(source).filter((key) => !key.startsWith("req:"));

  const detachedIds: number[] = [];
  const touched = new Set<number>();
  for (const group of groups) {
    const sources = sourcesOf.all(group.id) as SourceRow[];
    const attributed = attributedSource.get(group.id) as { id: number } | undefined;
    const anchor =
      sources.find((source) => source.id === attributed?.id) ??
      sources.find((source) => source.id === group.primary_source_job_id) ??
      choosePrimarySource(sources);
    const kept = new Set([anchor.id]);
    const keptKeys = new Set(postingKeys(anchor));
    let pending = sources.filter((source) => source.id !== anchor.id);
    for (let changed = true; changed; ) {
      changed = false;
      for (const source of pending) {
        const keys = postingKeys(source);
        if (sameRoleTitle(source.title, anchor.title) || keys.some((key) => keptKeys.has(key))) {
          kept.add(source.id);
          keys.forEach((key) => keptKeys.add(key));
          changed = true;
        }
      }
      pending = pending.filter((source) => !kept.has(source.id));
    }
    if (pending.length === 0) continue;

    clearCachedDetail.run(group.id);
    for (const source of pending) {
      for (const key of postingKeys(source)) if (!keptKeys.has(key)) deleteKey.run(key, group.id);
      resetRecommendation.run(now, source.id);
      detach.run(now, source.id);
      detachedIds.push(source.id);
    }
    touched.add(group.id);
  }

  const created = new Set<number>();
  for (const id of detachedIds) {
    const result = attachSourceJob(database, id, now);
    touched.add(result.canonicalJobId);
    if (result.created) created.add(result.canonicalJobId);
  }
  for (const id of touched) refreshCanonicalJob(database, resolveCanonicalId(database, id), now);
  return { examined: groups.length, split: touched.size - created.size, detached: detachedIds.length, created: created.size };
}

/** Reviewer decision on a flagged pair. */
export function resolveDuplicateCandidate(
  database: Database.Database,
  candidateId: number,
  decision: "merged" | "distinct",
  now = Date.now()
) {
  const candidate = database
    .prepare("SELECT * FROM job_duplicate_candidates WHERE id = ?")
    .get(candidateId) as { left_canonical_job_id: number; right_canonical_job_id: number } | undefined;
  if (!candidate) throw new Error("Duplicate candidate not found");
  const run = database.transaction(() => {
    if (decision === "merged") {
      const left = resolveCanonicalId(database, candidate.left_canonical_job_id);
      const right = resolveCanonicalId(database, candidate.right_canonical_job_id);
      mergeCanonicalJobs(database, Math.min(left, right), Math.max(left, right), now);
    }
    database
      .prepare("UPDATE job_duplicate_candidates SET status = ?, updated_at = ? WHERE id = ?")
      .run(decision, now, candidateId);
  });
  run();
}

/** Applies a human state to the canonical job and mirrors it to sources. */
export function setCanonicalUserState(
  database: Database.Database,
  canonicalJobId: number,
  state: "new" | "seen" | "dismissed" | "applied",
  now: number
) {
  database
    .prepare("UPDATE canonical_jobs SET user_state = ?, user_state_updated_at = ?, updated_at = ? WHERE id = ?")
    .run(state, now, now, canonicalJobId);
  syncUserStateToSources(database, canonicalJobId, now);
}

function syncUserStateToSources(database: Database.Database, canonicalJobId: number, now: number) {
  const canonical = getCanonical(database, canonicalJobId);
  if (!canonical) return;
  const state = canonical.user_state;
  if (state === "applied" || state === "dismissed") {
    database
      .prepare(
        `UPDATE monitored_jobs SET status = ?, updated_at = ?
         WHERE canonical_job_id = ? AND status <> 'closed' AND status <> ?`
      )
      .run(state, now, canonicalJobId, state);
    database
      .prepare(
        `UPDATE job_recommendations SET status = ?, updated_at = ?
         WHERE canonical_job_id = ? AND status NOT IN ('applied', ?)`
      )
      .run(state, now, canonicalJobId, state);
  }
}

function linkRecommendation(database: Database.Database, monitoredJobId: number, canonicalJobId: number, now: number) {
  const recommendation = database
    .prepare("SELECT id, canonical_job_id FROM job_recommendations WHERE monitored_job_id = ?")
    .get(monitoredJobId) as { id: number; canonical_job_id: number | null } | undefined;
  if (!recommendation || recommendation.canonical_job_id === canonicalJobId) return;

  const existing = database
    .prepare("SELECT id FROM job_recommendations WHERE canonical_job_id = ? AND id <> ?")
    .get(canonicalJobId, recommendation.id) as { id: number } | undefined;
  if (existing) {
    database.prepare("UPDATE job_recommendations SET canonical_job_id = NULL WHERE id = ?").run(recommendation.id);
    keepStrongerRecommendation(database, existing.id, recommendation.id, canonicalJobId, now);
  } else {
    database
      .prepare("UPDATE job_recommendations SET canonical_job_id = ?, updated_at = ? WHERE id = ?")
      .run(canonicalJobId, now, recommendation.id);
  }
}

function mergeRecommendations(database: Database.Database, winnerId: number, loserId: number, now: number) {
  const winnerRec = database
    .prepare("SELECT id FROM job_recommendations WHERE canonical_job_id = ?")
    .get(winnerId) as { id: number } | undefined;
  const loserRec = database
    .prepare("SELECT id FROM job_recommendations WHERE canonical_job_id = ?")
    .get(loserId) as { id: number } | undefined;
  if (!loserRec) return;
  database.prepare("UPDATE job_recommendations SET canonical_job_id = NULL WHERE id = ?").run(loserRec.id);
  if (!winnerRec) {
    database
      .prepare("UPDATE job_recommendations SET canonical_job_id = ?, updated_at = ? WHERE id = ?")
      .run(winnerId, now, loserRec.id);
    return;
  }
  keepStrongerRecommendation(database, winnerRec.id, loserRec.id, winnerId, now);
}

/**
 * Keeps one recommendation per canonical job. The kept row inherits the
 * stronger human state and the earliest first-recommended/notified times so
 * a duplicate never resurfaces as "new" in a morning report.
 */
function keepStrongerRecommendation(
  database: Database.Database,
  leftId: number,
  rightId: number,
  canonicalJobId: number,
  now: number
) {
  type Rec = { id: number; status: string; first_recommended_at: number; notified_at: number | null };
  const rows = database
    .prepare("SELECT id, status, first_recommended_at, notified_at FROM job_recommendations WHERE id IN (?, ?)")
    .all(leftId, rightId) as Rec[];
  if (rows.length < 2) return;
  rows.sort(
    (a, b) =>
      RECOMMENDATION_RANK[b.status] - RECOMMENDATION_RANK[a.status] ||
      a.first_recommended_at - b.first_recommended_at ||
      a.id - b.id
  );
  const [keep, drop] = rows;
  const notifiedAt = [keep.notified_at, drop.notified_at].filter((value): value is number => value !== null);
  database.prepare("DELETE FROM job_recommendations WHERE id = ?").run(drop.id);
  database
    .prepare(
      `UPDATE job_recommendations SET canonical_job_id = ?, first_recommended_at = ?,
         notified_at = ?, updated_at = ? WHERE id = ?`
    )
    .run(
      canonicalJobId,
      Math.min(keep.first_recommended_at, drop.first_recommended_at),
      notifiedAt.length ? Math.min(...notifiedAt) : null,
      now,
      keep.id
    );
}

function mergeApplications(database: Database.Database, winnerId: number, loserId: number, now: number) {
  const winnerApp = database
    .prepare("SELECT id FROM applications WHERE canonical_job_id = ?")
    .get(winnerId) as { id: number } | undefined;
  const loserApp = database
    .prepare("SELECT id FROM applications WHERE canonical_job_id = ?")
    .get(loserId) as { id: number } | undefined;
  if (!loserApp) return;
  if (!winnerApp) {
    database.prepare("UPDATE applications SET canonical_job_id = ?, updated_at = ? WHERE id = ?").run(winnerId, now, loserApp.id);
    return;
  }
  database.prepare("UPDATE application_events SET application_id = ? WHERE application_id = ?").run(winnerApp.id, loserApp.id);
  database.prepare("UPDATE outreach_threads SET application_id = ? WHERE application_id = ?").run(winnerApp.id, loserApp.id);
  database.prepare("DELETE FROM applications WHERE id = ?").run(loserApp.id);
}

function canMergeCanonicals(
  database: Database.Database,
  leftId: number,
  rightId: number,
  allowSameBoard = false
) {
  if (!allowSameBoard) {
    const sourceBoards = database
      .prepare(
        `SELECT canonical_job_id, ats_type || char(0) || source_company_key AS board
         FROM monitored_jobs WHERE canonical_job_id IN (?, ?)`
      )
      .all(leftId, rightId) as Array<{ canonical_job_id: number; board: string }>;
    const leftBoards = new Set(sourceBoards.filter((row) => row.canonical_job_id === leftId).map((row) => row.board));
    if (sourceBoards.some((row) => row.canonical_job_id === rightId && leftBoards.has(row.board))) return false;
  }

  const keys = database
    .prepare("SELECT key, canonical_job_id FROM canonical_job_keys WHERE canonical_job_id IN (?, ?) AND kind <> 'url'")
    .all(leftId, rightId) as Array<{ key: string; canonical_job_id: number }>;
  const left = keys.filter((entry) => entry.canonical_job_id === leftId).map((entry) => entry.key);
  const right = keys.filter((entry) => entry.canonical_job_id === rightId).map((entry) => entry.key);

  // Different requisitions at the same employer are distinct jobs.
  const leftReq = left.filter((key) => key.startsWith("req:"));
  const rightReq = right.filter((key) => key.startsWith("req:"));
  if (leftReq.length && rightReq.length) {
    return sameNamespaceConflict(leftReq, rightReq) === false;
  }
  // When one incoming record strongly matches both sides it bridges them
  // (e.g. its requisition hits one and its posting id the other).
  if (allowSameBoard) return true;
  // Otherwise different posting ids on the same board stay distinct.
  return sameNamespaceConflict(left, right) === false;
}

/** True when both sides hold ids in one namespace and none of them overlap. */
function sameNamespaceConflict(left: string[], right: string[]) {
  const namespace = (key: string) =>
    key.split(":").slice(0, key.startsWith("req:") || key.startsWith("workday:") ? 2 : 1).join(":");
  const leftByNamespace = new Map<string, Set<string>>();
  for (const key of left) {
    const ns = namespace(key);
    leftByNamespace.set(ns, (leftByNamespace.get(ns) ?? new Set()).add(key));
  }
  const rightByNamespace = new Map<string, Set<string>>();
  for (const key of right) {
    const ns = namespace(key);
    rightByNamespace.set(ns, (rightByNamespace.get(ns) ?? new Set()).add(key));
  }
  for (const [ns, rightKeys] of rightByNamespace) {
    const leftKeys = leftByNamespace.get(ns);
    if (leftKeys && ![...rightKeys].some((key) => leftKeys.has(key))) return true;
  }
  return false;
}

function requisitionMatchHolds(database: Database.Database, row: SourceRow, canonicalJobId: number) {
  const canonical = getCanonical(database, resolveCanonicalId(database, canonicalJobId));
  return !!canonical && sameRoleTitle(row.title, canonical.title);
}

function sameRoleRequisitionSibling(database: Database.Database, row: SourceRow) {
  const requisition = row.requisition_id?.trim().toLowerCase();
  if (!requisition || row.company_id === null) return undefined;
  const siblings = database
    .prepare(
      `SELECT DISTINCT canonical_job_id AS id FROM monitored_jobs
       WHERE company_id = ? AND id <> ? AND canonical_job_id IS NOT NULL
         AND LOWER(TRIM(requisition_id)) = ?`
    )
    .all(row.company_id, row.id, requisition) as Array<{ id: number }>;
  for (const sibling of siblings) {
    const id = resolveCanonicalId(database, sibling.id);
    const canonical = getCanonical(database, id);
    if (canonical && sameRoleTitle(row.title, canonical.title)) return id;
  }
  return undefined;
}

function keyKind(key: string) {
  const prefix = key.split(":")[0];
  return prefix === "url" || prefix === "req" ? prefix : "ats";
}

function sourceCompatibleWithCanonical(database: Database.Database, row: SourceRow, canonicalJobId: number) {
  const conflict = database
    .prepare(
      `SELECT 1 FROM monitored_jobs
       WHERE canonical_job_id = ? AND id <> ? AND ats_type = ? AND source_company_key = ?
         AND external_job_id <> ?
       LIMIT 1`
    )
    .get(canonicalJobId, row.id, row.ats_type, row.source_company_key, row.external_job_id);
  return !conflict;
}

function flagSimilarCanonicals(database: Database.Database, canonicalJobId: number, now: number) {
  const target = getCanonical(database, canonicalJobId);
  if (!target) return 0;
  const candidates = database
    .prepare(
      `SELECT id, employer_key, title, title_key, locations_json, user_state, user_state_updated_at, merged_into_id
       FROM canonical_jobs
       WHERE employer_key = ? AND id <> ? AND merged_into_id IS NULL AND availability <> 'closed'
       LIMIT 2000`
    )
    .all(target.employer_key, canonicalJobId) as CanonicalRow[];
  const targetPlaces = placeKeys(target.locations_json);
  let flagged = 0;
  for (const candidate of candidates) {
    const similarity = titleSimilarity(target.title, candidate.title);
    if (similarity < DUPLICATE_TITLE_THRESHOLD) continue;
    const places = placeKeys(candidate.locations_json);
    const overlap = [...targetPlaces].some((place) => places.has(place)) || targetPlaces.size === 0 || places.size === 0;
    if (!overlap) continue;
    if (!canMergeCanonicals(database, canonicalJobId, candidate.id)) continue;
    const reasons = [
      `Same employer (${target.employer_key})`,
      `Title similarity ${Math.round(similarity * 100)}%`,
      targetPlaces.size && places.size ? "Overlapping location" : "Location missing on one side",
    ];
    flagged += flagDuplicate(database, canonicalJobId, candidate.id, Math.round(similarity * 100), reasons, now);
  }
  return flagged;
}

function flagDuplicate(
  database: Database.Database,
  leftId: number,
  rightId: number,
  similarity: number,
  reasons: string[],
  now: number
) {
  const result = database
    .prepare(
      `INSERT INTO job_duplicate_candidates (
         created_at, updated_at, left_canonical_job_id, right_canonical_job_id,
         similarity, reasons_json, status
       ) VALUES (?, ?, ?, ?, ?, ?, 'pending')
       ON CONFLICT(left_canonical_job_id, right_canonical_job_id) DO NOTHING`
    )
    .run(now, now, Math.min(leftId, rightId), Math.max(leftId, rightId), similarity, JSON.stringify(reasons));
  return result.changes;
}

function insertCanonical(database: Database.Database, row: SourceRow, now: number) {
  const employer = row.employer ?? row.company;
  const result = database
    .prepare(
      `INSERT INTO canonical_jobs (
         created_at, updated_at, employer, employer_key, title, title_key,
         location, first_seen_at, last_seen_at, score, score_reasons_json,
         user_state, user_state_updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      now,
      now,
      employer,
      row.employer_key ?? normalizeEmployerKey(employer),
      row.title,
      normalizeTitleKey(row.title),
      row.location,
      row.first_seen_at,
      row.last_seen_at,
      row.score,
      row.score_reasons_json,
      initialUserState(database, row),
      now
    );
  return Number(result.lastInsertRowid);
}

function initialUserState(database: Database.Database, row: SourceRow) {
  const recommendation = database
    .prepare("SELECT status FROM job_recommendations WHERE monitored_job_id = ?")
    .get(row.id) as { status: string } | undefined;
  if (recommendation?.status === "applied" || row.status === "applied") return "applied";
  if (recommendation?.status === "dismissed" || row.status === "dismissed") return "dismissed";
  if (row.status === "seen") return "seen";
  return "new";
}

function choosePrimarySource(sources: SourceRow[]) {
  return sources.slice().sort((a, b) => {
    const aOpen = isSourceClosed(a) ? 0 : 1;
    const bOpen = isSourceClosed(b) ? 0 : 1;
    const aDirect = AGGREGATOR_SOURCES.has(a.discovery_source ?? "") ? 0 : 1;
    const bDirect = AGGREGATOR_SOURCES.has(b.discovery_source ?? "") ? 0 : 1;
    return bOpen - aOpen || bDirect - aDirect || b.last_seen_at - a.last_seen_at || a.id - b.id;
  })[0];
}

/**
 * Single-source jobs reuse the source evaluation. Multi-source jobs are
 * re-evaluated on the merged posting: the union of locations (a requisition
 * posted in Vancouver and New York is location-eligible), the richest
 * description, and every structured hint.
 */
function rollUpEligibility(database: Database.Database, sources: SourceRow[], primary: SourceRow) {
  if (sources.length === 1) {
    return {
      status: (primary.eligibility_status ?? "unknown") as EligibilityStatus,
      findings: parseFindings(primary.eligibility_json),
      profileVersion: primary.eligibility_profile_version,
    };
  }
  const profile = getCandidateProfile(database);
  const descriptions = database
    .prepare(
      `SELECT COALESCE(r.description, j.description_snippet, '') AS description
       FROM monitored_jobs j LEFT JOIN job_recommendations r ON r.monitored_job_id = j.id
       WHERE j.canonical_job_id = ?`
    )
    .all(primary.canonical_job_id) as Array<{ description: string }>;
  const description = descriptions.map((row) => row.description).sort((a, b) => b.length - a.length)[0] ?? "";
  const hints = sources.map((source) => postingFromRow({ ...source, description: null }).sourceHints ?? {});
  const result = evaluateEligibility(
    {
      title: primary.title,
      description,
      locations: uniqueStrings(sources.flatMap((source) => parseStrings(source.locations_json) ?? [source.location])),
      seasons: uniqueStrings(sources.flatMap((source) => parseStrings(source.seasons_json) ?? [])),
      sourceHints: {
        sponsorship: hints.find((hint) => hint.sponsorship)?.sponsorship,
        degrees: hints.find((hint) => hint.degrees?.length)?.degrees,
      },
    },
    profile.profile
  );
  return { status: result.status, findings: result.findings, profileVersion: profile.version };
}

function parseFindings(value: string | null): EligibilityFinding[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? (parsed as EligibilityFinding[]) : [];
  } catch {
    return [];
  }
}

function placeKeys(locationsJson: string | null) {
  const locations = normalizeLocations(parseStrings(locationsJson) ?? []);
  return new Set(
    locations
      .filter((location) => !location.unresolved)
      .map((location) => (location.city ? `${location.city}|${location.country}`.toLowerCase() : location.remote ? `remote|${location.country ?? ""}` : `${location.country}`))
  );
}

/** Application deadlines published by structured sources (USAJOBS, Jobbie, JSON-LD). */
function earliestDeadline(sources: SourceRow[]) {
  const deadlines: number[] = [];
  for (const source of sources) {
    if (!source.source_metadata_json) continue;
    try {
      const metadata = JSON.parse(source.source_metadata_json) as Record<string, unknown>;
      const descriptor = metadata.MatchedObjectDescriptor as Record<string, unknown> | undefined;
      for (const value of [
        descriptor?.ApplicationCloseDate,
        metadata.deadline,
        metadata.applicationDeadline,
        metadata.validThrough,
      ]) {
        const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
        if (Number.isFinite(time)) deadlines.push(time);
      }
    } catch {
      // Malformed metadata carries no deadline.
    }
  }
  return deadlines.length ? Math.min(...deadlines) : null;
}

function isSourceClosed(source: SourceRow) {
  return source.status === "closed" || source.closed_at !== null;
}

function getSourceRow(database: Database.Database, id: number) {
  return database.prepare("SELECT * FROM monitored_jobs WHERE id = ?").get(id) as SourceRow | undefined;
}

function getCanonical(database: Database.Database, id: number) {
  return database
    .prepare(
      `SELECT id, employer_key, title, title_key, locations_json, user_state, user_state_updated_at, merged_into_id
       FROM canonical_jobs WHERE id = ?`
    )
    .get(id) as CanonicalRow | undefined;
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

function uniqueStrings(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
}

