// Display helpers for the three dates a posting can carry: when the board says
// it was first published, when the board last modified it, and when this app
// first saw it. Boards differ in what they report (Greenhouse and Lever give
// both posted and updated times, Ashby and Workday only a posted date), so
// every field is optional except first-seen.

export type PostingDates = {
  postedAt?: string;
  updatedAt?: string;
  firstSeenAt: number;
};

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

export function formatPostingDate(value: string | number | undefined) {
  if (value === undefined || value === "") return undefined;
  const time = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(time) ? DATE_FORMAT.format(new Date(time)) : undefined;
}

/**
 * Labelled dates for a posting, most informative first. "Updated" is omitted
 * when it falls on the posted day, and "First seen" when it adds nothing.
 */
export function postingDateLabels(dates: PostingDates) {
  const posted = formatPostingDate(dates.postedAt);
  const updated = formatPostingDate(dates.updatedAt);
  const firstSeen = formatPostingDate(dates.firstSeenAt);
  const labels: string[] = [];
  if (posted) labels.push(`Posted ${posted}`);
  if (updated && updated !== posted) labels.push(`Updated ${updated}`);
  if (firstSeen && firstSeen !== posted) labels.push(`First seen ${firstSeen}`);
  return labels;
}

/** Posting-age choices for Matches; undefined means any age. */
export const MATCH_AGE_OPTIONS = [30, 60] as const;
/** Older postings are mostly filled or abandoned, so Matches hides them by default. */
export const DEFAULT_MATCH_AGE_DAYS = 60;

export function parseMatchAge(value: string | null): number | undefined {
  if (!value || value === "any") return undefined;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error("Invalid posting age");
  return days;
}

/**
 * Whether a posting is at most `maxAgeDays` old. The board's posted date
 * wins; without one, the day the role was first seen stands in.
 */
export function postedWithin(
  dates: { postedAt?: string | null; firstSeenAt?: number | null },
  maxAgeDays: number | undefined,
  now = Date.now()
) {
  if (maxAgeDays === undefined) return true;
  const posted = dates.postedAt ? Date.parse(dates.postedAt) : NaN;
  const at = Number.isFinite(posted) ? posted : dates.firstSeenAt;
  return at == null || now - at <= maxAgeDays * 86_400_000;
}
