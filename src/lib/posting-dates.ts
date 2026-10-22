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
