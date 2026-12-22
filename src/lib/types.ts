export type AtsType =
  | "greenhouse"
  | "lever"
  | "ashby"
  | "workday"
  | "smartrecruiters"
  | "custom";

export type JobStatus = "new" | "seen" | "dismissed" | "applied" | "closed";
export type TrackerSourceState = "open" | "closed";
export type TrackerUserState = "new" | "seen" | "dismissed" | "applied";

export type RecommendationStatus =
  | "active"
  | "dismissed"
  | "applied"
  | "closed"
  | "stale";

export type MonitoredCompany = {
  _id: number;
  _creationTime: number;
  company: string;
  careersUrl: string;
  atsType: AtsType;
  sourceCompanyKey: string;
  atsSlug?: string;
  priority: number;
  active: boolean;
  lastCheckedAt?: number;
  notes?: string;
};

export type UpsertCompanyInput = {
  company: string;
  careersUrl: string;
  atsType: AtsType;
  sourceCompanyKey: string;
  atsSlug?: string;
  priority: number;
  active?: boolean;
  notes?: string;
};

export type FetchedJob = {
  externalJobId: string;
  requisitionId?: string;
  title: string;
  location: string;
  locations?: string[];
  department?: string;
  departments?: string[];
  url: string;
  description?: string;
  descriptionHash?: string;
  descriptionSnippet?: string;
  sourceUpdatedAt?: string;
  sourcePostedAt?: string;
  score: number;
  scoreReasons: string[];
  excludedReason?: string;
  preserveRecommendation?: boolean;
  /** Hiring employer when it differs from the source (aggregators). */
  employer?: string;
  /** Internship terms supplied by the source, e.g. `Summer 2027`. */
  seasons?: string[];
  /** Original listing record, preserved for provenance. */
  sourceMetadata?: Record<string, unknown>;
  /** Explicit open/closed flag from the source, when it publishes one. */
  sourceActive?: boolean;
};

export type StoreJobsOptions = {
  /**
   * The fetch returned every open posting for this source. Only complete
   * feeds may count a missing posting toward closure; search results and
   * filtered fetches must not.
   */
  feedComplete: boolean;
  /** Provenance label: ATS type, or `adzuna`, `usajobs`, `simplify`, `jobbie`. */
  discoverySource?: string;
};

export type EligibilityStatus = "eligible" | "ineligible" | "unknown";

export type EligibilityFindingSummary = {
  rule: string;
  status: EligibilityStatus;
  reason: string;
  evidence?: string;
};

export type KnownJobForSync = {
  externalJobId: string;
  sourceUpdatedAt?: string;
  descriptionHash?: string;
  descriptionSnippet?: string;
  score: number;
  scoreReasons: string[];
  excludedReason?: string;
};

export type MonitoredJobSummary = {
  _id: number;
  _creationTime: number;
  company: string;
  companyId?: number;
  atsType: AtsType;
  sourceCompanyKey: string;
  atsSlug?: string;
  externalJobId: string;
  requisitionId?: string;
  title: string;
  location: string;
  department?: string;
  url: string;
  descriptionHash?: string;
  descriptionSnippet?: string;
  sourceUpdatedAt?: string;
  sourcePostedAt?: string;
  firstSeenAt: number;
  lastSeenAt: number;
  closedAt?: number;
  score: number;
  scoreReasons: string[];
  excludedReason?: string;
  missingCount: number;
  status: JobStatus;
};

/** `rate_limited`: the server asked us to slow down, which says nothing about the board. */
export type SyncRunStatus = "running" | "success" | "failed" | "anomaly" | "rate_limited";

export type SyncRunSummary = {
  id: number;
  startedAt: number;
  finishedAt?: number;
  companyId?: number;
  company: string;
  sourceType: string;
  status: SyncRunStatus;
  totalFetched?: number;
  inserted?: number;
  updated?: number;
  closed?: number;
  durationMs?: number;
  error?: string;
};

