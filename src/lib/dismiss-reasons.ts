// Why a role was dismissed. Kept apart from match-rank so client components
// can import the labels without pulling in the database.

export const DISMISS_REASONS = ["senior", "focus", "location", "company"] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

export const DISMISS_REASON_LABELS: Record<DismissReason, string> = {
  senior: "Too senior",
  focus: "Wrong focus",
  location: "Wrong location",
  company: "Not this company",
};

export function parseDismissReason(value: unknown): DismissReason | undefined {
  return typeof value === "string" && (DISMISS_REASONS as readonly string[]).includes(value)
    ? (value as DismissReason)
    : undefined;
}
