import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const atsTypes = [
  "greenhouse",
  "lever",
  "ashby",
  "workday",
  "smartrecruiters",
  "custom",
] as const;
export const jobStatuses = [
  "new",
  "seen",
  "dismissed",
  "applied",
  "closed",
] as const;
export const recommendationStatuses = [
  "active",
  "dismissed",
  "applied",
  "closed",
  "stale",
] as const;
export const syncRunStatuses = ["running", "success", "failed", "anomaly", "rate_limited"] as const;
export const trackerSourceStates = ["open", "closed"] as const;
export const trackerUserStates = ["new", "seen", "dismissed", "applied"] as const;
export const trackerOutboxKinds = ["upsert", "closure"] as const;
export const eligibilityStatuses = ["eligible", "ineligible", "unknown"] as const;
export const verificationStates = [
  "unverified",
  "open",
  "closed",
  "blocked",
  "inconclusive",
] as const;
export const verificationResults = ["open", "closed", "blocked", "inconclusive"] as const;
export const verificationMethods = ["complete_feed", "source_flag", "http", "manual"] as const;
export const availabilityStates = ["open", "closed", "unknown"] as const;
export const canonicalUserStates = ["new", "seen", "dismissed", "applied"] as const;
export const duplicateCandidateStatuses = ["pending", "merged", "distinct"] as const;
export const enrichmentStatuses = ["pending", "done", "failed", "skipped"] as const;
export const discoveryFeedKinds = ["simplify", "jobbie"] as const;
export const queueItemStates = [
  "queued",
  "applied",
  "dismissed",
  "deferred",
  "clarification",
  "removed",
] as const;
export const applicationEventTypes = [
  "submitted",
  "screening",
  "interview",
  "offer",
  "rejection",
  "withdrawal",
] as const;

export const monitoredCompanies = sqliteTable(
  "monitored_companies",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    company: text("company").notNull(),
    careersUrl: text("careers_url").notNull(),
    atsType: text("ats_type", { enum: atsTypes }).notNull(),
    sourceCompanyKey: text("source_company_key").notNull(),
    atsSlug: text("ats_slug"),
    priority: integer("priority").notNull(),
    active: integer("active").notNull().default(1),
    lastCheckedAt: integer("last_checked_at"),
    notes: text("notes"),
  },
  (table) => [
    uniqueIndex("monitored_companies_ats_source_unique").on(
      table.atsType,
      table.sourceCompanyKey
    ),
    index("idx_companies_active").on(table.active, table.priority, table.company),
    check(
      "monitored_companies_ats_type_check",
      sql`${table.atsType} IN ('greenhouse', 'lever', 'ashby', 'workday', 'smartrecruiters', 'custom')`
    ),
  ]
);

export const monitoredJobs = sqliteTable(
  "monitored_jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    company: text("company").notNull(),
    companyId: integer("company_id").references(() => monitoredCompanies.id, {
      onDelete: "set null",
    }),
    atsType: text("ats_type", { enum: atsTypes }).notNull(),
    sourceCompanyKey: text("source_company_key").notNull(),
    atsSlug: text("ats_slug"),
    externalJobId: text("external_job_id").notNull(),
    requisitionId: text("requisition_id"),
    title: text("title").notNull(),
    location: text("location").notNull(),
    locationsJson: text("locations_json"),
    department: text("department"),
    departmentsJson: text("departments_json"),
    url: text("url").notNull(),
    descriptionHash: text("description_hash"),
    descriptionSnippet: text("description_snippet"),
    sourceUpdatedAt: text("source_updated_at"),
    sourcePostedAt: text("source_posted_at"),
    firstSeenAt: integer("first_seen_at").notNull(),
    lastSeenAt: integer("last_seen_at").notNull(),
    closedAt: integer("closed_at"),
    score: integer("score").notNull(),
    scoreReasonsJson: text("score_reasons_json").notNull(),
    excludedReason: text("excluded_reason"),
    missingCount: integer("missing_count").notNull().default(0),
    status: text("status", { enum: jobStatuses }).notNull(),
    // Hiring employer, distinct from `company`, which names the source
    // (for discovery rows that is e.g. "Adzuna Discovery").
    employer: text("employer"),
    employerKey: text("employer_key"),
    discoverySource: text("discovery_source"),
    sourceMetadataJson: text("source_metadata_json"),
    seasonsJson: text("seasons_json"),
    roleType: text("role_type"),
    canonicalJobId: integer("canonical_job_id").references(() => canonicalJobs.id, {
      onDelete: "set null",
    }),
    eligibilityStatus: text("eligibility_status", { enum: eligibilityStatuses }),
    eligibilityJson: text("eligibility_json"),
    eligibilityProfileVersion: text("eligibility_profile_version"),
    verificationState: text("verification_state", { enum: verificationStates })
      .notNull()
      .default("unverified"),
    verifiedAt: integer("verified_at"),
    verificationEvidence: text("verification_evidence"),
  },
  (table) => [
    uniqueIndex("monitored_jobs_ats_source_external_unique").on(
      table.atsType,
      table.sourceCompanyKey,
      table.externalJobId
    ),
    index("idx_jobs_canonical").on(table.canonicalJobId),
    index("idx_jobs_last_seen").on(table.lastSeenAt),
    index("idx_jobs_status_score").on(table.status, table.score),
    index("idx_jobs_company_status_seen").on(
      table.companyId,
      table.status,
      table.lastSeenAt
    ),
    check(
      "monitored_jobs_ats_type_check",
      sql`${table.atsType} IN ('greenhouse', 'lever', 'ashby', 'workday', 'smartrecruiters', 'custom')`
    ),
    check(
      "monitored_jobs_status_check",
      sql`${table.status} IN ('new', 'seen', 'dismissed', 'applied', 'closed')`
    ),
  ]
);

