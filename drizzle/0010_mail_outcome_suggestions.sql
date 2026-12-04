CREATE TABLE `mail_outcome_suggestions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`application_id` integer NOT NULL,
	`event_type` text NOT NULL,
	`occurred_at` integer NOT NULL,
	`message_id` text NOT NULL,
	`sender` text NOT NULL,
	`subject` text NOT NULL,
	`reason` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mail_outcome_suggestions_message_unique` ON `mail_outcome_suggestions` (`message_id`);--> statement-breakpoint
CREATE INDEX `idx_mail_outcome_suggestions_status` ON `mail_outcome_suggestions` (`status`);