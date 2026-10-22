import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";

export type EnrollmentStatus = "enrolled" | "graduated" | "not_enrolled" | "unknown";
export type DegreeLevel = "associate" | "bachelors" | "masters" | "phd" | "none" | "unknown";
export type RoleType = "full_time" | "internship" | "co_op" | "contract" | "part_time";

export type CandidateProfile = {
  workAuthorization: {
    usCitizen: boolean | null;
    /** ISO alpha-2 countries the candidate may work in without sponsorship. */
    authorizedCountries: string[];
    requiresSponsorship: boolean | null;
    hasSecurityClearance: boolean | null;
  };
  education: {
    enrollmentStatus: EnrollmentStatus;
    /** Highest degree completed, or being pursued when enrolled. */
    degreeLevel: DegreeLevel;
    /** Expected or actual graduation, `YYYY-MM`. */
    graduationDate: string | null;
    /**
     * Latest graduation the candidate could choose, `YYYY-MM`, when it is
     * flexible (e.g. extending a program to take an internship). Graduation
     * windows match any year from `graduationDate` through this date.
     */
    latestGraduationDate?: string | null;
    /** Whether the candidate returns to school after an internship term. */
    returningToSchool: boolean | null;
  };
  internship: {
    /** Terms the candidate can work, e.g. `Summer 2027`. */
    availableTerms: string[];
  };
  location: {
    allowedCountries: string[];
    preferredRegions: string[];
    preferredCities: string[];
    willingToRelocate: boolean;
    workModes: Array<"remote" | "onsite" | "hybrid">;
  };
  experience: {
    professionalYears: number | null;
  };
  targeting: {
    roleTypes: RoleType[];
  };
};

export type StoredCandidateProfile = {
  id: number;
  version: string;
  createdAt: number;
  profile: CandidateProfile;
};

export const DEFAULT_CANDIDATE_PROFILE: CandidateProfile = {
  workAuthorization: {
    usCitizen: null,
    authorizedCountries: [],
    requiresSponsorship: null,
    hasSecurityClearance: null,
  },
  education: {
    enrollmentStatus: "unknown",
    degreeLevel: "unknown",
    graduationDate: null,
    latestGraduationDate: null,
    returningToSchool: null,
  },
  internship: { availableTerms: [] },
  location: {
    allowedCountries: ["US"],
    preferredRegions: [],
    preferredCities: [],
    willingToRelocate: true,
    workModes: ["remote", "onsite", "hybrid"],
  },
  experience: { professionalYears: null },
  targeting: { roleTypes: ["full_time", "internship", "co_op"] },
};

/**
 * Builds a profile from the existing `application-profile.local.json`.
 * Fields the seed does not contain (enrollment, graduation, internship terms)
 * stay `unknown` so eligibility reports them as uncertain instead of guessing.
 */
export function profileFromApplicationSeed(seed: unknown): CandidateProfile {
  const input = (seed && typeof seed === "object" ? seed : {}) as Record<string, Record<string, unknown>>;
  const eligibility = input.eligibility ?? {};
  const identity = input.identity ?? {};
  const availability = input.availability ?? {};
  const targeting = input.targeting ?? {};
  const education = (input.education ?? {}) as Record<string, unknown>;
  const internship = (input.internship ?? {}) as Record<string, unknown>;

  const country = countryCode(String(identity.country ?? ""));
  const authorized = eligibility.authorizedToWorkInUs === true ? ["US"] : [];
  const workModes = Array.isArray(availability.workModes)
    ? availability.workModes.filter((mode): mode is "remote" | "onsite" | "hybrid" =>
        mode === "remote" || mode === "onsite" || mode === "hybrid")
    : DEFAULT_CANDIDATE_PROFILE.location.workModes;

  return normalizeCandidateProfile({
    workAuthorization: {
      usCitizen: booleanOrNull(eligibility.usCitizen),
      authorizedCountries: authorized,
      requiresSponsorship:
        eligibility.requiresCurrentSponsorship === true || eligibility.requiresFutureSponsorship === true
          ? true
          : eligibility.requiresCurrentSponsorship === false && eligibility.requiresFutureSponsorship === false
            ? false
            : null,
      hasSecurityClearance: booleanOrNull(eligibility.governmentClearance),
    },
    education: {
      enrollmentStatus: (education.enrollmentStatus as EnrollmentStatus) ?? "unknown",
      degreeLevel: (education.degreeLevel as DegreeLevel) ?? "unknown",
      graduationDate: typeof education.graduationDate === "string" ? education.graduationDate : null,
      latestGraduationDate:
        typeof education.latestGraduationDate === "string" ? education.latestGraduationDate : null,
      returningToSchool: booleanOrNull(education.returningToSchool),
    },
    internship: {
      availableTerms: Array.isArray(internship.availableTerms)
        ? internship.availableTerms.map(String)
        : [],
    },
    location: {
      allowedCountries: authorized.length ? authorized : country ? [country] : ["US"],
      preferredRegions: typeof identity.state === "string" && identity.state ? [identity.state] : [],
      preferredCities: typeof identity.city === "string" && identity.city ? [identity.city] : [],
      willingToRelocate: availability.willingToRelocate !== false,
      workModes,
    },
    experience: {
      professionalYears:
        typeof targeting.professionalExperienceYears === "number"
          ? targeting.professionalExperienceYears
          : null,
    },
    targeting: DEFAULT_CANDIDATE_PROFILE.targeting,
  });
}

