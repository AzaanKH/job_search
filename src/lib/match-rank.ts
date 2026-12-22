// Orders Matches. The fit score is a sum of a few yes/no signals, so most
// roles that pass the gate tie; this spreads them using posting age, the
// career-level signal, eligibility, overlap with approved resume evidence,
// and what the user has dismissed before.

import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import { findTechnologies } from "@/lib/tech-terms";

export type RankInput = {
  score: number;
  scoreReasons: string[];
  title: string;
  description: string;
  employerKey?: string | null;
  eligibilityStatus?: string | null;
  postedAt?: string | null;
  firstSeenAt?: number | null;
  /** Names of people saved at this employer who could be asked for a referral. */
  people?: string[];
  /** Your email has a receipt for this role, but it was never logged. */
  appliedInMail?: boolean;
};

export type MatchRankComponents = {
  fit: number;
  freshness: number;
  careerLevel: number;
  eligibility: number;
  stack: number;
  learned: number;
  referral: number;
  appliedInMail: number;
};

export type MatchRank = {
  rank: number;
  components: MatchRankComponents;
  /** Plain reasons for the parts that are not in the fit score. */
  notes: string[];
};

export type TriagePreferences = {
  /** Employers the user said they do not want. */
  declinedEmployers: ReadonlySet<string>;
  /** Employers dismissed repeatedly and never applied to: dismissal count. */
  coolEmployers: ReadonlyMap<string, number>;
  /** Title words that recur in dismissed roles and never in applied ones: weight. */
  dismissedTitleWords: ReadonlyMap<string, number>;
  /** Technologies named in approved resume evidence. */
  evidenceTechnologies: ReadonlySet<string>;
};

export const EMPTY_PREFERENCES: TriagePreferences = {
  declinedEmployers: new Set(),
  coolEmployers: new Map(),
  dismissedTitleWords: new Map(),
  evidenceTechnologies: new Set(),
};

const DAY_MS = 86_400_000;
const FRESH_DAYS = 30;
/** Past FRESH_DAYS a posting keeps losing rank until this age. */
const OLD_DAYS = 90;
const OLD_PENALTY = 15;
/** A word must weigh this much in dismissed titles before it counts. */
const TITLE_WORD_THRESHOLD = 3;
const COOL_EMPLOYER_THRESHOLD = 3;

// Words every engineering title shares; they say nothing about what was disliked.
const COMMON_TITLE_WORDS = new Set(
  "software engineer engineering engineers developer development intern internship interns co op coop summer fall winter spring new grad graduate graduates early career university associate junior entry level sde swe usa us remote and the for of in at with to team group program role full time part hybrid year start starts starting class technical technology member staff".split(
    " "
  )
);