export const jobRecommendations = sqliteTable(
  "job_recommendations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    monitoredJobId: integer("monitored_job_id")
      .notNull()
      .unique()
      .references(() => monitoredJobs.id, { onDelete: "cascade" }),
    company: text("company").notNull(),
    companyId: integer("company_id").references(() => monitoredCompanies.id, {
      onDelete: "set null",
    }),
    atsType: text("ats_type", { enum: atsTypes }).notNull(),
    sourceCompanyKey: text("source_company_key").notNull(),
    externalJobId: text("external_job_id").notNull(),
    title: text("title").notNull(),
    location: text("location").notNull(),
    department: text("department"),
    url: text("url").notNull(),
    description: text("description").notNull(),
    descriptionHash: text("description_hash"),
    score: integer("score").notNull(),
    scoreReasonsJson: text("score_reasons_json").notNull(),
    firstRecommendedAt: integer("first_recommended_at").notNull(),
    lastRecommendedAt: integer("last_recommended_at").notNull(),
    notifiedAt: integer("notified_at"),
    status: text("status", { enum: recommendationStatuses }).notNull(),
    canonicalJobId: integer("canonical_job_id").references(() => canonicalJobs.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    uniqueIndex("job_recommendations_canonical_unique").on(table.canonicalJobId),
    index("idx_recommendations_status_score").on(
      table.status,
      table.score,
      table.lastRecommendedAt
    ),
    index("idx_recommendations_last").on(table.lastRecommendedAt),
    index("idx_recommendations_report").on(
      table.status,
      table.notifiedAt,
      table.score,
      table.lastRecommendedAt
    ),
    check(
      "job_recommendations_ats_type_check",
      sql`${table.atsType} IN ('greenhouse', 'lever', 'ashby', 'workday', 'smartrecruiters', 'custom')`
    ),
    check(
      "job_recommendations_status_check",
      sql`${table.status} IN ('active', 'dismissed', 'applied', 'closed', 'stale')`
    ),
  ]
);

export const syncRuns = sqliteTable(
  "sync_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    startedAt: integer("started_at").notNull(),
    finishedAt: integer("finished_at"),
    companyId: integer("company_id").references(() => monitoredCompanies.id, {
      onDelete: "set null",
    }),
    company: text("company").notNull(),
    sourceType: text("source_type").notNull(),
    status: text("status", { enum: syncRunStatuses }).notNull(),
    totalFetched: integer("total_fetched"),
    inserted: integer("inserted"),
    updated: integer("updated"),
    closed: integer("closed"),
    durationMs: integer("duration_ms"),
    error: text("error"),
  },
  (table) => [
    index("idx_sync_runs_started").on(table.startedAt),
    index("idx_sync_runs_company_started").on(table.companyId, table.startedAt),
    index("idx_sync_runs_status_started").on(table.status, table.startedAt),
  ]
);