export function normalizeCandidateProfile(input: Partial<CandidateProfile>): CandidateProfile {
  const base = DEFAULT_CANDIDATE_PROFILE;
  const enrollment = input.education?.enrollmentStatus;
  const degree = input.education?.degreeLevel;
  const graduationDate = input.education?.graduationDate ?? null;
  const latestGraduationDate = input.education?.latestGraduationDate ?? null;
  for (const [name, value] of [["graduationDate", graduationDate], ["latestGraduationDate", latestGraduationDate]]) {
    if (value !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new Error(`${name} must use YYYY-MM`);
  }
  if (graduationDate && latestGraduationDate && latestGraduationDate < graduationDate) {
    throw new Error("latestGraduationDate must not be before graduationDate");
  }
  return {
    workAuthorization: {
      ...base.workAuthorization,
      ...input.workAuthorization,
      authorizedCountries: upperUnique(input.workAuthorization?.authorizedCountries ?? []),
    },
    education: {
      enrollmentStatus: ["enrolled", "graduated", "not_enrolled", "unknown"].includes(String(enrollment))
        ? (enrollment as EnrollmentStatus)
        : "unknown",
      degreeLevel: ["associate", "bachelors", "masters", "phd", "none", "unknown"].includes(String(degree))
        ? (degree as DegreeLevel)
        : "unknown",
      graduationDate,
      latestGraduationDate,
      returningToSchool: input.education?.returningToSchool ?? null,
    },
    internship: {
      availableTerms: Array.from(
        new Set((input.internship?.availableTerms ?? []).map(normalizeTerm).filter(Boolean) as string[])
      ),
    },
    location: {
      ...base.location,
      ...input.location,
      allowedCountries: upperUnique(input.location?.allowedCountries ?? base.location.allowedCountries),
      preferredRegions: upperUnique(input.location?.preferredRegions ?? []),
      preferredCities: input.location?.preferredCities ?? [],
    },
    experience: { professionalYears: input.experience?.professionalYears ?? null },
    targeting: {
      roleTypes: input.targeting?.roleTypes?.length ? input.targeting.roleTypes : base.targeting.roleTypes,
    },
  };
}

export function candidateProfileVersion(profile: CandidateProfile) {
  return createHash("sha256").update(stableStringify(profile)).digest("hex").slice(0, 16);
}

/** `summer 2027`, `Summer '27`, `SU27` → `Summer 2027`. */
export function normalizeTerm(value: string) {
  const match = value
    .trim()
    .match(/^(spring|summer|fall|autumn|winter)\s*'?\s*(\d{2}|\d{4})$/i);
  if (!match) return null;
  const season = match[1].toLowerCase() === "autumn" ? "fall" : match[1].toLowerCase();
  const year = match[2].length === 2 ? `20${match[2]}` : match[2];
  return `${season.charAt(0).toUpperCase()}${season.slice(1)} ${year}`;
}

export function getCandidateProfile(database: Database.Database): StoredCandidateProfile {
  const row = database
    .prepare("SELECT * FROM candidate_profiles ORDER BY id DESC LIMIT 1")
    .get() as { id: number; version: string; created_at: number; profile_json: string } | undefined;
  if (row) {
    return {
      id: row.id,
      version: row.version,
      createdAt: row.created_at,
      profile: normalizeCandidateProfile(JSON.parse(row.profile_json) as CandidateProfile),
    };
  }
  return saveCandidateProfile(readSeedProfile(), database, "seed");
}

/** Appends a profile version; an unchanged profile returns the current row. */
export function saveCandidateProfile(
  input: Partial<CandidateProfile>,
  database: Database.Database,
  source: "seed" | "user" = "user"
): StoredCandidateProfile {
  const profile = normalizeCandidateProfile(input);
  const version = candidateProfileVersion(profile);
  const existing = database
    .prepare("SELECT id, created_at FROM candidate_profiles WHERE version = ? ORDER BY id DESC LIMIT 1")
    .get(version) as { id: number; created_at: number } | undefined;
  const latest = database
    .prepare("SELECT version FROM candidate_profiles ORDER BY id DESC LIMIT 1")
    .get() as { version: string } | undefined;
  if (existing && latest?.version === version) {
    return { id: existing.id, version, createdAt: existing.created_at, profile };
  }
  const now = Date.now();
  const result = database
    .prepare(
      `INSERT INTO candidate_profiles (created_at, version, source, profile_json)
       VALUES (?, ?, ?, ?)`
    )
    .run(now, version, source, JSON.stringify(profile));
  return { id: Number(result.lastInsertRowid), version, createdAt: now, profile };
}

function readSeedProfile() {
  const seedPath =
    process.env.CANDIDATE_PROFILE_SEED_PATH ??
    path.join(process.cwd(), "application-profile.local.json");
  try {
    return profileFromApplicationSeed(JSON.parse(fs.readFileSync(seedPath, "utf8")));
  } catch {
    return DEFAULT_CANDIDATE_PROFILE;
  }
}

function countryCode(value: string) {
  const normalized = value.trim().toLowerCase();
  if (["united states", "usa", "us", "united states of america"].includes(normalized)) return "US";
  if (normalized === "canada") return "CA";
  return normalized.length === 2 ? normalized.toUpperCase() : null;
}

function booleanOrNull(value: unknown) {
  return typeof value === "boolean" ? value : null;
}

function upperUnique(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim().toUpperCase()).filter(Boolean)));
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