export type SearchProfile = {
  id: number;
  name: string;
  enabled: boolean;
  priority: number;
  queries: string[];
  locations: string[];
  negativeKeywords: string[];
  sourceTypes: Array<"adzuna" | "usajobs">;
  maximumAgeHours: number;
  minimumScore: number;
  remoteOnly: boolean;
};

export type SearchProfileInput = Omit<SearchProfile, "id">;

export type SyncHealthSummary = {
  generatedAt: number;
  totals: {
    activeCompanies: number;
    healthyCompanies: number;
    staleCompanies: number;
    failingCompanies: number;
    /** Last refused by a rate limit rather than failing. */
    rateLimitedCompanies: number;
    customCompanies: number;
    jobsLast24Hours: number;
  };
  recentRuns: SyncRunSummary[];
  companies: Array<{
    id: number;
    company: string;
    atsType: AtsType;
    priority: number;
    lastCheckedAt?: number;
    lastStatus?: SyncRunStatus;
    lastError?: string;
    consecutiveFailures: number;
    nextDueAt: number;
  }>;
  /** Workday server groups being left alone right now (see workday-lane). */
  workdayPauses: Array<{ pod: string; until: number; refusals: number; response: string }>;
};

export type RecommendationSummary = {
  _id: number;
  _creationTime: number;
  monitoredJobId: number;
  company: string;
  companyId?: number;
  atsType: AtsType;
  sourceCompanyKey: string;
  externalJobId: string;
  title: string;
  location: string;
  department?: string;
  url: string;
  description: string;
  descriptionHash?: string;
  score: number;
  scoreReasons: string[];
  firstRecommendedAt: number;
  lastRecommendedAt: number;
  notifiedAt?: number;
  status: RecommendationStatus;
  canonicalJobId?: number;
  employer?: string;
  sourceCount?: number;
  eligibilityStatus?: EligibilityStatus;
  eligibilityFindings?: EligibilityFindingSummary[];
  verificationState?: string;
  /** Board's posting date (earliest across sources), when it reports one. */
  postedAt?: string;
  updatedAt?: string;
  firstSeenAt?: number;
  /** Triage order for active matches (see match-rank); higher comes first. */
  rank?: number;
  /** Why the rank differs from the fit score, in plain words. */
  rankNotes?: string[];
  /** Names of people saved at this employer, who could refer you. */
  people?: string[];
  /** Your email shows an application to this role that was never logged. */
  appliedInMail?: { suggestionId: number; appliedAt?: number; rejectedAt?: number };
  /** The employer's other openings with the same title, when repeats are grouped. */
  openings?: RoleOpening[];
};

export type RoleOpening = {
  monitoredJobId: number;
  canonicalJobId: number;
  location: string;
  url: string;
  postedAt?: string;
};

export type MorningReportRole = {
  _id: number;
  monitoredJobId: number;
  company: string;
  title: string;
  location: string;
  firstSeenAt: number;
  /** Original posting date reported by the board (earliest across sources). */
  postedAt?: string;
  /** Board's last-modified time for the posting, when it reports one. */
  updatedAt?: string;
  url: string;
  score: number;
  reason: string;
};

export type SyncCompanyResult = {
  company: string;
  totalFetched: number;
  inserted: number;
  updated: number;
  closed: number;
};

export type SyncAllResultEntry =
  | ({ ok: true } & SyncCompanyResult)
  | {
      ok: false;
      company: string;
      error: string;
      /** Skipped while Workday is cooling down: not a failure. */
      deferred?: true;
    };

export type SyncAllResult = {
  checkedCompanies: number;
  results: SyncAllResultEntry[];
};

export type LeverFetchFilters = {
  department?: string[];
  team?: string[];
  location?: string[];
  commitment?: string[];
};

export type SmartRecruitersFetchFilters = {
  query?: string;
  cities?: string[];
  region?: string;
  country?: string;
};

export type FetchOptions = {
  detailFetchLimit?: number;
  leverFilters?: LeverFetchFilters;
  smartRecruitersFilters?: SmartRecruitersFetchFilters;
};
