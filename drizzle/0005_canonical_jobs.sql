CREATE TABLE `app_metadata` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `application_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`application_id` integer NOT NULL,
	`event_type` text NOT NULL,
	`occurred_at` integer NOT NULL,
	`source` text NOT NULL,
	`notes` text,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_application_events_app` ON `application_events` (`application_id`,`occurred_at`);--> statement-breakpoint
CREATE TABLE `applications` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`canonical_job_id` integer NOT NULL,
	`attributed_source_job_id` integer,
	`discovery_source` text,
	`application_channel` text,
	`role_category` text,
	`resume_variant_id` text,
	`submitted_at` integer,
	FOREIGN KEY (`canonical_job_id`) REFERENCES `canonical_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`attributed_source_job_id`) REFERENCES `monitored_jobs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `applications_canonical_unique` ON `applications` (`canonical_job_id`);--> statement-breakpoint
CREATE TABLE `candidate_profiles` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`version` text NOT NULL,
	`source` text NOT NULL,
	`profile_json` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_candidate_profiles_version` ON `candidate_profiles` (`version`);--> statement-breakpoint
CREATE TABLE `canonical_job_keys` (
	`key` text PRIMARY KEY NOT NULL,
	`canonical_job_id` integer NOT NULL,
	`kind` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`canonical_job_id`) REFERENCES `canonical_jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_canonical_keys_job` ON `canonical_job_keys` (`canonical_job_id`);--> statement-breakpoint
CREATE TABLE `canonical_jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`employer` text NOT NULL,
	`employer_key` text NOT NULL,
	`title` text NOT NULL,
	`title_key` text NOT NULL,
	`location` text NOT NULL,
	`locations_json` text,
	`seasons_json` text,
	`role_type` text,
	`primary_source_job_id` integer,
	`source_count` integer DEFAULT 1 NOT NULL,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`source_posted_at` text,
	`deadline_at` integer,
	`score` integer NOT NULL,
	`score_reasons_json` text NOT NULL,
	`excluded_reason` text,
	`eligibility_status` text DEFAULT 'unknown' NOT NULL,
	`eligibility_json` text,
	`eligibility_profile_version` text,
	`availability` text DEFAULT 'open' NOT NULL,
	`closed_at` integer,
	`verification_state` text DEFAULT 'unverified' NOT NULL,
	`verified_at` integer,
	`verification_evidence` text,
	`user_state` text DEFAULT 'new' NOT NULL,
	`user_state_updated_at` integer,
	`merged_into_id` integer,
	CONSTRAINT "canonical_jobs_eligibility_check" CHECK("canonical_jobs"."eligibility_status" IN ('eligible', 'ineligible', 'unknown')),
	CONSTRAINT "canonical_jobs_availability_check" CHECK("canonical_jobs"."availability" IN ('open', 'closed', 'unknown')),
	CONSTRAINT "canonical_jobs_user_state_check" CHECK("canonical_jobs"."user_state" IN ('new', 'seen', 'dismissed', 'applied'))
);
--> statement-breakpoint
CREATE INDEX `idx_canonical_employer_title` ON `canonical_jobs` (`employer_key`,`title_key`);--> statement-breakpoint
CREATE INDEX `idx_canonical_availability_score` ON `canonical_jobs` (`availability`,`eligibility_status`,`score`);--> statement-breakpoint
CREATE TABLE `daily_queue_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`queue_id` integer NOT NULL,
	`canonical_job_id` integer NOT NULL,
	`rank` integer NOT NULL,
	`rank_score` integer NOT NULL,
	`components_json` text NOT NULL,
	`explanation` text NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`state_updated_at` integer,
	`notified_at` integer,
	`clarification_note` text,
	FOREIGN KEY (`queue_id`) REFERENCES `daily_queues`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`canonical_job_id`) REFERENCES `canonical_jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `daily_queue_items_job_unique` ON `daily_queue_items` (`queue_id`,`canonical_job_id`);--> statement-breakpoint
CREATE TABLE `daily_queues` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`queue_date` text NOT NULL,
	`timezone` text NOT NULL,
	`profile_version` text NOT NULL,
	`size` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `daily_queues_identity_unique` ON `daily_queues` (`queue_date`,`timezone`,`profile_version`);--> statement-breakpoint
CREATE TABLE `description_enrichment_queue` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`monitored_job_id` integer NOT NULL,
	`url` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	FOREIGN KEY (`monitored_job_id`) REFERENCES `monitored_jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `description_enrichment_queue_monitored_job_id_unique` ON `description_enrichment_queue` (`monitored_job_id`);--> statement-breakpoint
CREATE INDEX `idx_enrichment_due` ON `description_enrichment_queue` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE TABLE `discovery_feeds` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`location` text NOT NULL,
	`seasons_json` text DEFAULT '[]' NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`complete_feed` integer DEFAULT 0 NOT NULL,
	`last_synced_at` integer,
	`last_status` text,
	`last_report_json` text,
	CONSTRAINT "discovery_feeds_kind_check" CHECK("discovery_feeds"."kind" IN ('simplify', 'jobbie'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `discovery_feeds_name_unique` ON `discovery_feeds` (`name`);--> statement-breakpoint
CREATE TABLE `job_deferrals` (
	`canonical_job_id` integer PRIMARY KEY NOT NULL,
	`until_date` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`canonical_job_id`) REFERENCES `canonical_jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `job_duplicate_candidates` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`left_canonical_job_id` integer NOT NULL,
	`right_canonical_job_id` integer NOT NULL,
	`similarity` integer NOT NULL,
	`reasons_json` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	FOREIGN KEY (`left_canonical_job_id`) REFERENCES `canonical_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`right_canonical_job_id`) REFERENCES `canonical_jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `job_duplicate_candidates_pair_unique` ON `job_duplicate_candidates` (`left_canonical_job_id`,`right_canonical_job_id`);--> statement-breakpoint
CREATE INDEX `idx_duplicate_candidates_status` ON `job_duplicate_candidates` (`status`);--> statement-breakpoint
CREATE TABLE `job_verifications` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`checked_at` integer NOT NULL,
	`monitored_job_id` integer NOT NULL,
	`canonical_job_id` integer,
	`method` text NOT NULL,
	`result` text NOT NULL,
	`http_status` integer,
	`evidence` text NOT NULL,
	FOREIGN KEY (`monitored_job_id`) REFERENCES `monitored_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`canonical_job_id`) REFERENCES `canonical_jobs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_verifications_job_checked` ON `job_verifications` (`monitored_job_id`,`checked_at`);--> statement-breakpoint
CREATE INDEX `idx_verifications_canonical_checked` ON `job_verifications` (`canonical_job_id`,`checked_at`);--> statement-breakpoint
ALTER TABLE `job_recommendations` ADD `canonical_job_id` integer REFERENCES canonical_jobs(id);--> statement-breakpoint
CREATE UNIQUE INDEX `job_recommendations_canonical_unique` ON `job_recommendations` (`canonical_job_id`);--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `employer` text;--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `employer_key` text;--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `discovery_source` text;--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `source_metadata_json` text;--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `seasons_json` text;--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `role_type` text;--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `canonical_job_id` integer REFERENCES canonical_jobs(id);--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `eligibility_status` text;--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `eligibility_json` text;--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `eligibility_profile_version` text;--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `verification_state` text DEFAULT 'unverified' NOT NULL;--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `verified_at` integer;--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `verification_evidence` text;--> statement-breakpoint
CREATE INDEX `idx_jobs_canonical` ON `monitored_jobs` (`canonical_job_id`);