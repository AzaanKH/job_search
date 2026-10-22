CREATE TABLE `contact_sources` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`contact_id` integer NOT NULL,
	`canonical_job_id` integer,
	`source_kind` text NOT NULL,
	`source_url` text,
	`excerpt` text NOT NULL,
	`seen_at` integer NOT NULL,
	FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`canonical_job_id`) REFERENCES `canonical_jobs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `contact_sources_unique` ON `contact_sources` (`contact_id`,`source_kind`,`source_url`,`canonical_job_id`);--> statement-breakpoint
CREATE INDEX `idx_contact_sources_job` ON `contact_sources` (`canonical_job_id`);--> statement-breakpoint
CREATE TABLE `contacts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`employer` text NOT NULL,
	`employer_key` text NOT NULL,
	`canonical_job_id` integer,
	`dedupe_key` text NOT NULL,
	`name` text,
	`title` text,
	`email` text,
	`profile_url` text,
	`relevance` text NOT NULL,
	`source_kind` text NOT NULL,
	`source_url` text,
	`source_excerpt` text NOT NULL,
	`verified_at` integer NOT NULL,
	`confidence` text NOT NULL,
	`match_note` text,
	`archived_at` integer,
	FOREIGN KEY (`canonical_job_id`) REFERENCES `canonical_jobs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `contacts_dedupe_unique` ON `contacts` (`employer_key`,`dedupe_key`);--> statement-breakpoint
CREATE INDEX `idx_contacts_job` ON `contacts` (`canonical_job_id`);--> statement-breakpoint
CREATE TABLE `outreach_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`thread_id` integer NOT NULL,
	`message_id` integer,
	`event_type` text NOT NULL,
	`occurred_at` integer NOT NULL,
	`notes` text,
	FOREIGN KEY (`thread_id`) REFERENCES `outreach_threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `outreach_messages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_outreach_events_thread` ON `outreach_events` (`thread_id`,`occurred_at`);--> statement-breakpoint
CREATE TABLE `outreach_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`thread_id` integer NOT NULL,
	`version` integer NOT NULL,
	`purpose` text NOT NULL,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	`claims_json` text NOT NULL,
	`validation_json` text NOT NULL,
	`origin` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`sent_at` integer,
	FOREIGN KEY (`thread_id`) REFERENCES `outreach_threads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `outreach_messages_thread_version_unique` ON `outreach_messages` (`thread_id`,`version`);--> statement-breakpoint
CREATE TABLE `outreach_threads` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`contact_id` integer NOT NULL,
	`canonical_job_id` integer,
	`application_id` integer,
	`status` text DEFAULT 'drafting' NOT NULL,
	`follow_up_at` integer,
	`last_sent_at` integer,
	`replied_at` integer,
	FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`canonical_job_id`) REFERENCES `canonical_jobs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `outreach_threads_contact_job_unique` ON `outreach_threads` (`contact_id`,`canonical_job_id`);--> statement-breakpoint
CREATE INDEX `idx_outreach_threads_follow_up` ON `outreach_threads` (`status`,`follow_up_at`);--> statement-breakpoint
ALTER TABLE `application_events` ADD `external_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `application_events_external_unique` ON `application_events` (`source`,`external_id`);