export function titleWords(title: string) {
  const words = new Set<string>();
  for (const word of title.toLowerCase().split(/[^a-z+#]+/)) {
    if (word.length < 3 || COMMON_TITLE_WORDS.has(word)) continue;
    words.add(word);
  }
  return words;
}

export function rankMatch(input: RankInput, preferences: TriagePreferences, now = Date.now()): MatchRank {
  const notes: string[] = [];
  const fit = Math.round((Math.max(0, Math.min(input.score, 30)) / 30) * 40);

  const posted = input.postedAt ? Date.parse(input.postedAt) : Number.NaN;
  const seen = Number.isFinite(posted) ? posted : (input.firstSeenAt ?? Number.NaN);
  const ageDays = Number.isFinite(seen) ? Math.max(0, (now - seen) / DAY_MS) : FRESH_DAYS;
  const freshness =
    ageDays <= FRESH_DAYS
      ? Math.round(20 * (1 - ageDays / FRESH_DAYS))
      : -Math.round(OLD_PENALTY * Math.min(1, (ageDays - FRESH_DAYS) / (OLD_DAYS - FRESH_DAYS)));

  const careerLevel =
    input.scoreReasons.includes("Internship role") || input.scoreReasons.includes("Early-career level") ? 12 : 0;
  const eligibility = input.eligibilityStatus === "eligible" ? 8 : 0;

  let stack = 0;
  if (preferences.evidenceTechnologies.size > 0 && input.description) {
    const shared = [...findTechnologies(input.description)].filter((name) => preferences.evidenceTechnologies.has(name));
    stack = Math.min(10, shared.length * 2);
    if (shared.length > 0) notes.push(`Names ${shared.slice(0, 4).join(", ")} from your resume`);
  }

  let learned = 0;
  const employerKey = input.employerKey ?? "";
  if (employerKey && preferences.declinedEmployers.has(employerKey)) {
    learned -= 25;
    notes.push("You said you are not interested in this company");
  } else if (employerKey && preferences.coolEmployers.has(employerKey)) {
    learned -= 8;
    notes.push(`You dismissed ${preferences.coolEmployers.get(employerKey)} roles here and applied to none`);
  }
  const disliked = [...titleWords(input.title)].filter((word) => preferences.dismissedTitleWords.has(word));
  if (disliked.length > 0) {
    learned -= Math.min(15, disliked.length * 6);
    notes.push(`Like roles you dismissed: ${disliked.slice(0, 3).map((word) => `"${word}"`).join(", ")} in the title`);
  }

  let referral = 0;
  if (input.people?.length) {
    referral = 6;
    notes.push(`You could ask ${input.people.slice(0, 2).join(" or ")} for a referral`);
  }
  // Below everything else, but still listed: the receipt may be for another opening.
  const appliedInMail = input.appliedInMail ? -60 : 0;

  const components = { fit, freshness, careerLevel, eligibility, stack, learned, referral, appliedInMail };
  return { rank: Object.values(components).reduce((sum, part) => sum + part, 0), components, notes };
}

/** Reads what past dismissals and applications say about the user's taste. */
export function loadTriagePreferences(database: Database.Database = getDb()): TriagePreferences {
  const handled = database
    .prepare(
      `SELECT c.employer_key, c.title, c.title_key, c.user_state, d.reason
       FROM canonical_jobs c
       LEFT JOIN job_dismissals d ON d.canonical_job_id = c.id
       WHERE c.merged_into_id IS NULL AND c.user_state IN ('dismissed', 'applied')`
    )
    .all() as Array<{ employer_key: string | null; title: string; title_key: string; user_state: "dismissed" | "applied"; reason: string | null }>;

  const declinedEmployers = new Set<string>();
  const dismissedAt = new Map<string, number>();
  const appliedEmployers = new Set<string>();
  const wordWeight = new Map<string, number>();
  const appliedWords = new Set<string>();
  // One employer listing a role many times is one judgement, not many.
  const counted = new Set<string>();

  for (const row of handled) {
    const employer = row.employer_key ?? "";
    if (row.user_state === "applied") {
      if (employer) appliedEmployers.add(employer);
      for (const word of titleWords(row.title)) appliedWords.add(word);
      continue;
    }
    if (row.reason === "company") {
      if (employer) declinedEmployers.add(employer);
      continue;
    }
    const listing = `${employer}\n${row.title_key}\n${row.reason ?? ""}`;
    if (counted.has(listing)) continue;
    counted.add(listing);
    if (employer) dismissedAt.set(employer, (dismissedAt.get(employer) ?? 0) + 1);
    // A location complaint says nothing about the kind of role.
    if (row.reason === "location") continue;
    // Saying why counts double: it is a statement about the role itself.
    const weight = row.reason === "senior" || row.reason === "focus" ? 2 : 1;
    for (const word of titleWords(row.title)) wordWeight.set(word, (wordWeight.get(word) ?? 0) + weight);
  }

  const coolEmployers = new Map<string, number>();
  for (const [employer, count] of dismissedAt) {
    if (count >= COOL_EMPLOYER_THRESHOLD && !appliedEmployers.has(employer)) coolEmployers.set(employer, count);
  }
  const dismissedTitleWords = new Map<string, number>();
  for (const [word, weight] of wordWeight) {
    if (weight >= TITLE_WORD_THRESHOLD && !appliedWords.has(word)) dismissedTitleWords.set(word, weight);
  }

  const evidence = database
    .prepare("SELECT statement, fields_json FROM evidence_records WHERE review_status = 'approved'")
    .all() as Array<{ statement: string; fields_json: string | null }>;
  const evidenceTechnologies = new Set<string>();
  for (const record of evidence) {
    for (const name of findTechnologies(record.statement)) evidenceTechnologies.add(name);
    try {
      const fields = JSON.parse(record.fields_json ?? "{}") as { technologies?: unknown };
      if (Array.isArray(fields.technologies)) {
        for (const name of fields.technologies) if (typeof name === "string") evidenceTechnologies.add(name);
      }
    } catch {
      // Malformed fields carry no technologies.
    }
  }

  return { declinedEmployers, coolEmployers, dismissedTitleWords, evidenceTechnologies };
}