export const searchProfiles = sqliteTable(
  "search_profiles",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    name: text("name").notNull().unique(),
    enabled: integer("enabled").notNull().default(1),
    priority: integer("priority").notNull().default(2),
    queriesJson: text("queries_json").notNull(),
    locationsJson: text("locations_json").notNull(),
    negativeKeywordsJson: text("negative_keywords_json").notNull(),
    sourceTypesJson: text("source_types_json").notNull(),
    maximumAgeHours: integer("maximum_age_hours").notNull().default(168),
    minimumScore: integer("minimum_score").notNull().default(12),
    remoteOnly: integer("remote_only").notNull().default(0),
  },
  (table) => [index("idx_search_profiles_enabled_priority").on(table.enabled, table.priority)]
);

export const trackerSyncedJobs = sqliteTable(
  "tracker_synced_jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    atsType: text("ats_type", { enum: atsTypes }).notNull(),
    sourceCompanyKey: text("source_company_key").notNull(),
    externalJobId: text("external_job_id").notNull(),
    contentHash: text("content_hash"),
    sourceState: text("source_state", { enum: trackerSourceStates }).notNull(),
    userState: text("user_state", { enum: trackerUserStates }).notNull(),
    lastSyncedAt: integer("last_synced_at").notNull(),
  },
  (table) => [
    uniqueIndex("tracker_synced_jobs_source_unique").on(
      table.atsType,
      table.sourceCompanyKey,
      table.externalJobId
    ),
    check(
      "tracker_synced_jobs_source_state_check",
      sql`${table.sourceState} IN ('open', 'closed')`
    ),
    check(
      "tracker_synced_jobs_user_state_check",
      sql`${table.userState} IN ('new', 'seen', 'dismissed', 'applied')`
    ),
  ]
);

export const trackerSyncOutbox = sqliteTable(
  "tracker_sync_outbox",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    kind: text("kind", { enum: trackerOutboxKinds }).notNull(),
    atsType: text("ats_type", { enum: atsTypes }).notNull(),
    sourceCompanyKey: text("source_company_key").notNull(),
    externalJobId: text("external_job_id").notNull(),
    contentHash: text("content_hash"),
    payloadJson: text("payload_json"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: integer("next_attempt_at").notNull().default(0),
    lastError: text("last_error"),
  },
  (table) => [
    uniqueIndex("tracker_sync_outbox_source_unique").on(
      table.atsType,
      table.sourceCompanyKey,
      table.externalJobId
    ),
    index("idx_tracker_sync_outbox_due").on(table.nextAttemptAt, table.id),
    check(
      "tracker_sync_outbox_kind_check",
      sql`${table.kind} IN ('upsert', 'closure')`
    ),
  ]
);

export const trackerSyncMetadata = sqliteTable("tracker_sync_metadata", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const canonicalJobs = sqliteTable(
  "canonical_jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    employer: text("employer").notNull(),
    employerKey: text("employer_key").notNull(),
    title: text("title").notNull(),
    titleKey: text("title_key").notNull(),
    location: text("location").notNull(),
    locationsJson: text("locations_json"),
    seasonsJson: text("seasons_json"),
    roleType: text("role_type"),
    primarySourceJobId: integer("primary_source_job_id"),
    sourceCount: integer("source_count").notNull().default(1),
    firstSeenAt: integer("first_seen_at").notNull(),
    lastSeenAt: integer("last_seen_at").notNull(),
    sourcePostedAt: text("source_posted_at"),
    deadlineAt: integer("deadline_at"),
    score: integer("score").notNull(),
    scoreReasonsJson: text("score_reasons_json").notNull(),
    excludedReason: text("excluded_reason"),
    eligibilityStatus: text("eligibility_status", { enum: eligibilityStatuses })
      .notNull()
      .default("unknown"),
    eligibilityJson: text("eligibility_json"),
    eligibilityProfileVersion: text("eligibility_profile_version"),
    availability: text("availability", { enum: availabilityStates }).notNull().default("open"),
    closedAt: integer("closed_at"),
    verificationState: text("verification_state", { enum: verificationStates })
      .notNull()
      .default("unverified"),
    verifiedAt: integer("verified_at"),
    verificationEvidence: text("verification_evidence"),
    userState: text("user_state", { enum: canonicalUserStates }).notNull().default("new"),
    userStateUpdatedAt: integer("user_state_updated_at"),
    mergedIntoId: integer("merged_into_id"),
  },
  (table) => [
    index("idx_canonical_employer_title").on(table.employerKey, table.titleKey),
    index("idx_canonical_availability_score").on(table.availability, table.eligibilityStatus, table.score),
    check(
      "canonical_jobs_eligibility_check",
      sql`${table.eligibilityStatus} IN ('eligible', 'ineligible', 'unknown')`
    ),
    check("canonical_jobs_availability_check", sql`${table.availability} IN ('open', 'closed', 'unknown')`),
    check(
      "canonical_jobs_user_state_check",
      sql`${table.userState} IN ('new', 'seen', 'dismissed', 'applied')`
    ),
  ]
);

