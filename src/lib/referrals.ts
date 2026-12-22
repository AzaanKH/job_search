// Who to ask for a referral next. Applying cold is the fallback: for each
// company worth it, this finds the one next step, from finding a person to
// asking them, following up, and acting on a reply. Target companies come
// first; without targets it falls back to the employers of the best matches.

import type Database from "better-sqlite3";
import { listContacts, type Contact } from "@/lib/contacts";
import { getDb } from "@/lib/db";
import { listActiveRecommendations } from "@/lib/job-store";
import { listOutreachThreads, type OutreachThread } from "@/lib/outreach";
import { DEFAULT_MATCH_AGE_DAYS } from "@/lib/posting-dates";
import { approvedSchools, listStoredTargets, peopleSearches, targetKey, type PeopleSearch } from "@/lib/targets";
import type { RecommendationSummary } from "@/lib/types";

export const DEFAULT_WEEKLY_OUTREACH_GOAL = 5;
const DAY_MS = 86_400_000;
/** How many employers to suggest when no target has an open match. */
const FALLBACK_EMPLOYERS = 10;

/**
 * find: nobody saved there yet. message: someone is saved but not written to.
 * waiting: written to, no reply, follow-up not due.
 */
export type ReferralStep = "follow_up" | "replied" | "message" | "find" | "waiting";

const STEP_ORDER: Record<ReferralStep, number> = { follow_up: 0, replied: 1, message: 2, find: 3, waiting: 4 };

export type ReferralCompany = {
  key: string;
  employer: string;
  isTarget: boolean;
  step: ReferralStep;
  /** The role to ask about: the thread's, else the best open match. */
  role: { canonicalJobId: number; title: string };
  openMatches: number;
  person?: { name: string; title?: string; profileUrl?: string };
  /** When the follow-up is due, for follow_up and waiting. */
  followUpAt?: number;
  repliedAt?: number;
  peopleSearches: PeopleSearch[];
};

export type ReferralPlan = {
  /** People first written to in the last seven days. */
  sentThisWeek: number;
  weeklyGoal: number;
  /** False when no target has an open match, so these are the best matches' employers. */
  fromTargets: boolean;
  companies: ReferralCompany[];
};

export function weeklyGoalFromEnv(value = process.env.WEEKLY_OUTREACH_GOAL) {
  const goal = Number(value?.trim());
  return Number.isInteger(goal) && goal > 0 && goal <= 50 ? goal : DEFAULT_WEEKLY_OUTREACH_GOAL;
}

export function getReferralPlan(
  options: { now?: number; weeklyGoal?: number } = {},
  database: Database.Database = getDb()
): ReferralPlan {
  const now = options.now ?? Date.now();
  const targets = new Map(listStoredTargets(database).map((target) => [targetKey(target.employer), target.employer]));
  const threads = groupBy(listOutreachThreads({ now }, database), (thread) => targetKey(thread.contact.employer));
  const people = groupBy(
    listContacts({}, database).filter((contact) => contact.name),
    (contact) => targetKey(contact.employer)
  );

  // Companies already chosen: targets, and anywhere a person is saved.
  const chosen = new Set([...targets.keys(), ...people.keys(), ...threads.keys()]);
  const matchFilter = { maxAgeDays: DEFAULT_MATCH_AGE_DAYS, now };
  let matches = groupBy(
    listActiveRecommendations({ ...matchFilter, employerKeys: new Set([...chosen].flatMap((key) => [key, `the ${key}`])) }, database),
    employerOf
  );
  const fromTargets = [...targets.keys()].some((key) => matches.has(key));
  if (!fromTargets) {
    const best = [...groupBy(listActiveRecommendations(matchFilter, database), employerOf)].slice(0, FALLBACK_EMPLOYERS);
    matches = new Map([...matches, ...best]);
  }

  const schools = approvedSchools(database);
  const companies: ReferralCompany[] = [];
  for (const key of new Set([...matches.keys(), ...threads.keys()])) {
    const open = matches.get(key) ?? [];
    const next = nextStep(threads.get(key) ?? [], people.get(key) ?? []);
    const bestMatch = open.find((match) => match.canonicalJobId);
    const role = next.thread?.canonicalJobId
      ? { canonicalJobId: next.thread.canonicalJobId, title: next.thread.job?.title ?? "" }
      : bestMatch
        ? { canonicalJobId: bestMatch.canonicalJobId!, title: bestMatch.title }
        : null;
    // Nothing open to ask about.
    if (!role) continue;
    const employer =
      targets.get(key) ?? open[0]?.employer ?? open[0]?.company ?? next.person?.employer ?? threads.get(key)![0].contact.employer;
    companies.push({
      key,
      employer,
      isTarget: targets.has(key),
      step: next.step,
      role,
      openMatches: open.length,
      person: next.person?.name
        ? { name: next.person.name, title: next.person.title, profileUrl: next.person.profileUrl }
        : undefined,
      followUpAt: next.thread?.followUpAt,
      repliedAt: next.thread?.repliedAt,
      peopleSearches: peopleSearches(employer, schools),
    });
  }

  const bestRank = (company: ReferralCompany) => matches.get(company.key)?.[0]?.rank ?? Number.NEGATIVE_INFINITY;
  companies.sort(
    (a, b) =>
      STEP_ORDER[a.step] - STEP_ORDER[b.step] ||
      Number(b.isTarget) - Number(a.isTarget) ||
      bestRank(b) - bestRank(a) ||
      a.employer.localeCompare(b.employer)
  );

  return {
    sentThisWeek: (
      database
        .prepare("SELECT COUNT(DISTINCT thread_id) AS n FROM outreach_events WHERE event_type = 'sent' AND occurred_at > ? AND occurred_at <= ?")
        .get(now - 7 * DAY_MS, now) as { n: number }
    ).n,
    weeklyGoal: options.weeklyGoal ?? weeklyGoalFromEnv(),
    fromTargets,
    companies,
  };
}

/** The most pressing step at one company, with the thread or person it concerns. */
function nextStep(
  threads: OutreachThread[],
  people: Contact[]
): { step: ReferralStep; thread?: OutreachThread; person?: Contact } {
  const due = threads.find((thread) => thread.followUpDue);
  if (due) return { step: "follow_up", thread: due, person: due.contact };
  // A reply is waiting on you until you apply to that role.
  const replied = threads.find((thread) => thread.status === "replied" && !thread.application);
  if (replied) return { step: "replied", thread: replied, person: replied.contact };
  const draft = threads.find((thread) => thread.status === "drafting" && thread.contact.name);
  if (draft) return { step: "message", thread: draft, person: draft.contact };
  const waiting = threads.find((thread) => thread.status === "sent");
  if (waiting) return { step: "waiting", thread: waiting, person: waiting.contact };
  const written = new Set(threads.map((thread) => thread.contact.id));
  const unwritten = people.find((contact) => !written.has(contact.id));
  return unwritten ? { step: "message", person: unwritten } : { step: "find" };
}

function employerOf(match: RecommendationSummary) {
  return targetKey(match.employer ?? match.company);
}

function groupBy<T>(items: T[], keyOf: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}
