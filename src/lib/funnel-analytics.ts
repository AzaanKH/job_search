// Funnel reports by discovery source, role type, resume variant, channel, and
// outreach.
//
// Attribution rules (fixed so cross-source duplicates never inflate counts):
// - The unit is the canonical job: one application per canonical job, however
//   many boards listed it.
// - Source is first touch: the discovery source of the earliest-seen source
//   record, frozen when the application is submitted.
// - Role type and resume variant are also frozen at submission.
//
// Stages are cumulative: an interview implies the screening stage was
// passed even if no screening event was logged. Applications with no
// offer, rejection, or withdrawal are "open" (incomplete). Rates use every
// submitted application as the denominator, so open applications can still
// raise them.

import { applicationChannelLabel } from "@/lib/application-channels";
import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import { listApplications, type ApplicationRecord } from "@/lib/applications";

export const FUNNEL_DIMENSIONS = ["source", "role_type", "variant", "channel", "outreach"] as const;
export type FunnelDimension = (typeof FUNNEL_DIMENSIONS)[number];

export const LOW_SAMPLE_SIZE = 5;
export const STALE_AFTER_DAYS = 30;
const DAY = 86_400_000;

export type Rate = { count: number; rate: number; low: number; high: number };

export type FunnelGroup = {
  key: string;
  label: string;
  submitted: number;
  screening: Rate;
  interview: Rate;
  offer: Rate;
  rejected: number;
  withdrawn: number;
  /** No terminal outcome yet. */
  open: number;
  /** Open with no event for STALE_AFTER_DAYS: likely unanswered, still incomplete. */
  stale: number;
  daysToInterview: { median?: number; mean?: number; n: number };
  daysToFirstResponse: { median?: number; n: number };
  lowSample: boolean;
};

export type FunnelReport = {
  dimension: FunnelDimension;
  generatedAt: number;
  since?: number;
  overall: FunnelGroup;
  groups: FunnelGroup[];
  attribution: string;
  notes: string[];
};

export type ApplicationProgress = {
  screening: boolean;
  interview: boolean;
  offer: boolean;
  outcome: "offer" | "rejected" | "withdrawn" | "open";
  stale: boolean;
  daysToInterview?: number;
  daysToFirstResponse?: number;
};

export const ATTRIBUTION_NOTE =
  "One application per canonical job. Source is the first board that surfaced the job; role type and resume variant are frozen at submission.";

/** Where one application got to, from its events. */
export function progressOf(application: Pick<ApplicationRecord, "submittedAt" | "events">, now: number): ApplicationProgress {
  const events = [...application.events].sort((a, b) => a.occurredAt - b.occurredAt);
  const has = (type: string) => events.some((event) => event.eventType === type);
  const offer = has("offer");
  const interview = offer || has("interview");
  const screening = interview || has("screening");
  const terminal = events.filter((event) => ["offer", "rejection", "withdrawal"].includes(event.eventType)).at(-1);
  const outcome =
    terminal?.eventType === "offer"
      ? "offer"
      : terminal?.eventType === "rejection"
        ? "rejected"
        : terminal?.eventType === "withdrawal"
          ? "withdrawn"
          : "open";
  // Unknown submission dates (applications from before history was kept)
  // are excluded from timing rather than guessed.
  const submittedAt = application.submittedAt;
  const lastActivity = events.at(-1)?.occurredAt ?? submittedAt ?? now;
  const firstInterview = events.find((event) => event.eventType === "interview" || event.eventType === "offer");
  const firstResponse = events.find((event) => event.eventType !== "submitted");
  return {
    screening,
    interview,
    offer,
    outcome,
    stale: outcome === "open" && now - lastActivity > STALE_AFTER_DAYS * DAY,
    daysToInterview: submittedAt && firstInterview ? days(firstInterview.occurredAt - submittedAt) : undefined,
    daysToFirstResponse: submittedAt && firstResponse ? days(firstResponse.occurredAt - submittedAt) : undefined,
  };
}