export const canonicalJobKeys = sqliteTable(
  "canonical_job_keys",
  {
    key: text("key").primaryKey(),
    canonicalJobId: integer("canonical_job_id")
      .notNull()
      .references(() => canonicalJobs.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("idx_canonical_keys_job").on(table.canonicalJobId)]
);

export const jobDuplicateCandidates = sqliteTable(
  "job_duplicate_candidates",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    leftCanonicalJobId: integer("left_canonical_job_id")
      .notNull()
      .references(() => canonicalJobs.id, { onDelete: "cascade" }),
    rightCanonicalJobId: integer("right_canonical_job_id")
      .notNull()
      .references(() => canonicalJobs.id, { onDelete: "cascade" }),
    similarity: integer("similarity").notNull(),
    reasonsJson: text("reasons_json").notNull(),
    status: text("status", { enum: duplicateCandidateStatuses }).notNull().default("pending"),
  },
  (table) => [
    uniqueIndex("job_duplicate_candidates_pair_unique").on(
      table.leftCanonicalJobId,
      table.rightCanonicalJobId
    ),
    index("idx_duplicate_candidates_status").on(table.status),
  ]
);

export const jobVerifications = sqliteTable(
  "job_verifications",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    checkedAt: integer("checked_at").notNull(),
    monitoredJobId: integer("monitored_job_id")
      .notNull()
      .references(() => monitoredJobs.id, { onDelete: "cascade" }),
    canonicalJobId: integer("canonical_job_id").references(() => canonicalJobs.id, {
      onDelete: "set null",
    }),
    method: text("method", { enum: verificationMethods }).notNull(),
    result: text("result", { enum: verificationResults }).notNull(),
    httpStatus: integer("http_status"),
    evidence: text("evidence").notNull(),
  },
  (table) => [
    index("idx_verifications_job_checked").on(table.monitoredJobId, table.checkedAt),
    index("idx_verifications_canonical_checked").on(table.canonicalJobId, table.checkedAt),
  ]
);

export const descriptionEnrichmentQueue = sqliteTable(
  "description_enrichment_queue",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    monitoredJobId: integer("monitored_job_id")
      .notNull()
      .unique()
      .references(() => monitoredJobs.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    status: text("status", { enum: enrichmentStatuses }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: integer("next_attempt_at").notNull().default(0),
    lastError: text("last_error"),
  },
  (table) => [index("idx_enrichment_due").on(table.status, table.nextAttemptAt)]
);

export const discoveryFeeds = sqliteTable(
  "discovery_feeds",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    name: text("name").notNull().unique(),
    kind: text("kind", { enum: discoveryFeedKinds }).notNull(),
    /** HTTPS URL or local file path. */
    location: text("location").notNull(),
    seasonsJson: text("seasons_json").notNull().default("[]"),
    enabled: integer("enabled").notNull().default(1),
    /** Whether the feed lists every open posting (permits closure by absence). */
    completeFeed: integer("complete_feed").notNull().default(0),
    lastSyncedAt: integer("last_synced_at"),
    lastStatus: text("last_status"),
    lastReportJson: text("last_report_json"),
  },
  (table) => [
    check("discovery_feeds_kind_check", sql`${table.kind} IN ('simplify', 'jobbie')`),
  ]
);

