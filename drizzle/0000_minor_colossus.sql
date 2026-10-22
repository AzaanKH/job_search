CREATE TABLE IF NOT EXISTS `job_recommendations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`monitored_job_id` integer NOT NULL,
	`company` text NOT NULL,
	`company_id` integer,
	`ats_type` text NOT NULL,
	`source_company_key` text NOT NULL,
	`external_job_id` text NOT NULL,
	`title` text NOT NULL,
	`location` text NOT NULL,
	`department` text,
	`url` text NOT NULL,
	`description` text NOT NULL,
	`description_hash` text,
	`score` integer NOT NULL,
	`score_reasons_json` text NOT NULL,
	`first_recommended_at` integer NOT NULL,
	`last_recommended_at` integer NOT NULL,
	`notified_at` integer,
	`status` text NOT NULL,
	FOREIGN KEY (`monitored_job_id`) REFERENCES `monitored_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`company_id`) REFERENCES `monitored_companies`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "job_recommendations_ats_type_check" CHECK("job_recommendations"."ats_type" IN ('greenhouse', 'lever', 'ashby', 'custom')),
	CONSTRAINT "job_recommendations_status_check" CHECK("job_recommendations"."status" IN ('active', 'dismissed', 'applied', 'closed', 'stale'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `job_recommendations_monitored_job_id_unique` ON `job_recommendations` (`monitored_job_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_recommendations_status_score` ON `job_recommendations` (`status`,`score`,`last_recommended_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_recommendations_last` ON `job_recommendations` (`last_recommended_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_recommendations_report` ON `job_recommendations` (`status`,`notified_at`,`score`,`last_recommended_at`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `monitored_companies` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`company` text NOT NULL,
	`careers_url` text NOT NULL,
	`ats_type` text NOT NULL,
	`source_company_key` text NOT NULL,
	`ats_slug` text,
	`priority` integer NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`last_checked_at` integer,
	`notes` text,
	CONSTRAINT "monitored_companies_ats_type_check" CHECK("monitored_companies"."ats_type" IN ('greenhouse', 'lever', 'ashby', 'custom'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `monitored_companies_ats_source_unique` ON `monitored_companies` (`ats_type`,`source_company_key`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_companies_active` ON `monitored_companies` (`active`,`priority`,`company`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `monitored_jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`company` text NOT NULL,
	`company_id` integer,
	`ats_type` text NOT NULL,
	`source_company_key` text NOT NULL,
	`ats_slug` text,
	`external_job_id` text NOT NULL,
	`requisition_id` text,
	`title` text NOT NULL,
	`location` text NOT NULL,
	`locations_json` text,
	`department` text,
	`departments_json` text,
	`url` text NOT NULL,
	`description_hash` text,
	`description_snippet` text,
	`source_updated_at` text,
	`source_posted_at` text,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`closed_at` integer,
	`score` integer NOT NULL,
	`score_reasons_json` text NOT NULL,
	`excluded_reason` text,
	`status` text NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `monitored_companies`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "monitored_jobs_ats_type_check" CHECK("monitored_jobs"."ats_type" IN ('greenhouse', 'lever', 'ashby', 'custom')),
	CONSTRAINT "monitored_jobs_status_check" CHECK("monitored_jobs"."status" IN ('new', 'seen', 'dismissed', 'applied', 'closed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `monitored_jobs_ats_source_external_unique` ON `monitored_jobs` (`ats_type`,`source_company_key`,`external_job_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_jobs_last_seen` ON `monitored_jobs` (`last_seen_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_jobs_status_score` ON `monitored_jobs` (`status`,`score`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_jobs_company_status_seen` ON `monitored_jobs` (`company_id`,`status`,`last_seen_at`);
