export { htmlToText } from "@/lib/html-text";
import { WorkdayCoolingDown, workdayCooldown, workdayFetch } from "@/lib/workday-lane";
import { detectBigEmployer, fetchBigEmployerJobs } from "@/lib/big-employer-boards";
import { htmlToText } from "@/lib/html-text";
import {
  listActiveSupportedCompanies,
  listDueSupportedCompanies,
  getCompanyForSync,
  getCompanyOpenJobCount,
  finishSyncRun,
  listKnownJobsForSyncCandidates,
  startSyncRun,
  storeCompanyJobs,
} from "@/lib/job-store";
import {
  RECOMMENDATION_SCORE_THRESHOLD,
  type JobScoreResult,
  scoreJob,
} from "@/lib/job-scoring";
import type {
  FetchedJob,
  FetchOptions,
  KnownJobForSync,
  LeverFetchFilters,
  MonitoredCompany,
  SmartRecruitersFetchFilters,
  SyncAllResult,
  SyncCompanyResult,
} from "@/lib/types";

const greenhouseJobsEndpoint = (boardToken: string) =>
  `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(
    boardToken
  )}/jobs`;

const greenhouseJobDetailEndpoint = (boardToken: string, jobId: string) =>
  `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(
    boardToken
  )}/jobs/${encodeURIComponent(jobId)}`;

const leverJobsEndpoint = (
  site: string,
  options: { limit: number; skip: number; filters?: LeverFetchFilters }
) => {
  const params = new URLSearchParams({
    mode: "json",
    limit: String(options.limit),
    skip: String(options.skip),
  });

  appendLeverFilter(params, "department", options.filters?.department);
  appendLeverFilter(params, "team", options.filters?.team);
  appendLeverFilter(params, "location", options.filters?.location);
  appendLeverFilter(params, "commitment", options.filters?.commitment);

  return `https://api.lever.co/v0/postings/${encodeURIComponent(
    site
  )}?${params.toString()}`;
};

const leverJobDetailEndpoint = (site: string, postingId: string) =>
  `https://api.lever.co/v0/postings/${encodeURIComponent(
    site
  )}/${encodeURIComponent(postingId)}?mode=json`;

const ashbyJobsEndpoint = (jobBoardName: string) =>
  `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(
    jobBoardName
  )}?includeCompensation=true`;

const smartRecruitersPostingsEndpoint = (
  companyIdentifier: string,
  options: {
    limit: number;
    offset: number;
    query?: string;
    city?: string;
    region?: string;
    country?: string;
    locationType?: "REMOTE" | "HYBRID" | "ONSITE" | "ANY";
  }
) => {
  const params = new URLSearchParams({
    limit: String(options.limit),
    offset: String(options.offset),
    destination: "PUBLIC",
  });

  if (options.query) params.set("q", options.query);
  if (options.city) params.set("city", options.city);
  if (options.region) params.set("region", options.region);
  if (options.country) params.set("country", options.country);
  if (options.locationType) params.append("locationType", options.locationType);

  return `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(
    companyIdentifier
  )}/postings?${params.toString()}`;
};

const smartRecruitersPostingDetailEndpoint = (
  companyIdentifier: string,
  postingId: string
) =>
  `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(
    companyIdentifier
  )}/postings/${encodeURIComponent(postingId)}`;

type WorkdayBoard = {
  origin: string;
  tenant: string;
  site: string;
  /** From `?q=` on the careers URL: large boards are searched rather than listed whole. */
  searchText?: string;
};

const workdayCxsBaseEndpoint = (board: WorkdayBoard) =>
  `${board.origin}/wday/cxs/${encodeURIComponent(
    board.tenant
  )}/${encodeURIComponent(board.site)}`;

const workdayJobsEndpoint = (board: WorkdayBoard) =>
  `${workdayCxsBaseEndpoint(board)}/jobs`;

const workdayJobDetailEndpoint = (
  board: WorkdayBoard,
  externalPath: string
) => `${workdayCxsBaseEndpoint(board)}${normalizeWorkdayExternalPath(externalPath)}`;

const workdayPublicJobUrl = (board: WorkdayBoard, externalPath: string) =>
  `${board.origin}/${encodeURIComponent(board.site)}${normalizeWorkdayExternalPath(
    externalPath
  )}`;

const smartRecruitersPublicJobUrl = (
  companyIdentifier: string,
  postingId: string,
  title: string
) =>
  `https://jobs.smartrecruiters.com/${encodeURIComponent(
    companyIdentifier
  )}/${encodeURIComponent(postingId)}-${slugifySmartRecruitersTitle(title)}`;

type GreenhouseDepartment = {
  name?: unknown;
};

type GreenhouseLocation = {
  name?: unknown;
};

type GreenhouseJob = {
  id?: unknown;
  title?: unknown;
  absolute_url?: unknown;
  content?: unknown;
  updated_at?: unknown;
  first_published?: unknown;
  requisition_id?: unknown;
  location?: GreenhouseLocation;
  locations?: GreenhouseLocation[];
  departments?: GreenhouseDepartment[];
};

type GreenhouseJobsResponse = {
  jobs?: GreenhouseJob[];
};

type LeverCategories = {
  location?: unknown;
  allLocations?: unknown;
  team?: unknown;
  department?: unknown;
  commitment?: unknown;
};

type LeverList = {
  text?: unknown;
  content?: unknown;
};

type LeverSalaryRange = {
  currency?: unknown;
  interval?: unknown;
  min?: unknown;
  max?: unknown;
};

type LeverJob = {
  id?: unknown;
  text?: unknown;
  categories?: LeverCategories;
  openingPlain?: unknown;
  descriptionPlain?: unknown;
  description?: unknown;
  descriptionBodyPlain?: unknown;
  lists?: LeverList[];
  additionalPlain?: unknown;
  hostedUrl?: unknown;
  applyUrl?: unknown;
  createdAt?: unknown;
  workplaceType?: unknown;
  salaryRange?: LeverSalaryRange;
  salaryDescriptionPlain?: unknown;
};

type AshbySecondaryLocation = {
  location?: unknown;
  address?: {
    addressLocality?: unknown;
    addressRegion?: unknown;
    addressCountry?: unknown;
  };
};

type AshbyCompensationComponent = {
  summary?: unknown;
  compensationType?: unknown;
  interval?: unknown;
  currencyCode?: unknown;
  minValue?: unknown;
  maxValue?: unknown;
};

type AshbyCompensation = {
  compensationTierSummary?: unknown;
  scrapeableCompensationSalarySummary?: unknown;
  summaryComponents?: AshbyCompensationComponent[];
};

type AshbyJob = {
  id?: unknown;
  title?: unknown;
  location?: unknown;
  secondaryLocations?: AshbySecondaryLocation[];
  department?: unknown;
  team?: unknown;
  employmentType?: unknown;
  isListed?: unknown;
  isRemote?: unknown;
  workplaceType?: unknown;
  descriptionHtml?: unknown;
  descriptionPlain?: unknown;
  publishedAt?: unknown;
  jobUrl?: unknown;
  applyUrl?: unknown;
  compensation?: AshbyCompensation;
};

type AshbyJobsResponse = {
  jobs?: AshbyJob[];
};

type SmartRecruitersLabel = {
  id?: unknown;
  label?: unknown;
};

type SmartRecruitersCompany = {
  identifier?: unknown;
  name?: unknown;
};

type SmartRecruitersLocation = {
  city?: unknown;
  region?: unknown;
  country?: unknown;
  remote?: unknown;
  hybrid?: unknown;
  fullLocation?: unknown;
};

type SmartRecruitersCustomField = {
  fieldLabel?: unknown;
  valueLabel?: unknown;
};

type SmartRecruitersJobAdSection = {
  title?: unknown;
  text?: unknown;
};

type SmartRecruitersJob = {
  id?: unknown;
  uuid?: unknown;
  name?: unknown;
  refNumber?: unknown;
  company?: SmartRecruitersCompany;
  releasedDate?: unknown;
  location?: SmartRecruitersLocation;
  department?: SmartRecruitersLabel;
  function?: SmartRecruitersLabel;
  typeOfEmployment?: SmartRecruitersLabel;
  experienceLevel?: SmartRecruitersLabel;
  customField?: SmartRecruitersCustomField[];
  ref?: unknown;
  postingUrl?: unknown;
  applyUrl?: unknown;
  active?: unknown;
  visibility?: unknown;
  jobAd?: {
    sections?: Record<string, SmartRecruitersJobAdSection | undefined>;
  };
};

type SmartRecruitersJobsResponse = {
  offset?: unknown;
  limit?: unknown;
  totalFound?: unknown;
  content?: SmartRecruitersJob[];
};

type WorkdaySummaryJob = {
  title?: unknown;
  externalPath?: unknown;
  locationsText?: unknown;
  postedOn?: unknown;
  remoteType?: unknown;
  bulletFields?: unknown;
};

type WorkdayJobRequisitionLocation = {
  descriptor?: unknown;
  country?: {
    descriptor?: unknown;
    alpha2Code?: unknown;
  };
};

type WorkdayDetailJob = {
  id?: unknown;
  title?: unknown;
  jobDescription?: unknown;
  location?: unknown;
  postedOn?: unknown;
  startDate?: unknown;
  timeType?: unknown;
  jobReqId?: unknown;
  remoteType?: unknown;
  externalUrl?: unknown;
  jobRequisitionLocation?: WorkdayJobRequisitionLocation;
};

type WorkdayJobsResponse = {
  total?: unknown;
  jobPostings?: WorkdaySummaryJob[];
};

type WorkdayJobDetailResponse = {
  jobPostingInfo?: WorkdayDetailJob;
};