export const candidateProfiles = sqliteTable(
  "candidate_profiles",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    version: text("version").notNull(),
    source: text("source").notNull(),
    profileJson: text("profile_json").notNull(),
  },
  (table) => [index("idx_candidate_profiles_version").on(table.version)]
);

export const dailyQueues = sqliteTable(
  "daily_queues",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    queueDate: text("queue_date").notNull(),
    timezone: text("timezone").notNull(),
    profileVersion: text("profile_version").notNull(),
    /** Visible window: roles shown at once. */
    size: integer("size").notNull(),
    /** Daily cap on roles pulled into the queue, including handled ones. */
    target: integer("target"),
  },
  (table) => [
    uniqueIndex("daily_queues_identity_unique").on(
      table.queueDate,
      table.timezone,
      table.profileVersion
    ),
  ]
);

export const dailyQueueItems = sqliteTable(
  "daily_queue_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    queueId: integer("queue_id")
      .notNull()
      .references(() => dailyQueues.id, { onDelete: "cascade" }),
    canonicalJobId: integer("canonical_job_id")
      .notNull()
      .references(() => canonicalJobs.id, { onDelete: "cascade" }),
    rank: integer("rank").notNull(),
    rankScore: integer("rank_score").notNull(),
    componentsJson: text("components_json").notNull(),
    explanation: text("explanation").notNull(),
    state: text("state", { enum: queueItemStates }).notNull().default("queued"),
    stateUpdatedAt: integer("state_updated_at"),
    notifiedAt: integer("notified_at"),
    clarificationNote: text("clarification_note"),
  },
  (table) => [
    uniqueIndex("daily_queue_items_job_unique").on(table.queueId, table.canonicalJobId),
  ]
);

/** Deferrals outlive a single day's queue: the job returns on `until_date`. */
export const jobDeferrals = sqliteTable("job_deferrals", {
  canonicalJobId: integer("canonical_job_id")
    .primaryKey()
    .references(() => canonicalJobs.id, { onDelete: "cascade" }),
  untilDate: text("until_date").notNull(),
  createdAt: integer("created_at").notNull(),
});

/** Why a role was dismissed, when the user said. Ranking learns from these. */
export const jobDismissals = sqliteTable("job_dismissals", {
  canonicalJobId: integer("canonical_job_id")
    .primaryKey()
    .references(() => canonicalJobs.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const applications = sqliteTable(
  "applications",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    canonicalJobId: integer("canonical_job_id")
      .notNull()
      .references(() => canonicalJobs.id, { onDelete: "cascade" }),
    /** Source record the application was attributed to at submission. */
    attributedSourceJobId: integer("attributed_source_job_id").references(() => monitoredJobs.id, {
      onDelete: "set null",
    }),
    discoverySource: text("discovery_source"),
    applicationChannel: text("application_channel"),
    roleCategory: text("role_category"),
    resumeVariantId: text("resume_variant_id"),
    submittedAt: integer("submitted_at"),
  },
  (table) => [uniqueIndex("applications_canonical_unique").on(table.canonicalJobId)]
);

export const applicationEvents = sqliteTable(
  "application_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    applicationId: integer("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    eventType: text("event_type", { enum: applicationEventTypes }).notNull(),
    occurredAt: integer("occurred_at").notNull(),
    source: text("source").notNull(),
    notes: text("notes"),
    /** Idempotency key for events received from an external system. */
    externalId: text("external_id"),
  },
  (table) => [
    index("idx_application_events_app").on(table.applicationId, table.occurredAt),
    uniqueIndex("application_events_external_unique").on(table.source, table.externalId),
  ]
);

/**
 * An outcome read from the mailbox that needs the user's confirmation.
 * Only the sender and subject are kept, never the message body.
 */
export const mailOutcomeSuggestions = sqliteTable(
  "mail_outcome_suggestions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    applicationId: integer("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    occurredAt: integer("occurred_at").notNull(),
    /** The message's Message-ID header: one suggestion per message. */
    messageId: text("message_id").notNull(),
    sender: text("sender").notNull(),
    subject: text("subject").notNull(),
    /** How the message was matched to the application, shown beside it. */
    reason: text("reason").notNull(),
    status: text("status").notNull().default("pending"),
    resolvedAt: integer("resolved_at"),
  },
  (table) => [
    uniqueIndex("mail_outcome_suggestions_message_unique").on(table.messageId),
    index("idx_mail_outcome_suggestions_status").on(table.status),
  ]
);

