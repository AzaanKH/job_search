// Matches filter by employer size. Headcount is not known, so size is read
// from how many distinct postings an employer has ever had here: a company
// with hundreds of postings is a large company, and one with a few is not.

import type Database from "better-sqlite3";

export type EmployerSize = "all" | "smaller";

export const EMPLOYER_SIZES: EmployerSize[] = ["all", "smaller"];

export const EMPLOYER_SIZE_LABELS: Record<EmployerSize, string> = {
  all: "All",
  smaller: "Smaller",
};

export type EmployerSizeCounts = Record<EmployerSize, number>;

/** Employers with at least this many postings count as large. */
export const LARGE_EMPLOYER_POSTINGS = 300;

export function parseEmployerSize(value: string | null): EmployerSize {
  if (!value) return "all";
  if (!EMPLOYER_SIZES.includes(value as EmployerSize)) throw new Error("Invalid company size");
  return value as EmployerSize;
}

/** Normalized keys of employers with LARGE_EMPLOYER_POSTINGS or more postings, open or closed. */
export function largeEmployerKeys(database: Database.Database): ReadonlySet<string> {
  const keys = database
    .prepare(
      `SELECT employer_key FROM canonical_jobs
       WHERE merged_into_id IS NULL AND employer_key IS NOT NULL
       GROUP BY employer_key HAVING COUNT(*) >= ?`
    )
    .pluck()
    .all(LARGE_EMPLOYER_POSTINGS) as string[];
  return new Set(keys);
}

export function inEmployerSize(
  employerKey: string | null | undefined,
  size: EmployerSize,
  largeKeys: ReadonlySet<string>
) {
  return size === "all" || !largeKeys.has(employerKey ?? "");
}