/** Pure: groups applications and computes rates. */
export function buildFunnel(
  applications: ApplicationRecord[],
  dimension: FunnelDimension,
  options: { now?: number; variantNames?: Map<string, string> } = {}
): Pick<FunnelReport, "overall" | "groups"> {
  const now = options.now ?? Date.now();
  const progress = applications.map((application) => ({ application, progress: progressOf(application, now) }));
  const groups = new Map<string, typeof progress>();
  for (const entry of progress) {
    const key = groupKey(entry.application, dimension);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const summarize = (key: string, label: string, entries: typeof progress): FunnelGroup => {
    const n = entries.length;
    const toInterview = entries.map((entry) => entry.progress.daysToInterview).filter((value): value is number => value !== undefined);
    const toResponse = entries.map((entry) => entry.progress.daysToFirstResponse).filter((value): value is number => value !== undefined);
    return {
      key,
      label,
      submitted: n,
      screening: rate(entries.filter((entry) => entry.progress.screening).length, n),
      interview: rate(entries.filter((entry) => entry.progress.interview).length, n),
      offer: rate(entries.filter((entry) => entry.progress.offer).length, n),
      rejected: entries.filter((entry) => entry.progress.outcome === "rejected").length,
      withdrawn: entries.filter((entry) => entry.progress.outcome === "withdrawn").length,
      open: entries.filter((entry) => entry.progress.outcome === "open").length,
      stale: entries.filter((entry) => entry.progress.stale).length,
      daysToInterview: {
        median: median(toInterview),
        mean: toInterview.length ? round(toInterview.reduce((sum, value) => sum + value, 0) / toInterview.length) : undefined,
        n: toInterview.length,
      },
      daysToFirstResponse: { median: median(toResponse), n: toResponse.length },
      lowSample: n < LOW_SAMPLE_SIZE,
    };
  };
  return {
    overall: summarize("all", "All applications", progress),
    groups: [...groups.entries()]
      .map(([key, entries]) => summarize(key, labelFor(key, dimension, options.variantNames), entries))
      .sort((a, b) => b.submitted - a.submitted || a.label.localeCompare(b.label)),
  };
}

export function getFunnelReport(
  options: { dimension?: FunnelDimension; since?: number; now?: number } = {},
  database: Database.Database = getDb()
): FunnelReport {
  const dimension = options.dimension ?? "source";
  const now = options.now ?? Date.now();
  const applications = listApplications({ since: options.since }, database);
  const variantNames = new Map(
    (database.prepare("SELECT id, name FROM resume_variants").all() as Array<{ id: number; name: string }>).map((row) => [
      `variant:${row.id}`,
      `#${row.id} ${row.name}`,
    ])
  );
  const { overall, groups } = buildFunnel(applications, dimension, { now, variantNames });
  const notes: string[] = [];
  if (overall.open) {
    notes.push(
      `${overall.open} of ${overall.submitted} applications have no final outcome yet; their rates can still rise.`
    );
  }
  if (overall.stale) {
    notes.push(`${overall.stale} open applications have had no activity for ${STALE_AFTER_DAYS}+ days.`);
  }
  const small = groups.filter((group) => group.lowSample).length;
  if (small) notes.push(`${small} group(s) have fewer than ${LOW_SAMPLE_SIZE} applications; treat their rates as anecdotal.`);
  const undated = applications.filter((application) => !application.submittedAt).length;
  if (undated) {
    notes.push(`${undated} application(s) have no known submission date and are excluded from timing; set the date on the application to include them.`);
  }
  const unrecorded = groups.find((group) => group.key === UNRECORDED);
  if (unrecorded && dimension !== "outreach") {
    notes.push(`${unrecorded.submitted} application(s) have no recorded ${DIMENSION_NOUN[dimension]}.`);
  }
  return { dimension, generatedAt: now, since: options.since, overall, groups, attribution: ATTRIBUTION_NOTE, notes };
}

const UNRECORDED = "__unrecorded__";
const DIMENSION_NOUN: Record<FunnelDimension, string> = {
  source: "discovery source",
  role_type: "role type",
  variant: "resume variant",
  channel: "application channel",
  outreach: "outreach",
};

function groupKey(application: ApplicationRecord, dimension: FunnelDimension) {
  switch (dimension) {
    case "source":
      return application.discoverySource ?? UNRECORDED;
    case "role_type":
      return application.roleCategory ?? UNRECORDED;
    case "variant":
      return application.resumeVariantId ?? UNRECORDED;
    case "channel":
      return application.applicationChannel ?? UNRECORDED;
    case "outreach":
      return application.outreachThreads > 0 ? "contacted" : "not_contacted";
  }
}

function labelFor(key: string, dimension: FunnelDimension, variantNames?: Map<string, string>) {
  if (key === UNRECORDED) return "Not recorded";
  if (dimension === "variant") return variantNames?.get(key) ?? key;
  if (dimension === "outreach") return key === "contacted" ? "Reached out to a contact" : "No outreach";
  if (dimension === "channel") return applicationChannelLabel(key);
  return key.replace(/_/g, " ");
}

/** Count, share, and a 95% Wilson interval so small groups show their uncertainty. */
export function rate(count: number, n: number): Rate {
  if (n === 0) return { count, rate: 0, low: 0, high: 0 };
  const z = 1.96;
  const p = count / n;
  const denominator = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denominator;
  return { count, rate: round(p, 3), low: round(Math.max(0, center - margin), 3), high: round(Math.min(1, center + margin), 3) };
}

function median(values: number[]) {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
}

function days(ms: number) {
  return round(ms / DAY);
}

function round(value: number, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
