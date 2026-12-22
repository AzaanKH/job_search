// Target companies: the short list where applications get outreach. Each
// target gathers what the app knows (matches, applications, saved contacts)
// and builds people-search links the user opens in their own browser. The app
// never fetches LinkedIn; it only writes a search URL (see AGENTS.md).

import type Database from "better-sqlite3";
import { listApplications } from "@/lib/applications";
import { listContacts, type Contact } from "@/lib/contacts";
import { getDb } from "@/lib/db";
import { getApprovedEvidence } from "@/lib/evidence-bank";
import { normalizeEmployerKey } from "@/lib/job-identity";
import { listActiveRecommendations } from "@/lib/job-store";

const TARGETS_KEY = "targets:v1";
const TOP_MATCHES = 3;

export type StoredTarget = { employer: string; addedAt: number; note?: string };

export type PeopleSearch = { label: string; url: string };

export type TargetSummary = StoredTarget & {
  key: string;
  board: { company: string; atsType: string; active: boolean; failing: boolean; rateLimited: boolean } | null;
  activeMatches: number;
  topMatches: Array<{ canonicalJobId?: number; title: string; location: string; url: string }>;
  applications: { total: number; open: number; rejected: number; advanced: number; lastAt?: number };
  contacts: Array<Pick<Contact, "id" | "name" | "title" | "email" | "profileUrl" | "relevance" | "confidence" | "sourceKind">>;
  peopleSearches: PeopleSearch[];
};

/** "The Boeing Company" and "Boeing" are one employer here. */
export function targetKey(employer: string) {
  return normalizeEmployerKey(employer).replace(/^the /, "");
}

function keysFor(key: string) {
  return [key, `the ${key}`];
}

export function listStoredTargets(database: Database.Database = getDb()): StoredTarget[] {
  const row = database.prepare("SELECT value FROM app_metadata WHERE key = ?").get(TARGETS_KEY) as { value: string } | undefined;
  if (!row) return [];
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is StoredTarget => typeof item?.employer === "string" && typeof item?.addedAt === "number")
      : [];
  } catch {
    return [];
  }
}

function saveTargets(targets: StoredTarget[], database: Database.Database) {
  database
    .prepare(
      `INSERT INTO app_metadata (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(TARGETS_KEY, JSON.stringify(targets), Date.now());
}

export function addTarget(employer: string, note?: string, database: Database.Database = getDb()) {
  const name = employer.trim();
  if (!name || name.length > 80) throw new Error("Give the company's name");
  const targets = listStoredTargets(database);
  const key = targetKey(name);
  if (targets.some((target) => targetKey(target.employer) === key)) return targets;
  const next = [...targets, { employer: name, addedAt: Date.now(), note: note?.trim() || undefined }];
  saveTargets(next, database);
  return next;
}

export function removeTarget(employer: string, database: Database.Database = getDb()) {
  const key = targetKey(employer);
  const targets = listStoredTargets(database);
  const next = targets.filter((target) => targetKey(target.employer) !== key);
  if (next.length === targets.length) throw new Error("Not a target");
  saveTargets(next, database);
  return next;
}

/** Schools from approved education facts, for alumni searches. */
export function schoolNames(statements: string[]) {
  const schools = statements
    .filter((statement) => /\b(?:University|College|Institute)\b/.test(statement))
    // "Harbor State University Tempe, AZ": drop the trailing "City, ST".
    .map((statement) => statement.replace(/\s+[A-Z][A-Za-z.]+,\s*[A-Z]{2}$/, "").trim());
  return [...new Set(schools)];
}

export function peopleSearches(employer: string, schools: string[]): PeopleSearch[] {
  const search = (label: string, keywords: string) => ({
    label,
    url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(keywords)}`,
  });
  return [
    search("University recruiters", `${employer} university recruiter`),
    search("Technical recruiters", `${employer} technical recruiter`),
    search("Engineering managers", `${employer} engineering manager`),
    ...schools.map((school) => search(`${school} alumni`, `${employer} ${school}`)),
  ];
}

export function approvedSchools(database: Database.Database = getDb()) {
  return schoolNames(getApprovedEvidence(database).filter((record) => record.kind === "education").map((record) => record.statement));
}

export function listTargets(database: Database.Database = getDb()): TargetSummary[] {
  const targets = listStoredTargets(database);
  if (targets.length === 0) return [];
  const keyOf = new Map(targets.map((target) => [target.employer, targetKey(target.employer)]));
  const allKeys = new Set([...keyOf.values()].flatMap(keysFor));

  // Every visible match at a target, in triage order and uncapped, so one
  // busy target cannot crowd another out. Counts and top matches both come
  // from this list and so follow the same visibility rules as Matches.
  const matchesByKey = new Map<string, ReturnType<typeof listActiveRecommendations>>();
  for (const match of listActiveRecommendations({ employerKeys: allKeys }, database)) {
    const key = targetKey(match.employer ?? match.company);
    const list = matchesByKey.get(key);
    if (list) list.push(match);
    else matchesByKey.set(key, [match]);
  }
  const applications = listApplications({}, database);
  const contacts = listContacts({}, database);
  const boards = database
    .prepare(
      `SELECT m.company, m.ats_type, m.active,
         (SELECT status FROM sync_runs s WHERE s.company_id = m.id ORDER BY s.started_at DESC LIMIT 1) AS last_status
       FROM monitored_companies m`
    )
    .all() as Array<{ company: string; ats_type: string; active: number; last_status: string | null }>;
  const schools = approvedSchools(database);

  return targets.map((target) => {
    const key = keyOf.get(target.employer)!;
    const mine = <T,>(employer: string | undefined, value: T) => (employer && targetKey(employer) === key ? [value] : []);
    const board = boards.find((row) => targetKey(row.company) === key && row.active) ?? boards.find((row) => targetKey(row.company) === key);
    const apps = applications.flatMap((application) => mine(application.employer, application));
    return {
      ...target,
      key,
      board: board
        ? {
            company: board.company,
            atsType: board.ats_type,
            active: board.active === 1,
            failing: board.last_status === "failed" || board.last_status === "anomaly",
            rateLimited: board.last_status === "rate_limited",
          }
        : null,
      activeMatches: matchesByKey.get(key)?.length ?? 0,
      topMatches: (matchesByKey.get(key) ?? [])
        .slice(0, TOP_MATCHES)
        .map((match) => ({ canonicalJobId: match.canonicalJobId, title: match.title, location: match.location, url: match.url })),
      applications: {
        total: apps.length,
        open: apps.filter((application) => application.events.every((event) => event.eventType === "submitted")).length,
        rejected: apps.filter((application) => application.events.some((event) => event.eventType === "rejection")).length,
        advanced: apps.filter((application) =>
          application.events.some((event) => ["screening", "interview", "offer"].includes(event.eventType))
        ).length,
        lastAt: apps.some((application) => application.submittedAt)
          ? Math.max(...apps.map((application) => application.submittedAt ?? 0))
          : undefined,
      },
      contacts: contacts
        .flatMap((contact) => mine(contact.employer, contact))
        .map(({ id, name, title, email, profileUrl, relevance, confidence, sourceKind }) => ({
          id,
          name,
          title,
          email,
          profileUrl,
          relevance,
          confidence,
          sourceKind,
        })),
      peopleSearches: peopleSearches(target.employer, schools),
    };
  });
}
