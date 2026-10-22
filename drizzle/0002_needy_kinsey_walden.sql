PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_job_recommendations` (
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
	CONSTRAINT "job_recommendations_ats_type_check" CHECK("__new_job_recommendations"."ats_type" IN ('greenhouse', 'lever', 'ashby', 'workday', 'smartrecruiters', 'custom')),
	CONSTRAINT "job_recommendations_status_check" CHECK("__new_job_recommendations"."status" IN ('active', 'dismissed', 'applied', 'closed', 'stale'))
);
--> statement-breakpoint
INSERT INTO `__new_job_recommendations`("id", "created_at", "updated_at", "monitored_job_id", "company", "company_id", "ats_type", "source_company_key", "external_job_id", "title", "location", "department", "url", "description", "description_hash", "score", "score_reasons_json", "first_recommended_at", "last_recommended_at", "notified_at", "status") SELECT "id", "created_at", "updated_at", "monitored_job_id", "company", "company_id", "ats_type", "source_company_key", "external_job_id", "title", "location", "department", "url", "description", "description_hash", "score", "score_reasons_json", "first_recommended_at", "last_recommended_at", "notified_at", "status" FROM `job_recommendations`;--> statement-breakpoint
DROP TABLE `job_recommendations`;--> statement-breakpoint
ALTER TABLE `__new_job_recommendations` RENAME TO `job_recommendations`;--> statement-breakpoint
CREATE UNIQUE INDEX `job_recommendations_monitored_job_id_unique` ON `job_recommendations` (`monitored_job_id`);--> statement-breakpoint
CREATE INDEX `idx_recommendations_status_score` ON `job_recommendations` (`status`,`score`,`last_recommended_at`);--> statement-breakpoint
CREATE INDEX `idx_recommendations_last` ON `job_recommendations` (`last_recommended_at`);--> statement-breakpoint
CREATE INDEX `idx_recommendations_report` ON `job_recommendations` (`status`,`notified_at`,`score`,`last_recommended_at`);--> statement-breakpoint
CREATE TABLE `__new_monitored_companies` (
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
	CONSTRAINT "monitored_companies_ats_type_check" CHECK("__new_monitored_companies"."ats_type" IN ('greenhouse', 'lever', 'ashby', 'workday', 'smartrecruiters', 'custom'))
);
--> statement-breakpoint
INSERT INTO `__new_monitored_companies`("id", "created_at", "updated_at", "company", "careers_url", "ats_type", "source_company_key", "ats_slug", "priority", "active", "last_checked_at", "notes") SELECT "id", "created_at", "updated_at", "company", "careers_url", "ats_type", "source_company_key", "ats_slug", "priority", "active", "last_checked_at", "notes" FROM `monitored_companies`;--> statement-breakpoint
DROP TABLE `monitored_companies`;--> statement-breakpoint
ALTER TABLE `__new_monitored_companies` RENAME TO `monitored_companies`;--> statement-breakpoint
CREATE UNIQUE INDEX `monitored_companies_ats_source_unique` ON `monitored_companies` (`ats_type`,`source_company_key`);--> statement-breakpoint
CREATE INDEX `idx_companies_active` ON `monitored_companies` (`active`,`priority`,`company`);--> statement-breakpoint
CREATE TABLE `__new_monitored_jobs` (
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
	CONSTRAINT "monitored_jobs_ats_type_check" CHECK("__new_monitored_jobs"."ats_type" IN ('greenhouse', 'lever', 'ashby', 'workday', 'smartrecruiters', 'custom')),
	CONSTRAINT "monitored_jobs_status_check" CHECK("__new_monitored_jobs"."status" IN ('new', 'seen', 'dismissed', 'applied', 'closed'))
);
--> statement-breakpoint
INSERT INTO `__new_monitored_jobs`("id", "created_at", "updated_at", "company", "company_id", "ats_type", "source_company_key", "ats_slug", "external_job_id", "requisition_id", "title", "location", "locations_json", "department", "departments_json", "url", "description_hash", "description_snippet", "source_updated_at", "source_posted_at", "first_seen_at", "last_seen_at", "closed_at", "score", "score_reasons_json", "excluded_reason", "status") SELECT "id", "created_at", "updated_at", "company", "company_id", "ats_type", "source_company_key", "ats_slug", "external_job_id", "requisition_id", "title", "location", "locations_json", "department", "departments_json", "url", "description_hash", "description_snippet", "source_updated_at", "source_posted_at", "first_seen_at", "last_seen_at", "closed_at", "score", "score_reasons_json", "excluded_reason", "status" FROM `monitored_jobs`;--> statement-breakpoint
DROP TABLE `monitored_jobs`;--> statement-breakpoint
ALTER TABLE `__new_monitored_jobs` RENAME TO `monitored_jobs`;--> statement-breakpoint
CREATE UNIQUE INDEX `monitored_jobs_ats_source_external_unique` ON `monitored_jobs` (`ats_type`,`source_company_key`,`external_job_id`);--> statement-breakpoint
CREATE INDEX `idx_jobs_last_seen` ON `monitored_jobs` (`last_seen_at`);--> statement-breakpoint
CREATE INDEX `idx_jobs_status_score` ON `monitored_jobs` (`status`,`score`);--> statement-breakpoint
CREATE INDEX `idx_jobs_company_status_seen` ON `monitored_jobs` (`company_id`,`status`,`last_seen_at`);--> statement-breakpoint
PRAGMA foreign_keys=ON;