/**
 * Email asking for action: an assessment to take or an interview to
 * schedule. One row per message; reminders are kept as `reminder` rows so a
 * message is never announced twice.
 */
export const mailAlerts = sqliteTable(
  "mail_alerts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    messageId: text("message_id").notNull(),
    kind: text("kind").notNull(),
    employer: text("employer").notNull(),
    subject: text("subject").notNull(),
    sender: text("sender").notNull(),
    receivedAt: integer("received_at").notNull(),
    deadlineAt: integer("deadline_at"),
    phrase: text("phrase").notNull(),
    applicationId: integer("application_id").references(() => applications.id, { onDelete: "set null" }),
    /** open | done | dismissed | reminder */
    status: text("status").notNull().default("open"),
    resolvedAt: integer("resolved_at"),
  },
  (table) => [
    uniqueIndex("mail_alerts_message_unique").on(table.messageId),
    index("idx_mail_alerts_status").on(table.status, table.receivedAt),
  ]
);

/**
 * An application the mailbox shows but the app has no record of: a receipt
 * ("thanks for applying") or a rejection for a role never logged. One row per
 * employer and role; later mail about the same role updates it. Nothing is
 * logged until the user says so.
 */
export const mailApplicationSuggestions = sqliteTable(
  "mail_application_suggestions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    employer: text("employer").notNull(),
    employerKey: text("employer_key").notNull(),
    /** Empty when no email named the role. */
    title: text("title").notNull().default(""),
    titleKey: text("title_key").notNull().default(""),
    appliedAt: integer("applied_at"),
    rejectedAt: integer("rejected_at"),
    rejectionMessageId: text("rejection_message_id"),
    /** An existing posting for the same employer and role, when one is stored. */
    canonicalJobId: integer("canonical_job_id").references(() => canonicalJobs.id, { onDelete: "set null" }),
    messageIdsJson: text("message_ids_json").notNull().default("[]"),
    subject: text("subject").notNull(),
    sender: text("sender").notNull(),
    /** pending | logged | dismissed */
    status: text("status").notNull().default("pending"),
    applicationId: integer("application_id").references(() => applications.id, { onDelete: "set null" }),
    resolvedAt: integer("resolved_at"),
  },
  (table) => [
    uniqueIndex("mail_application_suggestions_role_unique").on(table.employerKey, table.titleKey),
    index("idx_mail_application_suggestions_status").on(table.status),
  ]
);

export const companySignalSources = ["hn", "form_d"] as const;
export const companySignalStatuses = ["new", "tracked", "dismissed"] as const;

/**
 * Evidence that a company is hiring or about to: a Hacker News "Who is
 * hiring?" post, or an SEC Form D notice of money raised. Leads are these
 * grouped by company; a decision (track, dismiss) applies to the company.
 */
export const companySignals = sqliteTable(
  "company_signals",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    source: text("source", { enum: companySignalSources }).notNull(),
    /** HN comment id or SEC accession number. */
    externalId: text("external_id").notNull(),
    company: text("company").notNull(),
    companyKey: text("company_key").notNull(),
    signalAt: integer("signal_at").notNull(),
    headline: text("headline").notNull(),
    detail: text("detail"),
    location: text("location"),
    local: integer("local").notNull().default(0),
    remote: integer("remote").notNull().default(0),
    entryLevel: integer("entry_level").notNull().default(0),
    url: text("url").notNull(),
    website: text("website"),
    amountRaised: integer("amount_raised"),
    industry: text("industry"),
    status: text("status", { enum: companySignalStatuses }).notNull().default("new"),
    /** HN: the whole post as text, paragraphs kept. */
    body: text("body"),
    /** HN: every link and email in the post, classified ([{ url, kind, label }]). */
    linksJson: text("links_json"),
    /** HN: the thread's month ("December 2026"). */
    thread: text("thread"),
    author: text("author"),
  },
  (table) => [
    uniqueIndex("company_signals_source_external_unique").on(table.source, table.externalId),
    index("idx_company_signals_company").on(table.companyKey),
    index("idx_company_signals_status").on(table.status, table.signalAt),
    check("company_signals_source_check", sql`${table.source} IN ('hn', 'form_d')`),
    check("company_signals_status_check", sql`${table.status} IN ('new', 'tracked', 'dismissed')`),
  ]
);