const DESCRIPTION_SNIPPET_LENGTH = 800;
// Recommended jobs keep their full posting text: requirements and
// eligibility conditions usually appear after the first 800 characters.
const RECOMMENDATION_DESCRIPTION_LENGTH = 20_000;
const DEFAULT_DETAIL_FETCH_LIMIT = 50;
const MAX_DETAIL_FETCH_LIMIT = 200;
const DEFAULT_LEVER_PAGE_LIMIT = 50;
const MAX_LEVER_PAGES = 50;
const DEFAULT_SMARTRECRUITERS_PAGE_LIMIT = 100;
const MAX_SMARTRECRUITERS_PAGES_PER_CITY = 20;
const DEFAULT_SMARTRECRUITERS_QUERY = "";
const DEFAULT_SMARTRECRUITERS_CITIES = [""];
const DEFAULT_SMARTRECRUITERS_REGION = "WA";
const DEFAULT_SMARTRECRUITERS_COUNTRY = "us";
const SMARTRECRUITERS_MAX_POSTING_AGE_MS = 365 * 24 * 60 * 60 * 1000;
const DEFAULT_WORKDAY_PAGE_LIMIT = 20;
const MAX_WORKDAY_PAGES = 100;
/**
 * Full postings fetched per Workday board per run. Postings whose description
 * is already stored are not fetched again, so this only limits new ones.
 */
const WORKDAY_DETAIL_FETCH_LIMIT = 15;
/** Workday boards synced per scheduled run; the rest wait for the next hour. */
export const WORKDAY_BOARDS_PER_RUN = 5;

export async function syncCompany(
  companyId: number,
  options: FetchOptions = {}
): Promise<SyncCompanyResult> {
  const company = getCompanyForSync(companyId);

  if (!company) throw new Error("Company not found");
  if (!company.active) throw new Error("Company is paused");
  // No sync run while the board's Workday server group is paused.
  const cooling = coolingDown(company);
  if (cooling) throw new WorkdayCoolingDown(cooling);

  return syncOneCompany(company, options);
}

export async function syncActiveCompanies(
  options: FetchOptions & { limit?: number } = {}
): Promise<SyncAllResult> {
  const companies = listActiveSupportedCompanies(options.limit);
  return { checkedCompanies: companies.length, results: await syncBoards(companies, options) };
}

export async function syncDueCompanies(
  options: FetchOptions & { limit?: number } = {}
): Promise<SyncAllResult> {
  // At most WORKDAY_BOARDS_PER_RUN Workday boards, so they spread across the
  // hours. Boards on a paused server group would only be deferred: leave
  // their slots to other boards.
  const companies = listDueSupportedCompanies(Date.now(), options.limit ?? 50, {
    workdayLimit: WORKDAY_BOARDS_PER_RUN,
    skip: (company) => coolingDown(company) !== null,
  });
  return { checkedCompanies: companies.length, results: await syncBoards(companies, options) };
}

/**
 * Four boards at a time, except Workday boards, which go one after another
 * beside the others: boards on one server group share its rate limit, and one
 * started in parallel would be refused the moment another tripped it.
 */
async function syncBoards(companies: MonitoredCompany[], options: FetchOptions) {
  const syncOrReport = async (company: MonitoredCompany) => {
    const deferred = deferWhileWorkdayCools(company);
    if (deferred) return deferred;
    try {
      return { ok: true as const, ...(await syncOneCompany(company, options)) };
    } catch (error) {
      return {
        ok: false as const,
        company: company.company,
        error: error instanceof Error ? error.message : `Unable to sync ${company.atsType} board`,
        // Being told to slow down says nothing about the board itself.
        ...(error instanceof WorkdayCoolingDown ? { deferred: true as const } : {}),
      };
    }
  };
  const [others, workday] = await Promise.all([
    mapWithConcurrency(companies.filter((company) => company.atsType !== "workday"), 4, syncOrReport),
    mapWithConcurrency(companies.filter((company) => company.atsType === "workday"), 1, syncOrReport),
  ]);
  return [...others, ...workday];
}

function coolingDown(company: MonitoredCompany) {
  return company.atsType === "workday" ? workdayCooldown(company.careersUrl) : null;
}

/**
 * A Workday board is skipped, not failed, while its server group is paused: no
 * sync run is recorded, so its failure count and schedule stay as they were.
 * Checked just before each board, so a pause that starts mid-run applies to
 * the boards still waiting on that group, and only to them.
 */
function deferWhileWorkdayCools(company: MonitoredCompany) {
  const cooling = coolingDown(company);
  if (!cooling) return null;
  return { ok: false as const, company: company.company, error: new WorkdayCoolingDown(cooling).message, deferred: true as const };
}

async function syncOneCompany(company: MonitoredCompany, options: FetchOptions) {
  const run = startSyncRun(company);
  try {
    const feed: FeedCompleteness = { complete: true };
    const jobs = await fetchCompanyJobs(company, options, feed);
    assertPlausibleJobCount(company, jobs.length);
    const result = storeCompanyJobs(company, jobs, Date.now(), {
      feedComplete: feed.complete,
      discoverySource: company.atsType,
    });
    finishSyncRun(run.id, run.startedAt, "success", result);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown sync error";
    finishSyncRun(
      run.id,
      run.startedAt,
      error instanceof WorkdayCoolingDown ? "rate_limited" : message.startsWith("Sync anomaly:") ? "anomaly" : "failed",
      undefined,
      message
    );
    throw error;
  }
}

function assertPlausibleJobCount(company: MonitoredCompany, fetched: number) {
  const previousOpen = getCompanyOpenJobCount(company._id);
  if (previousOpen >= 3 && fetched === 0) {
    throw new Error(`Sync anomaly: ${company.company} returned zero jobs after ${previousOpen} open jobs`);
  }
  if (previousOpen >= 50 && fetched < Math.ceil(previousOpen * 0.1)) {
    throw new Error(`Sync anomaly: ${company.company} returned ${fetched} jobs after ${previousOpen} open jobs`);
  }
}

/**
 * Fetchers mark the feed incomplete when they filter or truncate results, so
 * a posting missing from that fetch is never counted toward closure.
 */
type FeedCompleteness = { complete: boolean; reason?: string };

function markIncomplete(feed: FeedCompleteness, reason: string) {
  feed.complete = false;
  feed.reason ??= reason;
}

async function fetchCompanyJobs(
  company: MonitoredCompany,
  options: FetchOptions,
  feed: FeedCompleteness = { complete: true }
): Promise<FetchedJob[]> {
  const sourceKey = company.atsSlug || company.sourceCompanyKey;
  const detailFetchLimit = normalizeDetailFetchLimit(options.detailFetchLimit);

  if (company.atsType === "greenhouse") {
    return await fetchGreenhouseJobs(company, sourceKey, {
      detailFetchLimit,
    });
  }

  if (company.atsType === "lever") {
    const filters = sanitizeLeverFilters(options.leverFilters);
    if (filters) markIncomplete(feed, "Lever fetch is filtered");
    return await fetchLeverJobs(sourceKey, { detailFetchLimit, filters, feed });
  }

  if (company.atsType === "ashby") {
    return await fetchAshbyJobs(sourceKey);
  }

  if (company.atsType === "smartrecruiters") {
    // Postings are searched by location (default: WA plus remote), so the
    // result is never the whole board.
    markIncomplete(feed, "SmartRecruiters fetch is location-filtered");
    return await fetchSmartRecruitersJobs(sourceKey, {
      detailFetchLimit,
      filters: sanitizeSmartRecruitersFilters(options.smartRecruitersFilters),
    });
  }

  if (company.atsType === "workday") {
    return await fetchWorkdayJobs(company, parseWorkdayBoard(company), {
      detailFetchLimit,
      feed,
    });
  }

  if (company.atsType === "custom") {
    return await fetchCustomJobs(company, { detailFetchLimit, feed });
  }

  throw new Error(`${company.atsType} boards are not supported yet`);
}

