// Calendar dates for people reading terminal output and briefs. A timestamp
// is shown as the day it falls on in the queue's time zone, the same day the
// Today numbers count; `toISOString().slice(0, 10)` gives the UTC day, which
// turns a deadline at 11:59 PM Pacific into the next day.

import { DEFAULT_QUEUE_TIMEZONE, queueDateFor } from "@/lib/daily-queue";

export function queueTimezone() {
  return process.env.QUEUE_TIMEZONE?.trim() || DEFAULT_QUEUE_TIMEZONE;
}

/**
 * YYYY-MM-DD for a timestamp (milliseconds, or digits in a string) or a
 * date-time string. A date-only string is already a calendar date and is
 * returned as it is: parsing it would read it as UTC midnight, the day before
 * in the Americas. Anything unreadable is returned unchanged.
 */
export function localCalendarDate(value: number | string | null | undefined, timezone = queueTimezone()) {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const time = typeof value === "number" ? value : /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  return Number.isFinite(new Date(time).getTime()) ? queueDateFor(time, timezone) : String(value);
}
