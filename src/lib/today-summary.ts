// What needs attention today, shown above the match lists: new matches,
// progress against a daily application goal, applications that have gone
// quiet, outreach follow-ups that are due, and whether resume evidence is
// ready for tailoring.

import type Database from "better-sqlite3";
import { DEFAULT_QUEUE_TIMEZONE, queueDateFor } from "@/lib/daily-queue";
import { getDb } from "@/lib/db";
import { RECOMMENDATION_SCORE_THRESHOLD } from "@/lib/job-scoring";

export const DEFAULT_DAILY_GOAL = 5;
/** An application with no recorded outcome after this long is worth checking. */
export const QUIET_AFTER_DAYS = 14;
const DAY_MS = 86_400_000;

export type TodaySummary = {
  date: string;
  activeMatches: number;
  /** Matches first recommended in the last 24 hours. */
  newMatches: number;
  appliedToday: number;
  dailyGoal: number;
  /** Submitted over two weeks ago with no outcome recorded. */
  quietApplications: number;
  followUpsDue: number;
  /** Replies found in the mailbox that are waiting to be confirmed. */
  mailToConfirm: number;
  /** Online assessments to take and interviews to schedule, from the mailbox. */
  actionNeeded: number;
  /** The earliest deadline among them, when one was stated. */
  nextDeadlineAt: number | null;
  /** Applications your email shows that were never logged, waiting for review. */
  unloggedApplications: number;
  /** Approved experience, project and accomplishment facts; tailoring needs some. */
  resumeFacts: number;
};

export function dailyGoalFromEnv(value = process.env.DAILY_APPLICATION_GOAL) {
  const goal = Number(value?.trim());
  return Number.isInteger(goal) && goal > 0 && goal <= 50 ? goal : DEFAULT_DAILY_GOAL;
}

export function getTodaySummary(
  options: { now?: number; timezone?: string; dailyGoal?: number } = {},
  database: Database.Database = getDb()
): TodaySummary {
  const now = options.now ?? Date.now();
  const timezone = options.timezone ?? (process.env.QUEUE_TIMEZONE?.trim() || DEFAULT_QUEUE_TIMEZONE);
  const date = queueDateFor(now, timezone);
  const count = (sql: string, ...params: unknown[]) => (database.prepare(sql).get(...params) as { n: number }).n;

  const visible = `r.status = 'active' AND r.score >= ?
    AND (c.eligibility_status IS NULL OR c.eligibility_status <> 'ineligible')`;
  const matches = `FROM job_recommendations r LEFT JOIN canonical_jobs c ON c.id = r.canonical_job_id WHERE ${visible}`;
  const recent = database
    .prepare("SELECT submitted_at FROM applications WHERE submitted_at >= ?")
    .all(now - 2 * DAY_MS) as Array<{ submitted_at: number }>;

  return {
    date,
    activeMatches: count(`SELECT COUNT(*) AS n ${matches}`, RECOMMENDATION_SCORE_THRESHOLD),
    newMatches: count(
      `SELECT COUNT(*) AS n ${matches} AND r.first_recommended_at >= ?`,
      RECOMMENDATION_SCORE_THRESHOLD,
      now - DAY_MS
    ),
    appliedToday: recent.filter((row) => queueDateFor(row.submitted_at, timezone) === date).length,
    dailyGoal: options.dailyGoal ?? dailyGoalFromEnv(),
    quietApplications: count(
      `SELECT COUNT(*) AS n FROM applications a
       WHERE a.submitted_at <= ?
         AND NOT EXISTS (
           SELECT 1 FROM application_events e WHERE e.application_id = a.id AND e.event_type <> 'submitted'
         )`,
      now - QUIET_AFTER_DAYS * DAY_MS
    ),
    followUpsDue: count(
      "SELECT COUNT(*) AS n FROM outreach_threads WHERE status = 'sent' AND follow_up_at IS NOT NULL AND follow_up_at <= ?",
      now
    ),
    mailToConfirm: count("SELECT COUNT(*) AS n FROM mail_outcome_suggestions WHERE status = 'pending'"),
    actionNeeded: count("SELECT COUNT(*) AS n FROM mail_alerts WHERE status = 'open'"),
    nextDeadlineAt:
      (database.prepare("SELECT MIN(deadline_at) AS at FROM mail_alerts WHERE status = 'open'").get() as { at: number | null }).at,
    unloggedApplications: count("SELECT COUNT(*) AS n FROM mail_application_suggestions WHERE status = 'pending'"),
    resumeFacts: count(
      `SELECT COUNT(*) AS n FROM evidence_records
       WHERE review_status = 'approved' AND kind IN ('experience', 'project', 'accomplishment')`
    ),
  };
}