async function fetchGreenhouseJobs(
  company: MonitoredCompany,
  boardToken: string,
  options: { detailFetchLimit: number }
): Promise<FetchedJob[]> {
  const response = await fetchWithRetry(greenhouseJobsEndpoint(boardToken), {
    headers: {
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(
      `Greenhouse request failed for ${boardToken}: ${response.status} ${response.statusText}`
    );
  }

  const data = (await response.json()) as GreenhouseJobsResponse;
  if (!Array.isArray(data.jobs)) {
    throw new Error(`Greenhouse response for ${boardToken} did not include jobs`);
  }

  const summaryJobs = data.jobs
    .map(normalizeGreenhouseSummary)
    .filter((job) => job !== null);
  const detailCandidates = sortDetailCandidates(summaryJobs).slice(
    0,
    options.detailFetchLimit
  );
  const knownJobs =
    detailCandidates.length > 0
      ? toKnownJobMap(
          listKnownJobsForSyncCandidates(
            company._id,
            detailCandidates.map((job) => job.externalJobId)
          )
        )
      : new Map<string, KnownJobForSync>();
  const detailedJobs = new Map<string, FetchedJob>();
  let detailFetches = 0;

  for (const summaryJob of detailCandidates) {
    const knownJob = knownJobs.get(summaryJob.externalJobId);
    if (canUseCachedGreenhouseDetail(summaryJob, knownJob)) {
      detailedJobs.set(
        summaryJob.externalJobId,
        applyCachedDetail(summaryJob, knownJob)
      );
      continue;
    }

    if (detailFetches >= options.detailFetchLimit) {
      break;
    }

    detailFetches += 1;

    const detailJob = await fetchGreenhouseJobDetail(
      boardToken,
      summaryJob.externalJobId
    ).catch(() => null);
    if (!detailJob) {
      continue;
    }

    const normalizedDetail = normalizeGreenhouseJob(detailJob);
    detailedJobs.set(
      summaryJob.externalJobId,
      normalizedDetail
        ? mergeDetailedJob(summaryJob, normalizedDetail)
        : summaryJob
    );
  }

  return summaryJobs.map(
    (summaryJob) => detailedJobs.get(summaryJob.externalJobId) ?? summaryJob
  );
}

async function fetchGreenhouseJobDetail(
  boardToken: string,
  jobId: string
): Promise<GreenhouseJob> {
  const response = await fetchWithRetry(greenhouseJobDetailEndpoint(boardToken, jobId), {
    headers: {
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(
      `Greenhouse detail request failed for ${boardToken}/${jobId}: ${response.status} ${response.statusText}`
    );
  }

  return (await response.json()) as GreenhouseJob;
}

async function fetchLeverJobs(
  site: string,
  options: { detailFetchLimit: number; filters?: LeverFetchFilters; feed?: FeedCompleteness }
): Promise<FetchedJob[]> {
  const listJobs: LeverJob[] = [];

  let exhausted = false;
  for (let page = 0; page < MAX_LEVER_PAGES; page += 1) {
    const skip = page * DEFAULT_LEVER_PAGE_LIMIT;
    const response = await fetchWithRetry(
      leverJobsEndpoint(site, {
        limit: DEFAULT_LEVER_PAGE_LIMIT,
        skip,
        filters: options.filters,
      }),
      {
        headers: {
          Accept: "application/json",
        },
      }
    );

    if (!response.ok) {
      throw new Error(
        `Lever request failed for ${site}: ${response.status} ${response.statusText}`
      );
    }

    const data = (await response.json()) as unknown;
    if (!Array.isArray(data)) {
      throw new Error(`Lever response for ${site} did not include jobs`);
    }

    listJobs.push(...(data as LeverJob[]));

    if (data.length < DEFAULT_LEVER_PAGE_LIMIT) {
      exhausted = true;
      break;
    }
  }
  if (!exhausted && options.feed) markIncomplete(options.feed, "Lever page limit reached");

  const summaryJobs = listJobs
    .map(normalizeLeverSummary)
    .filter((job) => job !== null);
  const listJobsById = new Map(
    listJobs
      .map((job) => [valueToString(job.id), job] as const)
      .filter(([id]) => !!id)
  );
  const detailedJobs = new Map<string, FetchedJob>();
  let detailFetches = 0;

  for (const summaryJob of sortDetailCandidates(summaryJobs)) {
    if (detailFetches >= options.detailFetchLimit) {
      break;
    }

    const detailJob =
      (await fetchLeverJobDetail(site, summaryJob.externalJobId).catch(() =>
        listJobsById.get(summaryJob.externalJobId)
      )) ?? listJobsById.get(summaryJob.externalJobId);
    detailFetches += 1;

    if (!detailJob) continue;

    const normalizedDetail = normalizeLeverJob(detailJob);
    detailedJobs.set(
      summaryJob.externalJobId,
      normalizedDetail
        ? mergeDetailedJob(summaryJob, normalizedDetail)
        : summaryJob
    );
  }

  return summaryJobs.map(
    (summaryJob) => detailedJobs.get(summaryJob.externalJobId) ?? summaryJob
  );
}

async function fetchLeverJobDetail(
  site: string,
  postingId: string
): Promise<LeverJob> {
  const response = await fetchWithRetry(leverJobDetailEndpoint(site, postingId), {
    headers: {
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(
      `Lever detail request failed for ${site}/${postingId}: ${response.status} ${response.statusText}`
    );
  }

  return (await response.json()) as LeverJob;
}

async function fetchAshbyJobs(jobBoardName: string): Promise<FetchedJob[]> {
  const response = await fetchWithRetry(ashbyJobsEndpoint(jobBoardName), {
    headers: {
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(
      `Ashby request failed for ${jobBoardName}: ${response.status} ${response.statusText}`
    );
  }

  const data = (await response.json()) as AshbyJobsResponse;
  if (!Array.isArray(data.jobs)) {
    throw new Error(`Ashby response for ${jobBoardName} did not include jobs`);
  }

  return data.jobs
    .filter((job) => job.isListed !== false)
    .map(normalizeAshbyJob)
    .filter((job) => job !== null);
}

async function fetchSmartRecruitersJobs(
  companyIdentifier: string,
  options: {
    detailFetchLimit: number;
    filters: Required<SmartRecruitersFetchFilters>;
  }
): Promise<FetchedJob[]> {
  const listJobsById = new Map<string, SmartRecruitersJob>();
  const cities = options.filters.cities.length > 0 ? options.filters.cities : [""];
  const searches = [
    ...cities.map((city) => ({
      city,
      region: options.filters.region,
      country: options.filters.country,
      locationType: "ANY" as const,
    })),
    {
      city: "",
      region: "",
      country: options.filters.country,
      locationType: "REMOTE" as const,
    },
  ];

  for (const search of searches) {
    for (let page = 0; page < MAX_SMARTRECRUITERS_PAGES_PER_CITY; page += 1) {
      const offset = page * DEFAULT_SMARTRECRUITERS_PAGE_LIMIT;
      const response = await fetchWithRetry(
        smartRecruitersPostingsEndpoint(companyIdentifier, {
          limit: DEFAULT_SMARTRECRUITERS_PAGE_LIMIT,
          offset,
          query: options.filters.query,
          city: search.city,
          region: search.region,
          country: search.country,
          locationType: search.locationType,
        }),
        {
          headers: {
            Accept: "application/json",
          },
        }
      );

      if (!response.ok) {
        throw new Error(
          `SmartRecruiters request failed for ${companyIdentifier}: ${response.status} ${response.statusText}`
        );
      }

      const data = (await response.json()) as SmartRecruitersJobsResponse;
      if (!Array.isArray(data.content)) {
        throw new Error(
          `SmartRecruiters response for ${companyIdentifier} did not include postings`
        );
      }

      for (const job of data.content) {
        const id = valueToString(job.id);
        if (id && !isStaleSmartRecruitersPosting(job)) {
          listJobsById.set(id, job);
        }
      }

      const totalFound =
        typeof data.totalFound === "number" ? data.totalFound : undefined;

      if (
        data.content.length < DEFAULT_SMARTRECRUITERS_PAGE_LIMIT ||
        (totalFound !== undefined && offset + data.content.length >= totalFound)
      ) {
        break;
      }
    }
  }

  const listJobs = Array.from(listJobsById.values());
  const summaryJobs = listJobs
    .map((job) => normalizeSmartRecruitersSummary(job, companyIdentifier))
    .filter((job) => job !== null);
  const detailedJobs = new Map<string, FetchedJob>();
  let detailFetches = 0;

  for (const summaryJob of sortDetailCandidates(summaryJobs)) {
    if (detailFetches >= options.detailFetchLimit) {
      break;
    }

    const detailJob = await fetchSmartRecruitersPostingDetail(
      companyIdentifier,
      summaryJob.externalJobId
    ).catch(() => listJobsById.get(summaryJob.externalJobId));
    detailFetches += 1;

    if (!detailJob) continue;

    const normalizedDetail = normalizeSmartRecruitersJob(
      detailJob,
      companyIdentifier
    );
    detailedJobs.set(
      summaryJob.externalJobId,
      normalizedDetail
        ? mergeDetailedJob(summaryJob, normalizedDetail)
        : summaryJob
    );
  }

  return summaryJobs.map(
    (summaryJob) => detailedJobs.get(summaryJob.externalJobId) ?? summaryJob
  );
}

async function fetchSmartRecruitersPostingDetail(
  companyIdentifier: string,
  postingId: string
): Promise<SmartRecruitersJob> {
  const response = await fetchWithRetry(
    smartRecruitersPostingDetailEndpoint(companyIdentifier, postingId),
    {
      headers: {
        Accept: "application/json",
      },
    }
  );

  if (!response.ok) {
    throw new Error(
      `SmartRecruiters detail request failed for ${companyIdentifier}/${postingId}: ${response.status} ${response.statusText}`
    );
  }

  return (await response.json()) as SmartRecruitersJob;
}

async function fetchWorkdayJobs(
  company: MonitoredCompany,
  board: WorkdayBoard,
  options: { detailFetchLimit: number; feed?: FeedCompleteness }
): Promise<FetchedJob[]> {
  const listJobs: WorkdaySummaryJob[] = [];
  let total: number | undefined;
  let exhausted = false;
  if (board.searchText && options.feed) markIncomplete(options.feed, `Workday search for "${board.searchText}"`);

  for (let page = 0; page < MAX_WORKDAY_PAGES; page += 1) {
    const offset = page * DEFAULT_WORKDAY_PAGE_LIMIT;
    let response: Response;
    try {
      response = await workdayFetch(workdayJobsEndpoint(board), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appliedFacets: {},
          limit: DEFAULT_WORKDAY_PAGE_LIMIT,
          offset,
          searchText: board.searchText ?? "",
        }),
      });
    } catch (error) {
      // Keep the pages already read; a partial feed never closes postings.
      if (!(error instanceof WorkdayCoolingDown) || page === 0) throw error;
      if (options.feed) markIncomplete(options.feed, `Workday page ${page + 1} not read: ${error.message}`);
      break;
    }

    if (!response.ok && page > 0) {
      // Keep the pages already read; a partial feed never closes postings.
      await response.body?.cancel().catch(() => undefined);
      if (options.feed) markIncomplete(options.feed, `Workday page ${page + 1} failed: ${response.status}`);
      break;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(
        `Workday request failed for ${company.company}: ${response.status} ${response.statusText}`
      );
    }

    const data = (await response.json()) as WorkdayJobsResponse;
    if (!Array.isArray(data.jobPostings)) {
      throw new Error(`Workday response for ${company.company} did not include jobs`);
    }

    // Workday reports the real total on the first page only; later pages say 0.
    if (page === 0 && typeof data.total === "number") total = data.total;
    listJobs.push(...data.jobPostings);

    if (
      data.jobPostings.length < DEFAULT_WORKDAY_PAGE_LIMIT ||
      (total !== undefined && listJobs.length >= total)
    ) {
      exhausted = true;
      break;
    }
  }
  if (!exhausted && options.feed) markIncomplete(options.feed, "Workday page limit reached");

  const summaryJobs = listJobs
    .map((job) => normalizeWorkdaySummary(job, board))
    .filter((job) => job !== null);
  const detailedJobs = new Map<string, FetchedJob>();
  const detailLimit = Math.min(options.detailFetchLimit, WORKDAY_DETAIL_FETCH_LIMIT);
  const candidates = sortDetailCandidates(summaryJobs);
  const known = toKnownJobMap(
    listKnownJobsForSyncCandidates(company._id, candidates.map((job) => job.externalJobId))
  );
  let detailFetches = 0;

  for (const summaryJob of candidates) {
    // Workday lists no update time, so a stored description is reused as is;
    // the posting's text rarely changes, and rescoring rereads it.
    const stored = known.get(summaryJob.externalJobId);
    if (stored?.descriptionHash) {
      detailedJobs.set(summaryJob.externalJobId, applyCachedDetail(summaryJob, stored));
      continue;
    }
    if (detailFetches >= detailLimit) continue;
    detailFetches += 1;

    let detailJob: WorkdayDetailJob | null;
    try {
      detailJob = await fetchWorkdayJobDetail(board, summaryJob.externalJobId);
    } catch (error) {
      if (error instanceof WorkdayCoolingDown) {
        detailFetches = detailLimit;
        continue;
      }
      detailJob = null;
    }
    if (!detailJob) continue;

    const normalizedDetail = normalizeWorkdayJob(summaryJob, detailJob, board);
    detailedJobs.set(
      summaryJob.externalJobId,
      normalizedDetail
        ? mergeDetailedJob(summaryJob, normalizedDetail)
        : summaryJob
    );
  }

  return summaryJobs.map(
    (summaryJob) => detailedJobs.get(summaryJob.externalJobId) ?? summaryJob
  );
}

async function fetchWorkdayJobDetail(
  board: WorkdayBoard,
  externalPath: string
): Promise<WorkdayDetailJob> {
  const response = await workdayFetch(workdayJobDetailEndpoint(board, externalPath));

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(
      `Workday detail request failed for ${board.tenant}/${board.site}${externalPath}: ${response.status} ${response.statusText}`
    );
  }

  const data = (await response.json()) as WorkdayJobDetailResponse;
  return data.jobPostingInfo ?? {};
}

type GenericJob = {
  id?: unknown;
  title?: unknown;
  name?: unknown;
  location?: unknown;
  locations?: unknown;
  department?: unknown;
  url?: unknown;
  careers_url?: unknown;
  shortcode?: unknown;
  description?: unknown;
  description_plain?: unknown;
  published_at?: unknown;
  created_at?: unknown;
  datePosted?: unknown;
  jobLocation?: unknown;
};

async function fetchCustomJobs(
  company: MonitoredCompany,
  options: { detailFetchLimit: number; feed?: FeedCompleteness }
): Promise<FetchedJob[]> {
  const bigEmployer = detectBigEmployer(company.careersUrl);
  if (bigEmployer) {
    // The careers URL is a search with filters, never the whole board.
    if (options.feed) markIncomplete(options.feed, `${company.company} fetch is a filtered search`);
    // Detail pages are slow and paced, so a posting whose description is
    // already stored is not fetched again; its stored score is kept.
    const known = new Map<string, KnownJobForSync | undefined>();
    const storedDetail = (id: string) => {
      if (!known.has(id)) known.set(id, listKnownJobsForSyncCandidates(company._id, [id])[0]);
      const job = known.get(id);
      return job?.descriptionHash ? job : undefined;
    };
    const jobs = await fetchBigEmployerJobs(bigEmployer, company.careersUrl, {
      detailFetchLimit: options.detailFetchLimit,
      hasStoredDetail: (id) => !!storedDetail(id),
      fetchPage: (url) =>
        fetchWithRetry(url, { headers: { Accept: "text/html,application/json", "User-Agent": "Mozilla/5.0" } }),
    });
    return normalizeGenericJobs(jobs, company.careersUrl).map((job) => {
      const stored = storedDetail(job.externalJobId);
      return stored && !job.description ? applyCachedDetail(job, stored) : job;
    });
  }

  const provider = detectCustomProvider(company.careersUrl);
  const hosted = await fetchHostedBoardJobs(provider, company, options);
  if (hosted) return normalizeGenericJobs(hosted, company.careersUrl);

  if (provider === "recruitee") {
    const slug = new URL(company.careersUrl).hostname.split(".")[0];
    const response = await fetchWithRetry(`https://${slug}.recruitee.com/api/offers/`, {
      headers: { Accept: "application/json" },
    });
    if (response.ok) {
      const data = (await response.json()) as { offers?: GenericJob[] } | GenericJob[];
      const jobs = Array.isArray(data) ? data : data.offers;
      if (Array.isArray(jobs)) return normalizeGenericJobs(jobs, company.careersUrl);
    }
  }

  if (provider === "workable") {
    const parts = new URL(company.careersUrl).pathname.split("/").filter(Boolean);
    const slug = parts[0] || company.sourceCompanyKey;
    const jobs = await fetchWorkableJobs(slug, options.detailFetchLimit);
    if (jobs) return normalizeGenericJobs(jobs, company.careersUrl);
  }

  const response = await fetchWithRetry(company.careersUrl, {
    headers: { Accept: "text/html,application/xhtml+xml" },
  });
  if (!response.ok) {
    throw new Error(`Custom careers request failed for ${company.company}: ${response.status}`);
  }
  const html = await response.text();
  // A scraped careers page may paginate or omit postings.
  if (options.feed) markIncomplete(options.feed, "Custom careers page is not a complete feed");
  const structured = extractJsonLdJobPostings(html);
  if (structured.length > 0) return normalizeGenericJobs(structured, company.careersUrl);

  const links = extractLikelyJobLinks(html, company.careersUrl).slice(0, options.detailFetchLimit);
  const pages = await mapWithConcurrency(links, 3, async (url) => {
    try {
      const detail = await fetchWithRetry(url, { headers: { Accept: "text/html" } });
      if (!detail.ok) return [];
      return extractJsonLdJobPostings(await detail.text());
    } catch {
      return [];
    }
  });
  const jobs = pages.flat();
  if (!jobs.length) {
    throw new Error(`No machine-readable jobs found for custom board ${company.company}`);
  }
  return normalizeGenericJobs(jobs, company.careersUrl);
}

// Titles worth a detail request on boards whose list endpoint omits the
// description; everything else is scored on its title alone.
const DETAIL_TITLE_PATTERN = /\b(software|engineer|developer|sde|swe|backend|platform|infrastructure|cloud|devops|sre|intern)/i;

/**
 * Hosted boards with public JSON feeds (BambooHR, Rippling, Gem, Breezy) and
 * Amazon's search API. Returns null when the provider is not one of these.
 */
async function fetchHostedBoardJobs(
  provider: ReturnType<typeof detectCustomProvider>,
  company: MonitoredCompany,
  options: { detailFetchLimit: number; feed?: FeedCompleteness }
): Promise<GenericJob[] | null> {
  const url = new URL(company.careersUrl);
  const firstPathSegment = url.pathname.split("/").filter(Boolean)[0] ?? company.sourceCompanyKey;

  if (provider === "bamboohr") {
    const origin = `https://${url.hostname}`;
    const list = await fetchJsonOrThrow<{ result?: BambooJob[] }>(`${origin}/careers/list`, company);
    const jobs = list.result ?? [];
    const detailIds = new Set(
      jobs.filter((job) => DETAIL_TITLE_PATTERN.test(valueToString(job.jobOpeningName))).slice(0, options.detailFetchLimit).map((job) => valueToString(job.id))
    );
    return await mapWithConcurrency(jobs, 3, async (job) => {
      const id = valueToString(job.id);
      let description = "";
      if (detailIds.has(id)) {
        const detail = await fetchJsonOrNull<{ result?: { jobOpening?: { description?: unknown } } }>(`${origin}/careers/${id}/detail`);
        description = valueToString(detail?.result?.jobOpening?.description);
      }
      const location = job.location ?? {};
      return {
        id,
        title: job.jobOpeningName,
        url: `${origin}/careers/${id}`,
        department: [valueToString(job.departmentLabel)].filter(Boolean),
        locations: [[location.city, location.state].map(valueToString).filter(Boolean).join(", ") || (job.isRemote ? "Remote" : "")].filter(Boolean),
        description,
      };
    });
  }

  if (provider === "rippling") {
    const base = `https://ats.rippling.com/api/v2/board/${encodeURIComponent(firstPathSegment)}/jobs`;
    const items: RipplingJob[] = [];
    for (let page = 0; page < 20; page += 1) {
      const data = await fetchJsonOrThrow<{ items?: RipplingJob[]; totalPages?: number }>(`${base}?page=${page}&pageSize=100`, company);
      items.push(...(data.items ?? []));
      if (!data.items?.length || page + 1 >= (data.totalPages ?? 1)) break;
    }
    const detailIds = new Set(
      items.filter((job) => DETAIL_TITLE_PATTERN.test(valueToString(job.name))).slice(0, options.detailFetchLimit).map((job) => valueToString(job.id))
    );
    return await mapWithConcurrency(items, 3, async (job) => {
      const id = valueToString(job.id);
      let description = "";
      if (detailIds.has(id)) {
        const detail = await fetchJsonOrNull<{ description?: Record<string, unknown> }>(`${base}/${encodeURIComponent(id)}`);
        description = Object.values(detail?.description ?? {}).map(valueToString).join("\n");
      }
      return {
        id,
        title: job.name,
        url: job.url,
        department: [valueToString(job.department?.name)].filter(Boolean),
        locations: (job.locations ?? []).map((location) => valueToString(location.name)).filter(Boolean),
        description,
      };
    });
  }

  if (provider === "gem") {
    const jobs = await fetchJsonOrThrow<GemJob[]>(
      `https://api.gem.com/job_board/v0/${encodeURIComponent(firstPathSegment)}/job_posts/`,
      company
    );
    return jobs.map((job) => ({
      id: job.id,
      title: job.title,
      url: job.absolute_url,
      department: (job.departments ?? []).map((department) => valueToString(department.name)).filter(Boolean),
      locations: [valueToString(job.location?.name), ...(job.offices ?? []).map((office) => valueToString(office.location?.name))].filter(Boolean),
      description_plain: job.content_plain,
      published_at: job.first_published_at,
    }));
  }

  if (provider === "breezy") {
    const jobs = await fetchJsonOrThrow<BreezyJob[]>(`https://${url.hostname}/json`, company);
    return jobs.map((job) => ({
      id: job.id,
      title: job.name,
      url: job.url,
      department: [valueToString(job.department)].filter(Boolean),
      locations: (job.locations?.length ? job.locations : job.location ? [job.location] : [])
        .map((location) => (location.is_remote ? `Remote, ${valueToString(location.name)}` : valueToString(location.name)))
        .filter(Boolean),
      published_at: job.published_date,
    }));
  }

  if (provider === "amazon") {
    // The careers URL carries the search filters (location, category), so the
    // result is a search, never the whole board.
    if (options.feed) markIncomplete(options.feed, "Amazon fetch is a filtered search");
    const params = new URLSearchParams(url.search);
    params.set("sort", "recent");
    params.set("result_limit", "100");
    const jobs: AmazonJob[] = [];
    for (let offset = 0; offset < 1000; offset += 100) {
      params.set("offset", String(offset));
      const data = await fetchJsonOrThrow<{ hits?: number; jobs?: AmazonJob[] }>(
        `https://www.amazon.jobs/en/search.json?${params.toString()}`,
        company
      );
      jobs.push(...(data.jobs ?? []));
      if (!data.jobs?.length || offset + 100 >= (data.hits ?? 0)) break;
    }
    return jobs.map((job) => ({
      id: job.id_icims ?? job.id,
      title: job.title,
      url: `https://www.amazon.jobs${valueToString(job.job_path)}`,
      department: [valueToString(job.job_category)].filter(Boolean),
      locations: [valueToString(job.normalized_location)].filter(Boolean),
      description: [
        valueToString(job.description),
        `Basic qualifications:\n${valueToString(job.basic_qualifications)}`,
        `Preferred qualifications:\n${valueToString(job.preferred_qualifications)}`,
      ].join("\n\n"),
      published_at: optionalString(job.posted_date) ? new Date(valueToString(job.posted_date)).toISOString() : undefined,
    }));
  }

  return null;
}

/** Workable's list endpoint is a POST paged by an opaque `token`. */
async function fetchWorkableJobs(slug: string, detailFetchLimit: number): Promise<GenericJob[] | null> {
  const endpoint = `https://apply.workable.com/api/v3/accounts/${encodeURIComponent(slug)}/jobs`;
  const results: WorkableJob[] = [];
  let token: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const response = await fetchWithRetry(endpoint, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(token ? { token } : {}),
    });
    if (!response.ok) return page === 0 ? null : results.map((job) => workableToGeneric(slug, job, ""));
    const data = (await response.json()) as { results?: WorkableJob[]; nextPage?: string };
    results.push(...(data.results ?? []));
    token = data.nextPage;
    if (!token || !data.results?.length) break;
  }
  const detailCodes = new Set(
    results.filter((job) => DETAIL_TITLE_PATTERN.test(valueToString(job.title))).slice(0, detailFetchLimit).map((job) => valueToString(job.shortcode))
  );
  return await mapWithConcurrency(results, 3, async (job) => {
    const code = valueToString(job.shortcode);
    const detail = detailCodes.has(code)
      ? await fetchJsonOrNull<{ description?: unknown; requirements?: unknown }>(
          `https://apply.workable.com/api/v2/accounts/${encodeURIComponent(slug)}/jobs/${encodeURIComponent(code)}`
        )
      : null;
    return workableToGeneric(slug, job, [detail?.description, detail?.requirements].map(valueToString).join("\n"));
  });
}

function workableToGeneric(slug: string, job: WorkableJob, description: string): GenericJob {
  const locations = (job.locations?.length ? job.locations : job.location ? [job.location] : [])
    .map((location) => [location.city, location.region, location.country].map(valueToString).filter(Boolean).join(", "))
    .filter(Boolean);
  return {
    id: job.shortcode,
    title: job.title,
    url: `https://apply.workable.com/${slug}/j/${valueToString(job.shortcode)}/`,
    department: Array.isArray(job.department) ? job.department.map(valueToString) : [],
    locations: job.remote ? [...locations.map((location) => `Remote, ${location}`)] : locations,
    description,
    published_at: job.published,
  };
}

type WorkableLocation = { city?: unknown; region?: unknown; country?: unknown };
type WorkableJob = {
  shortcode?: unknown;
  title?: unknown;
  remote?: unknown;
  published?: unknown;
  department?: unknown;
  location?: WorkableLocation;
  locations?: WorkableLocation[];
};

type BambooJob = {
  id?: unknown;
  jobOpeningName?: unknown;
  departmentLabel?: unknown;
  isRemote?: unknown;
  location?: { city?: unknown; state?: unknown };
};
type RipplingJob = {
  id?: unknown;
  name?: unknown;
  url?: unknown;
  department?: { name?: unknown };
  locations?: Array<{ name?: unknown }>;
};
type GemJob = {
  id?: unknown;
  title?: unknown;
  absolute_url?: unknown;
  content_plain?: unknown;
  first_published_at?: unknown;
  location?: { name?: unknown };
  offices?: Array<{ location?: { name?: unknown } }>;
  departments?: Array<{ name?: unknown }>;
};
type BreezyLocation = { name?: unknown; is_remote?: unknown };
type BreezyJob = {
  id?: unknown;
  name?: unknown;
  url?: unknown;
  department?: unknown;
  published_date?: unknown;
  location?: BreezyLocation;
  locations?: BreezyLocation[];
};
type AmazonJob = {
  id?: unknown;
  id_icims?: unknown;
  title?: unknown;
  job_path?: unknown;
  job_category?: unknown;
  normalized_location?: unknown;
  description?: unknown;
  basic_qualifications?: unknown;
  preferred_qualifications?: unknown;
  posted_date?: unknown;
};

async function fetchJsonOrThrow<T>(endpoint: string, company: MonitoredCompany): Promise<T> {
  const response = await fetchWithRetry(endpoint, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0" } });
  if (!response.ok) throw new Error(`${company.company} board request failed: ${response.status}`);
  return (await response.json()) as T;
}

async function fetchJsonOrNull<T>(endpoint: string): Promise<T | null> {
  try {
    const response = await fetchWithRetry(endpoint, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0" } });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

export function detectCustomProvider(careersUrl: string) {
  const host = new URL(careersUrl).hostname.toLowerCase();
  if (host.endsWith(".bamboohr.com")) return "bamboohr";
  if (host === "ats.rippling.com") return "rippling";
  if (host === "jobs.gem.com") return "gem";
  if (host.endsWith(".breezy.hr")) return "breezy";
  if (host === "www.amazon.jobs" || host === "amazon.jobs") return "amazon";
  if (host.endsWith(".recruitee.com")) return "recruitee";
  if (host === "apply.workable.com" || host.endsWith(".workable.com")) return "workable";
  if (host.endsWith(".teamtailor.com")) return "teamtailor";
  if (host.endsWith(".bamboohr.com")) return "bamboohr";
  if (host.includes("icims.com")) return "icims";
  if (host.includes("jobvite.com")) return "jobvite";
  if (host.endsWith(".jobs.personio.de") || host.endsWith(".jobs.personio.com")) return "personio";
  return "generic";
}

export function extractJsonLdJobPostings(html: string): GenericJob[] {
  const results: GenericJob[] = [];
  const scripts = html.matchAll(
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  );
  for (const match of scripts) {
    try {
      collectJobPostingNodes(JSON.parse(match[1]), results);
    } catch {
      // Invalid JSON-LD should not prevent other postings from being read.
    }
  }
  return results;
}

function collectJobPostingNodes(value: unknown, results: GenericJob[]) {
  if (Array.isArray(value)) {
    for (const entry of value) collectJobPostingNodes(entry, results);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  const type = record["@type"];
  if (type === "JobPosting" || (Array.isArray(type) && type.includes("JobPosting"))) {
    results.push(record as GenericJob);
  }
  if (record["@graph"]) collectJobPostingNodes(record["@graph"], results);
}

function normalizeGenericJobs(jobs: GenericJob[], baseUrl: string) {
  return jobs
    .map((job): FetchedJob | null => {
      const title = valueToString(job.title ?? job.name);
      const rawUrl = valueToString(job.url ?? job.careers_url);
      const externalJobId = valueToString(job.id ?? job.shortcode) || externalJobIdFromUrl(rawUrl);
      if (!title || !rawUrl || !externalJobId) return null;
      const url = new URL(rawUrl, baseUrl).toString();
      const description = htmlToText(valueToString(job.description_plain ?? job.description));
      const locations = normalizeGenericLocations(job.jobLocation ?? job.locations ?? job.location);
      const departments = arrayToStrings(job.department);
      const score = scoreJob(title, locations, departments, description);
      return {
        externalJobId,
        title,
        location: locations.join("; ") || "Unspecified",
        locations,
        department: departments[0],
        departments,
        url,
        description: description || undefined,
        descriptionHash: description ? hashText(description) : undefined,
        descriptionSnippet: description.slice(0, DESCRIPTION_SNIPPET_LENGTH) || undefined,
        sourcePostedAt: optionalString(job.datePosted ?? job.published_at ?? job.created_at),
        score: score.score,
        scoreReasons: score.reasons,
        excludedReason: score.excludedReason,
      };
    })
    .filter((job): job is FetchedJob => job !== null);
}

function normalizeGenericLocations(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return uniqueStrings(value.flatMap(normalizeGenericLocations));
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const address = (record.address ?? record) as Record<string, unknown>;
  const parts = [address.addressLocality, address.addressRegion, address.addressCountry]
    .map(valueToString)
    .filter(Boolean);
  return parts.length ? [parts.join(", ")] : [];
}

function extractLikelyJobLinks(html: string, baseUrl: string) {
  const links = Array.from(html.matchAll(/href=["']([^"'#]+)["']/gi), (match) => match[1]);
  return uniqueStrings(
    links
      .filter((link) => /job|career|position|opening|vacan/i.test(link))
      .map((link) => {
        try {
          return new URL(link, baseUrl).toString();
        } catch {
          return "";
        }
      })
      .filter(Boolean)
  );
}

function normalizeGreenhouseSummary(job: GreenhouseJob): FetchedJob | null {
  const externalJobId = valueToString(job.id);
  const title = valueToString(job.title);
  const url = valueToString(job.absolute_url);

  if (!externalJobId || !title || !url) return null;

  const locations = normalizeGreenhouseLocations(job);
  const departments = normalizeGreenhouseDepartments(job);
  const scoreResult = scoreJob(title, locations, departments, "");

  return {
    externalJobId,
    requisitionId: optionalString(job.requisition_id),
    title,
    location: locations[0] ?? "Unspecified",
    locations: locations.length > 0 ? locations : undefined,
    department: departments[0],
    departments: departments.length > 0 ? departments : undefined,
    url,
    sourceUpdatedAt: optionalString(job.updated_at),
    // updated_at moves on every edit; first_published is the original posting.
    sourcePostedAt: optionalString(job.first_published),
    score: scoreResult.score,
    scoreReasons: scoreResult.reasons,
    excludedReason: scoreResult.excludedReason,
  };
}

function normalizeGreenhouseJob(job: GreenhouseJob): FetchedJob | null {
  const externalJobId = valueToString(job.id);
  const title = valueToString(job.title);
  const url = valueToString(job.absolute_url);

  if (!externalJobId || !title || !url) return null;

  const locations = normalizeGreenhouseLocations(job);
  const departments = normalizeGreenhouseDepartments(job);
  const description = htmlToText(valueToString(job.content));
  const scoreResult = scoreJob(title, locations, departments, description);
  const descriptionHash = description ? hashText(description) : undefined;
  const recommendationDescription = shouldKeepRecommendationDescription(
    scoreResult,
    description
  )
    ? description.slice(0, RECOMMENDATION_DESCRIPTION_LENGTH)
    : undefined;

  return {
    externalJobId,
    requisitionId: optionalString(job.requisition_id),
    title,
    location: locations[0] ?? "Unspecified",
    locations: locations.length > 0 ? locations : undefined,
    department: departments[0],
    departments: departments.length > 0 ? departments : undefined,
    url,
    description: recommendationDescription,
    descriptionHash,
    descriptionSnippet: description
      ? description.slice(0, DESCRIPTION_SNIPPET_LENGTH)
      : undefined,
    sourceUpdatedAt: optionalString(job.updated_at),
    // updated_at moves on every edit; first_published is the original posting.
    sourcePostedAt: optionalString(job.first_published),
    score: scoreResult.score,
    scoreReasons: scoreResult.reasons,
    excludedReason: scoreResult.excludedReason,
  };
}

function normalizeLeverSummary(job: LeverJob): FetchedJob | null {
  const externalJobId = valueToString(job.id);
  const title = valueToString(job.text);
  const url = valueToString(job.hostedUrl) || valueToString(job.applyUrl);

  if (!externalJobId || !title || !url) return null;

  const { locations, department, departments } = normalizeLeverCategories(job);
  const scoreResult = scoreJob(title, locations, departments, "");

  return {
    externalJobId,
    title,
    location: locations[0] ?? "Unspecified",
    locations: locations.length > 0 ? locations : undefined,
    department: department || undefined,
    departments: departments.length > 0 ? departments : undefined,
    url,
    sourcePostedAt: epochMsToIso(job.createdAt),
    score: scoreResult.score,
    scoreReasons: scoreResult.reasons,
    excludedReason: scoreResult.excludedReason,
  };
}

function normalizeLeverJob(job: LeverJob): FetchedJob | null {
  const externalJobId = valueToString(job.id);
  const title = valueToString(job.text);
  const url = valueToString(job.hostedUrl) || valueToString(job.applyUrl);

  if (!externalJobId || !title || !url) return null;

  const { locations, department, departments } = normalizeLeverCategories(job);
  const description = buildLeverDescription(job);
  const salaryText = buildLeverSalaryText(job);
  const descriptionForScoring = uniqueStrings([description, salaryText]).join(
    "\n\n"
  );
  const scoreResult = scoreJob(
    title,
    locations,
    departments,
    descriptionForScoring
  );
  const descriptionHash = descriptionForScoring
    ? hashText(descriptionForScoring)
    : undefined;
  const recommendationDescription = shouldKeepRecommendationDescription(
    scoreResult,
    descriptionForScoring
  )
    ? descriptionForScoring.slice(0, RECOMMENDATION_DESCRIPTION_LENGTH)
    : undefined;

  return {
    externalJobId,
    title,
    location: locations[0] ?? "Unspecified",
    locations: locations.length > 0 ? locations : undefined,
    department: department || undefined,
    departments: departments.length > 0 ? departments : undefined,
    url,
    sourcePostedAt: epochMsToIso(job.createdAt),
    description: recommendationDescription,
    descriptionHash,
    descriptionSnippet: descriptionForScoring
      ? descriptionForScoring.slice(0, DESCRIPTION_SNIPPET_LENGTH)
      : undefined,
    score: scoreResult.score,
    scoreReasons: scoreResult.reasons,
    excludedReason: scoreResult.excludedReason,
  };
}

function normalizeAshbyJob(job: AshbyJob): FetchedJob | null {
  const url = valueToString(job.jobUrl) || valueToString(job.applyUrl);
  const externalJobId =
    valueToString(job.id) || externalJobIdFromUrl(url) || hashText(url);
  const title = valueToString(job.title);

  if (!externalJobId || !title || !url) return null;

  const { locations, department, departments } = normalizeAshbyCategories(job);
  const description = buildAshbyDescription(job);
  const compensationText = buildAshbyCompensationText(job.compensation);
  const descriptionForScoring = uniqueStrings([
    description,
    compensationText,
  ]).join("\n\n");
  const scoreResult = scoreJob(
    title,
    locations,
    departments,
    descriptionForScoring
  );
  const descriptionHash = descriptionForScoring
    ? hashText(descriptionForScoring)
    : undefined;
  const recommendationDescription = shouldKeepRecommendationDescription(
    scoreResult,
    descriptionForScoring
  )
    ? descriptionForScoring.slice(0, RECOMMENDATION_DESCRIPTION_LENGTH)
    : undefined;

  return {
    externalJobId,
    title,
    location: locations[0] ?? "Unspecified",
    locations: locations.length > 0 ? locations : undefined,
    department: department || undefined,
    departments: departments.length > 0 ? departments : undefined,
    url,
    description: recommendationDescription,
    descriptionHash,
    descriptionSnippet: descriptionForScoring
      ? descriptionForScoring.slice(0, DESCRIPTION_SNIPPET_LENGTH)
      : undefined,
    sourceUpdatedAt: optionalString(job.publishedAt),
    sourcePostedAt: optionalString(job.publishedAt),
    score: scoreResult.score,
    scoreReasons: scoreResult.reasons,
    excludedReason: scoreResult.excludedReason,
  };
}

function normalizeSmartRecruitersSummary(
  job: SmartRecruitersJob,
  companyIdentifier: string
): FetchedJob | null {
  const externalJobId = valueToString(job.id);
  const title = valueToString(job.name);

  if (!externalJobId || !title) return null;

  const locations = normalizeSmartRecruitersLocations(job);
  const departments = normalizeSmartRecruitersDepartments(job);
  const scoreResult = scoreJob(title, locations, departments, "");

  return {
    externalJobId,
    requisitionId: optionalString(job.refNumber),
    title,
    location: locations[0] ?? "Unspecified",
    locations: locations.length > 0 ? locations : undefined,
    department: departments[0],
    departments: departments.length > 0 ? departments : undefined,
    url: smartRecruitersPublicJobUrl(companyIdentifier, externalJobId, title),
    sourceUpdatedAt: optionalString(job.releasedDate),
    sourcePostedAt: optionalString(job.releasedDate),
    score: scoreResult.score,
    scoreReasons: scoreResult.reasons,
    excludedReason: scoreResult.excludedReason,
  };
}

function normalizeSmartRecruitersJob(
  job: SmartRecruitersJob,
  companyIdentifier: string
): FetchedJob | null {
  const externalJobId = valueToString(job.id);
  const title = valueToString(job.name);

  if (!externalJobId || !title) return null;

  const locations = normalizeSmartRecruitersLocations(job);
  const departments = normalizeSmartRecruitersDepartments(job);
  const description = buildSmartRecruitersDescription(job);
  const scoreResult = scoreJob(title, locations, departments, description);
  const descriptionHash = description ? hashText(description) : undefined;
  const recommendationDescription = shouldKeepRecommendationDescription(
    scoreResult,
    description
  )
    ? description.slice(0, RECOMMENDATION_DESCRIPTION_LENGTH)
    : undefined;

  return {
    externalJobId,
    requisitionId: optionalString(job.refNumber),
    title,
    location: locations[0] ?? "Unspecified",
    locations: locations.length > 0 ? locations : undefined,
    department: departments[0],
    departments: departments.length > 0 ? departments : undefined,
    url:
      valueToString(job.postingUrl) ||
      valueToString(job.applyUrl) ||
      smartRecruitersPublicJobUrl(companyIdentifier, externalJobId, title),
    description: recommendationDescription,
    descriptionHash,
    descriptionSnippet: description
      ? description.slice(0, DESCRIPTION_SNIPPET_LENGTH)
      : undefined,
    sourceUpdatedAt: optionalString(job.releasedDate),
    sourcePostedAt: optionalString(job.releasedDate),
    score: scoreResult.score,
    scoreReasons: scoreResult.reasons,
    excludedReason: scoreResult.excludedReason,
  };
}

function normalizeWorkdaySummary(
  job: WorkdaySummaryJob,
  board: WorkdayBoard
): FetchedJob | null {
  const externalJobId = valueToString(job.externalPath);
  const title = valueToString(job.title);

  if (!externalJobId || !title) return null;

  const locations = normalizeWorkdayLocations(job);
  const departments = normalizeWorkdayDepartments(job);
  const scoreResult = scoreJob(title, locations, departments, "");

  return {
    externalJobId,
    requisitionId: normalizeWorkdayRequisitionId(job.bulletFields),
    title,
    location: locations[0] ?? "Unspecified",
    locations: locations.length > 0 ? locations : undefined,
    department: departments[0],
    departments: departments.length > 0 ? departments : undefined,
    url: workdayPublicJobUrl(board, externalJobId),
    sourcePostedAt: workdayPostedAt(job.postedOn),
    score: scoreResult.score,
    scoreReasons: scoreResult.reasons,
    excludedReason: scoreResult.excludedReason,
  };
}

function normalizeWorkdayJob(
  summaryJob: FetchedJob,
  job: WorkdayDetailJob,
  board: WorkdayBoard
): FetchedJob | null {
  const externalJobId = summaryJob.externalJobId;
  const title = valueToString(job.title) || summaryJob.title;

  if (!externalJobId || !title) return null;

  const locations = normalizeWorkdayLocations(job, summaryJob.locations);
  const departments = normalizeWorkdayDepartments(job);
  const description = buildWorkdayDescription(job);
  const scoreResult = scoreJob(title, locations, departments, description);
  const descriptionHash = description ? hashText(description) : undefined;
  const recommendationDescription = shouldKeepRecommendationDescription(
    scoreResult,
    description
  )
    ? description.slice(0, RECOMMENDATION_DESCRIPTION_LENGTH)
    : undefined;

  return {
    externalJobId,
    requisitionId:
      optionalString(job.jobReqId) ?? summaryJob.requisitionId,
    title,
    location: locations[0] ?? "Unspecified",
    locations: locations.length > 0 ? locations : undefined,
    department: departments[0],
    departments: departments.length > 0 ? departments : undefined,
    url: summaryJob.url || workdayPublicJobUrl(board, externalJobId),
    description: recommendationDescription,
    descriptionHash,
    descriptionSnippet: description
      ? description.slice(0, DESCRIPTION_SNIPPET_LENGTH)
      : undefined,
    sourcePostedAt:
      optionalString(job.startDate) ??
      workdayPostedAt(job.postedOn) ??
      summaryJob.sourcePostedAt,
    score: scoreResult.score,
    scoreReasons: scoreResult.reasons,
    excludedReason: scoreResult.excludedReason,
  };
}

function normalizeGreenhouseLocations(job: GreenhouseJob) {
  return uniqueStrings([
    valueToString(job.location?.name),
    ...(Array.isArray(job.locations)
      ? job.locations.map((location) => valueToString(location.name))
      : []),
  ]);
}

function normalizeGreenhouseDepartments(job: GreenhouseJob) {
  return uniqueStrings(
    Array.isArray(job.departments)
      ? job.departments.map((department) => valueToString(department.name))
      : []
  );
}

function normalizeLeverCategories(job: LeverJob) {
  const categories = job.categories ?? {};
  const workplaceType = valueToString(job.workplaceType);
  const locations = uniqueStrings([
    valueToString(categories.location),
    ...arrayToStrings(categories.allLocations),
    workplaceType === "remote" ? "Remote" : "",
    workplaceType === "hybrid" ? "Hybrid" : "",
  ]);
  const department = valueToString(categories.department);
  const team = valueToString(categories.team);
  const commitment = valueToString(categories.commitment);
  const departments = uniqueStrings([department, team, commitment]);

  return {
    locations,
    department: department || team,
    departments,
  };
}

function normalizeAshbyCategories(job: AshbyJob) {
  const workplaceType = valueToString(job.workplaceType);
  const locations = uniqueStrings([
    valueToString(job.location),
    ...normalizeAshbySecondaryLocations(job.secondaryLocations),
    job.isRemote === true ? "Remote" : "",
    workplaceType === "Remote" ? "Remote" : "",
    workplaceType === "Hybrid" ? "Hybrid" : "",
  ]);
  const department = valueToString(job.department);
  const team = valueToString(job.team);
  const employmentType = valueToString(job.employmentType);
  const departments = uniqueStrings([department, team, employmentType]);

  return {
    locations,
    department: department || team,
    departments,
  };
}

function normalizeSmartRecruitersLocations(job: SmartRecruitersJob) {
  const location = job.location;
  const locationParts = uniqueStrings([
    valueToString(location?.city),
    valueToString(location?.region).toUpperCase(),
    normalizeSmartRecruitersCountry(valueToString(location?.country)),
  ]);
  const locationText =
    valueToString(location?.fullLocation) || locationParts.join(", ");

  return uniqueStrings([
    locationText,
    location?.remote === true ? "Remote" : "",
    location?.hybrid === true ? "Hybrid" : "",
  ]);
}

function normalizeSmartRecruitersDepartments(job: SmartRecruitersJob) {
  return uniqueStrings([
    valueToString(job.department?.label),
    valueToString(job.function?.label),
    valueToString(job.typeOfEmployment?.label),
    valueToString(job.experienceLevel?.label),
    ...normalizeSmartRecruitersCustomFields(job.customField),
  ]);
}

function normalizeWorkdayLocations(
  job: WorkdaySummaryJob | WorkdayDetailJob,
  fallbackLocations: string[] = []
) {
  const remoteType = valueToString(job.remoteType);
  const requisitionLocation =
    "jobRequisitionLocation" in job
      ? valueToString(job.jobRequisitionLocation?.descriptor)
      : "";

  return uniqueStrings([
    valueToString("location" in job ? job.location : undefined),
    valueToString("locationsText" in job ? job.locationsText : undefined),
    requisitionLocation,
    ...fallbackLocations,
    /\bremote\b/i.test(remoteType) ? remoteType : "",
  ]);
}

function normalizeWorkdayDepartments(job: WorkdaySummaryJob | WorkdayDetailJob) {
  return uniqueStrings([
    valueToString("timeType" in job ? job.timeType : undefined),
    valueToString("remoteType" in job ? job.remoteType : undefined),
  ]);
}

function shouldKeepRecommendationDescription(
  scoreResult: JobScoreResult,
  description: string
) {
  return (
    !!description &&
    !scoreResult.excludedReason &&
    scoreResult.score >= RECOMMENDATION_SCORE_THRESHOLD
  );
}

function buildLeverDescription(job: LeverJob) {
  const parts = uniqueStrings([
    valueToString(job.descriptionPlain),
    valueToString(job.openingPlain),
    valueToString(job.descriptionBodyPlain),
    ...leverListsToText(job.lists),
    valueToString(job.additionalPlain),
  ]);

  if (parts.length > 0) {
    return parts.join("\n\n");
  }

  return htmlToText(valueToString(job.description));
}

function buildAshbyDescription(job: AshbyJob) {
  return (
    valueToString(job.descriptionPlain) ||
    htmlToText(valueToString(job.descriptionHtml))
  );
}

function buildSmartRecruitersDescription(job: SmartRecruitersJob) {
  const sectionTexts = Object.values(job.jobAd?.sections ?? {})
    .map((section) =>
      uniqueStrings([
        valueToString(section?.title),
        htmlToText(valueToString(section?.text)),
      ]).join("\n")
    )
    .filter(Boolean);
  const customFields = normalizeSmartRecruitersCustomFields(job.customField);

  return uniqueStrings([...sectionTexts, ...customFields]).join("\n\n");
}

function buildWorkdayDescription(job: WorkdayDetailJob) {
  return uniqueStrings([
    htmlToText(valueToString(job.jobDescription)),
    valueToString(job.remoteType),
    valueToString(job.timeType),
  ]).join("\n\n");
}

function buildAshbyCompensationText(compensation: AshbyCompensation | undefined) {
  if (!compensation) return "";

  return uniqueStrings([
    valueToString(compensation.compensationTierSummary),
    valueToString(compensation.scrapeableCompensationSalarySummary),
    ...arrayToStrings(
      compensation.summaryComponents?.map((component) => component.summary)
    ),
  ]).join("\n");
}

function normalizeAshbySecondaryLocations(
  locations: AshbySecondaryLocation[] | undefined
) {
  if (!Array.isArray(locations)) return [];

  return locations.map((location) => {
    const address = location.address;
    const addressText = uniqueStrings([
      valueToString(address?.addressLocality),
      valueToString(address?.addressRegion),
      valueToString(address?.addressCountry),
    ]).join(", ");

    return valueToString(location.location) || addressText;
  });
}

function normalizeSmartRecruitersCustomFields(
  fields: SmartRecruitersCustomField[] | undefined
) {
  if (!Array.isArray(fields)) return [];

  return fields
    .map((field) => {
      const label = valueToString(field.fieldLabel);
      const value = valueToString(field.valueLabel);
      if (!value || value === "N/A") return "";
      return label ? `${label}: ${value}` : value;
    })
    .filter(Boolean);
}

function normalizeSmartRecruitersCountry(country: string) {
  return country.toLowerCase() === "us" ? "United States" : country;
}

function leverListsToText(lists: LeverList[] | undefined) {
  if (!Array.isArray(lists)) return [];

  return lists
    .map((list) => {
      const heading = valueToString(list.text);
      const content = htmlToText(valueToString(list.content));
      return uniqueStrings([heading, content]).join("\n");
    })
    .filter(Boolean);
}

function buildLeverSalaryText(job: LeverJob) {
  const salaryDescription = valueToString(job.salaryDescriptionPlain);
  const salaryRange = job.salaryRange;
  if (!salaryRange) return salaryDescription;

  const min = valueToString(salaryRange.min);
  const max = valueToString(salaryRange.max);
  const currency = valueToString(salaryRange.currency);
  const interval = valueToString(salaryRange.interval);
  const range =
    min || max
      ? `Salary range: ${currency} ${min || "?"}-${max || "?"} ${interval}`.trim()
      : "";

  return uniqueStrings([salaryDescription, range]).join("\n");
}

function uniqueStrings(values: string[]) {
  return Array.from(new Set(values.filter(Boolean)));
}

function sortDetailCandidates(jobs: FetchedJob[]) {
  return jobs
    .filter((job) => !job.excludedReason)
    .slice()
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
}

function mergeDetailedJob(summaryJob: FetchedJob, detailJob: FetchedJob) {
  return {
    ...summaryJob,
    ...detailJob,
    sourceUpdatedAt: detailJob.sourceUpdatedAt ?? summaryJob.sourceUpdatedAt,
    sourcePostedAt: detailJob.sourcePostedAt ?? summaryJob.sourcePostedAt,
  };
}

function toKnownJobMap(jobs: KnownJobForSync[]) {
  return new Map(jobs.map((job) => [job.externalJobId, job]));
}

function canUseCachedGreenhouseDetail(
  summaryJob: FetchedJob,
  knownJob: KnownJobForSync | undefined
): knownJob is KnownJobForSync {
  return (
    !!knownJob &&
    !!summaryJob.sourceUpdatedAt &&
    summaryJob.sourceUpdatedAt === knownJob.sourceUpdatedAt &&
    !!knownJob.descriptionHash
  );
}

function applyCachedDetail(
  summaryJob: FetchedJob,
  knownJob: KnownJobForSync
): FetchedJob {
  return {
    ...summaryJob,
    descriptionHash: knownJob.descriptionHash,
    descriptionSnippet: knownJob.descriptionSnippet,
    score: knownJob.score,
    scoreReasons: knownJob.scoreReasons,
    excludedReason: knownJob.excludedReason,
    preserveRecommendation: true,
  };
}

function normalizeDetailFetchLimit(value: number | undefined) {
  if (value === undefined) return DEFAULT_DETAIL_FETCH_LIMIT;
  if (!Number.isFinite(value)) return DEFAULT_DETAIL_FETCH_LIMIT;
  return Math.max(0, Math.min(MAX_DETAIL_FETCH_LIMIT, Math.floor(value)));
}

function sanitizeLeverFilters(
  filters: LeverFetchFilters | undefined
): LeverFetchFilters | undefined {
  if (!filters) return undefined;

  const sanitized = {
    department: cleanFilterValues(filters.department),
    team: cleanFilterValues(filters.team),
    location: cleanFilterValues(filters.location),
    commitment: cleanFilterValues(filters.commitment),
  };

  if (
    !sanitized.department &&
    !sanitized.team &&
    !sanitized.location &&
    !sanitized.commitment
  ) {
    return undefined;
  }

  return sanitized;
}

function sanitizeSmartRecruitersFilters(
  filters: SmartRecruitersFetchFilters | undefined
): Required<SmartRecruitersFetchFilters> {
  return {
    query:
      optionalString(filters?.query) ?? DEFAULT_SMARTRECRUITERS_QUERY,
    cities:
      cleanFilterValues(filters?.cities) ?? DEFAULT_SMARTRECRUITERS_CITIES,
    region:
      optionalString(filters?.region) ?? DEFAULT_SMARTRECRUITERS_REGION,
    country:
      optionalString(filters?.country) ?? DEFAULT_SMARTRECRUITERS_COUNTRY,
  };
}

function cleanFilterValues(values: string[] | undefined) {
  if (!Array.isArray(values)) return undefined;

  const cleaned = uniqueStrings(values.map((value) => value.trim())).filter(
    Boolean
  );
  return cleaned.length > 0 ? cleaned : undefined;
}

function appendLeverFilter(
  params: URLSearchParams,
  key: keyof LeverFetchFilters,
  values: string[] | undefined
) {
  for (const value of values ?? []) {
    params.append(key, value);
  }
}

function parseWorkdayBoard(company: MonitoredCompany): WorkdayBoard {
  const fromUrl = parseWorkdayBoardUrl(company.careersUrl);
  const sourceParts = company.sourceCompanyKey.split("/").filter(Boolean);
  const tenant = fromUrl?.tenant || sourceParts[0] || company.sourceCompanyKey;
  const site = fromUrl?.site || company.atsSlug || sourceParts[1];
  const origin = fromUrl?.origin;

  if (!origin || !tenant || !site) {
    throw new Error(
      `Workday board for ${company.company} must include a careers URL with tenant and site`
    );
  }

  const searchText = new URL(company.careersUrl).searchParams.get("q")?.trim() || undefined;
  return { origin, tenant, site, searchText };
}

function parseWorkdayBoardUrl(careersUrl: string) {
  try {
    const parsed = new URL(careersUrl);
    const tenant = parsed.hostname.split(".")[0];
    const pathParts = parsed.pathname.split("/").filter(Boolean);
    const site =
      pathParts.length > 1 && isLocalePathSegment(pathParts[0])
        ? pathParts[1]
        : pathParts[0];

    if (!tenant || !site) return null;

    return {
      origin: parsed.origin,
      tenant,
      site,
    };
  } catch {
    return null;
  }
}

function isLocalePathSegment(value: string) {
  return /^[a-z]{2}-[a-z]{2}$/i.test(value);
}

function normalizeWorkdayExternalPath(externalPath: string) {
  const trimmed = externalPath.trim();
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function normalizeWorkdayRequisitionId(value: unknown) {
  if (Array.isArray(value)) {
    return optionalString(value[0]);
  }

  return optionalString(value);
}

function arrayToStrings(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map(valueToString);
}

function externalJobIdFromUrl(url: string) {
  if (!url) return "";

  try {
    const parsed = new URL(url);
    return parsed.pathname.split("/").filter(Boolean).at(-1) ?? "";
  } catch {
    return url.split("/").filter(Boolean).at(-1) ?? "";
  }
}

function slugifySmartRecruitersTitle(title: string) {
  return title
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isStaleSmartRecruitersPosting(job: SmartRecruitersJob) {
  const releasedAt = Date.parse(valueToString(job.releasedDate));
  if (!Number.isFinite(releasedAt)) return false;
  return Date.now() - releasedAt > SMARTRECRUITERS_MAX_POSTING_AGE_MS;
}

function epochMsToIso(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return new Date(value).toISOString();
}

/**
 * Workday reports age as text ("Posted Today", "Posted 3 Days Ago", "Posted
 * 30+ Days Ago"). Converted to a date at fetch time so it can be ranked; "30+"
 * becomes 30 days, which is already past the freshness window.
 */
export function workdayPostedAt(value: unknown, now = Date.now()) {
  const text = valueToString(value);
  if (!text) return undefined;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text;
  const normalized = text.toLowerCase();
  const days = /\btoday\b/.test(normalized)
    ? 0
    : /\byesterday\b/.test(normalized)
      ? 1
      : Number(/(\d+)\+?\s*days?\s+ago/.exec(normalized)?.[1] ?? Number.NaN);
  if (!Number.isFinite(days)) return undefined;
  return new Date(now - days * 86_400_000).toISOString();
}

function optionalString(value: unknown) {
  const normalized = valueToString(value);
  return normalized || undefined;
}

function valueToString(value: unknown) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  return "";
}

function hashText(value: string) {
  let hash = 5381;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 33) ^ value.charCodeAt(index);
  }
  return (hash >>> 0).toString(16);
}

async function fetchWithRetry(
  input: string | URL | Request,
  init: RequestInit = {},
  attempts = 3
) {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await fetch(input, { ...init, signal: controller.signal });
      if (response.status !== 429 && response.status < 500) return response;
      lastError = new Error(`HTTP ${response.status} ${response.statusText}`);
      if (attempt === attempts - 1) return response;
      // Release the connection before retrying; an unread body leaves it half-used.
      await response.body?.cancel().catch(() => undefined);
      // A missing header is Number(null) = 0, which would retry at once.
      const retryAfter = Number(response.headers.get("retry-after") ?? Number.NaN);
      await delay(retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : 1000 * 2 ** attempt);
    } catch (error) {
      lastError = error;
      if (attempt === attempts - 1) throw error;
      await delay(400 * 2 ** attempt);
    } finally {
      clearTimeout(timeout);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Request failed");
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>
) {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(values[index], index);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, values.length) }, () => worker())
  );
  return results;
}

function delay(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