export const appMetadata = sqliteTable("app_metadata", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export type MonitoredCompanyRow =typeof monitoredCompanies.$inferSelect;
export type MonitoredJobRow = typeof monitoredJobs.$inferSelect;
export type JobRecommendationRow = typeof jobRecommendations.$inferSelect;
export type SyncRunRow = typeof syncRuns.$inferSelect;
export type SearchProfileRow = typeof searchProfiles.$inferSelect;
export type TrackerSyncedJobRow = typeof trackerSyncedJobs.$inferSelect;
export type TrackerSyncOutboxRow = typeof trackerSyncOutbox.$inferSelect;

export const resumeDocumentStatuses = ["extracted", "partial", "needs_ocr", "failed"] as const;
export const reviewStatuses = ["pending", "approved", "rejected"] as const;
export const evidenceKinds = [
  "identity",
  "experience",
  "project",
  "education",
  "skill",
  "accomplishment",
] as const;
export const evidenceReviewStatuses = ["pending", "approved", "rejected", "superseded"] as const;

/** An uploaded resume (or an exported variant re-extracted for checking). */
export const resumeDocuments = sqliteTable(
  "resume_documents",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    filename: text("filename").notNull(),
    kind: text("kind").notNull(),
    sha256: text("sha256").notNull(),
    byteSize: integer("byte_size").notNull(),
    /** Original file, retained unchanged. */
    storagePath: text("storage_path").notNull(),
    role: text("role").notNull().default("source"),
    variantId: integer("variant_id"),
    status: text("status", { enum: resumeDocumentStatuses }).notNull(),
    method: text("method").notNull(),
    error: text("error"),
    qualityJson: text("quality_json").notNull(),
    text: text("text").notNull(),
    linesJson: text("lines_json").notNull(),
    sectionsJson: text("sections_json").notNull(),
    pageCount: integer("page_count"),
    reviewStatus: text("review_status", { enum: reviewStatuses }).notNull().default("pending"),
    reviewedAt: integer("reviewed_at"),
  },
  (table) => [uniqueIndex("resume_documents_hash_role_unique").on(table.sha256, table.role)]
);

/**
 * One version of a fact about the candidate. Edits append a new version under
 * the same `evidence_key`; only approved versions support claims.
 */
export const evidenceRecords = sqliteTable(
  "evidence_records",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    evidenceKey: text("evidence_key").notNull(),
    version: integer("version").notNull(),
    kind: text("kind", { enum: evidenceKinds }).notNull(),
    parentKey: text("parent_key"),
    documentId: integer("document_id").references(() => resumeDocuments.id, { onDelete: "set null" }),
    section: text("section"),
    page: integer("page"),
    lineStart: integer("line_start"),
    /** Verbatim source text. */
    excerpt: text("excerpt").notNull(),
    /** The claim as it may be used on a resume. */
    statement: text("statement").notNull(),
    fieldsJson: text("fields_json").notNull(),
    origin: text("origin").notNull(),
    reviewStatus: text("review_status", { enum: evidenceReviewStatuses }).notNull().default("pending"),
    reviewedAt: integer("reviewed_at"),
  },
  (table) => [
    uniqueIndex("evidence_records_key_version_unique").on(table.evidenceKey, table.version),
    index("idx_evidence_status_kind").on(table.reviewStatus, table.kind),
  ]
);

export const resumeVariants = sqliteTable("resume_variants", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  createdAt: integer("created_at").notNull(),
  canonicalJobId: integer("canonical_job_id").references(() => canonicalJobs.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  contentJson: text("content_json").notNull(),
  /** Frozen copies of every evidence version the variant cites. */
  factsSnapshotJson: text("facts_snapshot_json").notNull(),
  coverageJson: text("coverage_json").notNull(),
  validationJson: text("validation_json").notNull(),
  exportPath: text("export_path"),
  exportCheckJson: text("export_check_json"),
  exportedAt: integer("exported_at"),
});

