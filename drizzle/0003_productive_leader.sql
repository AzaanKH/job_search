CREATE TABLE `search_profiles` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`name` text NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`priority` integer DEFAULT 2 NOT NULL,
	`queries_json` text NOT NULL,
	`locations_json` text NOT NULL,
	`negative_keywords_json` text NOT NULL,
	`source_types_json` text NOT NULL,
	`maximum_age_hours` integer DEFAULT 168 NOT NULL,
	`minimum_score` integer DEFAULT 12 NOT NULL,
	`remote_only` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `search_profiles_name_unique` ON `search_profiles` (`name`);--> statement-breakpoint
CREATE INDEX `idx_search_profiles_enabled_priority` ON `search_profiles` (`enabled`,`priority`);--> statement-breakpoint
CREATE TABLE `sync_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`company_id` integer,
	`company` text NOT NULL,
	`source_type` text NOT NULL,
	`status` text NOT NULL,
	`total_fetched` integer,
	`inserted` integer,
	`updated` integer,
	`closed` integer,
	`duration_ms` integer,
	`error` text,
	FOREIGN KEY (`company_id`) REFERENCES `monitored_companies`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_sync_runs_started` ON `sync_runs` (`started_at`);--> statement-breakpoint
CREATE INDEX `idx_sync_runs_company_started` ON `sync_runs` (`company_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `idx_sync_runs_status_started` ON `sync_runs` (`status`,`started_at`);--> statement-breakpoint
ALTER TABLE `monitored_jobs` ADD `missing_count` integer DEFAULT 0 NOT NULL;