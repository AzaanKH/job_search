import type {
  AtsType,
  JobStatus,
  RecommendationStatus,
  UpsertCompanyInput,
  SearchProfileInput,
} from "@/lib/types";

const ATS_TYPES = new Set<AtsType>([
  "greenhouse",
  "lever",
  "ashby",
  "workday",
  "smartrecruiters",
  "custom",
]);

const JOB_STATUSES = new Set<JobStatus>([
  "new",
  "seen",
  "dismissed",
  "applied",
  "closed",
]);

const RECOMMENDATION_STATUSES = new Set<RecommendationStatus>([
  "active",
  "dismissed",
  "applied",
  "closed",
  "stale",
]);

export function jsonError(error: unknown, status = 500) {
  return Response.json(
    {
      error: error instanceof Error ? error.message : "Unexpected server error",
    },
    { status }
  );
}

export async function readJson(request: Request) {
  return (await request.json().catch(() => ({}))) as Record<string, unknown>;
}

export function parseCompanyInput(body: Record<string, unknown>) {
  const atsType = String(body.atsType ?? "");

  if (!ATS_TYPES.has(atsType as AtsType)) {
    throw new Error("Invalid ATS type");
  }

  return {
    company: String(body.company ?? ""),
    careersUrl: String(body.careersUrl ?? ""),
    atsType: atsType as AtsType,
    sourceCompanyKey: String(body.sourceCompanyKey ?? ""),
    atsSlug:
      typeof body.atsSlug === "string" && body.atsSlug.trim()
        ? body.atsSlug
        : undefined,
    priority: Number(body.priority ?? 2),
    active: typeof body.active === "boolean" ? body.active : undefined,
    notes:
      typeof body.notes === "string" && body.notes.trim()
        ? body.notes
        : undefined,
  } satisfies UpsertCompanyInput;
}

export function parseId(value: string) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new Error("Invalid id");
  return id;
}

export function parseJobStatus(value: unknown) {
  const status = String(value ?? "");
  if (!JOB_STATUSES.has(status as JobStatus)) {
    throw new Error("Invalid job status");
  }
  return status as JobStatus;
}

export function parseRecommendationStatus(value: string | null) {
  if (!value) return undefined;
  if (!RECOMMENDATION_STATUSES.has(value as RecommendationStatus)) {
    throw new Error("Invalid recommendation status");
  }
  return value as RecommendationStatus;
}

export function parseOptionalNumber(value: unknown) {
  if (value === undefined || value === null || value === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function parseRequiredBoolean(value: unknown, field: string) {
  if (typeof value !== "boolean") throw new Error(`${field} must be a boolean`);
  return value;
}

export function parseSearchProfileInput(body: Record<string, unknown>): SearchProfileInput {
  return {
    name: requiredString(body.name, "name"),
    enabled: parseRequiredBoolean(body.enabled, "enabled"),
    priority: requiredNumber(body.priority, "priority"),
    queries: stringArray(body.queries, "queries"),
    locations: stringArray(body.locations, "locations"),
    negativeKeywords: stringArray(body.negativeKeywords, "negativeKeywords"),
    sourceTypes: stringArray(body.sourceTypes, "sourceTypes").filter(
      (value): value is "adzuna" | "usajobs" => value === "adzuna" || value === "usajobs"
    ),
    maximumAgeHours: requiredNumber(body.maximumAgeHours, "maximumAgeHours"),
    minimumScore: requiredNumber(body.minimumScore, "minimumScore"),
    remoteOnly: parseRequiredBoolean(body.remoteOnly, "remoteOnly"),
  };
}

function requiredString(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} is required`);
  return value.trim();
}

function requiredNumber(value: unknown, field: string) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${field} must be a number`);
  return number;
}

function stringArray(value: unknown, field: string) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new Error(`${field} must be an array of strings`);
  }
  return value as string[];
}