export const contactSourceKinds = ["posting", "team_page", "user"] as const;
export const contactRelevances = ["recruiter", "hiring_manager", "team_member", "recruiting_inbox", "other"] as const;
export const contactConfidences = ["confirmed", "uncertain"] as const;
export const outreachThreadStatuses = ["drafting", "sent", "replied", "closed"] as const;
export const outreachMessageStatuses = ["draft", "sent", "superseded"] as const;
export const outreachEventTypes = ["sent", "follow_up_sent", "reply", "no_response", "closed"] as const;

/**
 * A person or inbox at an employer. Every contact keeps where it was found
 * (`source_url` + verbatim `source_excerpt`) and when that was last checked.
 */
export const contacts = sqliteTable(
  "contacts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    employer: text("employer").notNull(),
    employerKey: text("employer_key").notNull(),
    /** The role the contact was first found on; null for employer-level contacts. */
    canonicalJobId: integer("canonical_job_id").references(() => canonicalJobs.id, { onDelete: "set null" }),
    dedupeKey: text("dedupe_key").notNull(),
    name: text("name"),
    title: text("title"),
    email: text("email"),
    profileUrl: text("profile_url"),
    relevance: text("relevance", { enum: contactRelevances }).notNull(),
    sourceKind: text("source_kind", { enum: contactSourceKinds }).notNull(),
    sourceUrl: text("source_url"),
    sourceExcerpt: text("source_excerpt").notNull(),
    verifiedAt: integer("verified_at").notNull(),
    confidence: text("confidence", { enum: contactConfidences }).notNull(),
    matchNote: text("match_note"),
    archivedAt: integer("archived_at"),
  },
  (table) => [
    uniqueIndex("contacts_dedupe_unique").on(table.employerKey, table.dedupeKey),
    index("idx_contacts_job").on(table.canonicalJobId),
  ]
);

/** Every place a contact was seen; a contact named in a posting is confirmed for that role. */
export const contactSources = sqliteTable(
  "contact_sources",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    canonicalJobId: integer("canonical_job_id").references(() => canonicalJobs.id, { onDelete: "set null" }),
    sourceKind: text("source_kind", { enum: contactSourceKinds }).notNull(),
    sourceUrl: text("source_url"),
    excerpt: text("excerpt").notNull(),
    seenAt: integer("seen_at").notNull(),
  },
  (table) => [
    uniqueIndex("contact_sources_unique").on(table.contactId, table.sourceKind, table.sourceUrl, table.canonicalJobId),
    index("idx_contact_sources_job").on(table.canonicalJobId),
  ]
);

/** One conversation with one contact about one role. */
export const outreachThreads = sqliteTable(
  "outreach_threads",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    canonicalJobId: integer("canonical_job_id").references(() => canonicalJobs.id, { onDelete: "set null" }),
    applicationId: integer("application_id").references(() => applications.id, { onDelete: "set null" }),
    status: text("status", { enum: outreachThreadStatuses }).notNull().default("drafting"),
    followUpAt: integer("follow_up_at"),
    lastSentAt: integer("last_sent_at"),
    repliedAt: integer("replied_at"),
  },
  (table) => [
    uniqueIndex("outreach_threads_contact_job_unique").on(table.contactId, table.canonicalJobId),
    index("idx_outreach_threads_follow_up").on(table.status, table.followUpAt),
  ]
);

/** Draft history: every edit or regeneration appends a version. */
export const outreachMessages = sqliteTable(
  "outreach_messages",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    threadId: integer("thread_id")
      .notNull()
      .references(() => outreachThreads.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    purpose: text("purpose").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    claimsJson: text("claims_json").notNull(),
    validationJson: text("validation_json").notNull(),
    origin: text("origin").notNull(),
    status: text("status", { enum: outreachMessageStatuses }).notNull().default("draft"),
    sentAt: integer("sent_at"),
  },
  (table) => [uniqueIndex("outreach_messages_thread_version_unique").on(table.threadId, table.version)]
);

export const outreachEvents = sqliteTable(
  "outreach_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    threadId: integer("thread_id")
      .notNull()
      .references(() => outreachThreads.id, { onDelete: "cascade" }),
    messageId: integer("message_id").references(() => outreachMessages.id, { onDelete: "set null" }),
    eventType: text("event_type", { enum: outreachEventTypes }).notNull(),
    occurredAt: integer("occurred_at").notNull(),
    notes: text("notes"),
  },
  (table) => [index("idx_outreach_events_thread").on(table.threadId, table.occurredAt)]
);
