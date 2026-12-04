CREATE TABLE `mail_application_suggestions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`employer` text NOT NULL,
	`employer_key` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`title_key` text DEFAULT '' NOT NULL,
	`applied_at` integer,
	`rejected_at` integer,
	`rejection_message_id` text,
	`canonical_job_id` integer,
	`message_ids_json` text DEFAULT '[]' NOT NULL,
	`subject` text NOT NULL,
	`sender` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`application_id` integer,
	`resolved_at` integer,
	FOREIGN KEY (`canonical_job_id`) REFERENCES `canonical_jobs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mail_application_suggestions_role_unique` ON `mail_application_suggestions` (`employer_key`,`title_key`);--> statement-breakpoint
CREATE INDEX `idx_mail_application_suggestions_status` ON `mail_application_suggestions` (`status`);