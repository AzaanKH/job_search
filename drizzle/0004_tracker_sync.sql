CREATE TABLE `tracker_sync_metadata` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `tracker_sync_outbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`kind` text NOT NULL,
	`ats_type` text NOT NULL,
	`source_company_key` text NOT NULL,
	`external_job_id` text NOT NULL,
	`content_hash` text,
	`payload_json` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	CONSTRAINT "tracker_sync_outbox_kind_check" CHECK("tracker_sync_outbox"."kind" IN ('upsert', 'closure'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tracker_sync_outbox_source_unique` ON `tracker_sync_outbox` (`ats_type`,`source_company_key`,`external_job_id`);--> statement-breakpoint
CREATE INDEX `idx_tracker_sync_outbox_due` ON `tracker_sync_outbox` (`next_attempt_at`,`id`);--> statement-breakpoint
CREATE TABLE `tracker_synced_jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ats_type` text NOT NULL,
	`source_company_key` text NOT NULL,
	`external_job_id` text NOT NULL,
	`content_hash` text,
	`source_state` text NOT NULL,
	`user_state` text NOT NULL,
	`last_synced_at` integer NOT NULL,
	CONSTRAINT "tracker_synced_jobs_source_state_check" CHECK("tracker_synced_jobs"."source_state" IN ('open', 'closed')),
	CONSTRAINT "tracker_synced_jobs_user_state_check" CHECK("tracker_synced_jobs"."user_state" IN ('new', 'seen', 'dismissed', 'applied'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tracker_synced_jobs_source_unique` ON `tracker_synced_jobs` (`ats_type`,`source_company_key`,`external_job_id`);