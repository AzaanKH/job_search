CREATE TABLE `mail_alerts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`message_id` text NOT NULL,
	`kind` text NOT NULL,
	`employer` text NOT NULL,
	`subject` text NOT NULL,
	`sender` text NOT NULL,
	`received_at` integer NOT NULL,
	`deadline_at` integer,
	`phrase` text NOT NULL,
	`application_id` integer,
	`status` text DEFAULT 'open' NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mail_alerts_message_unique` ON `mail_alerts` (`message_id`);--> statement-breakpoint
CREATE INDEX `idx_mail_alerts_status` ON `mail_alerts` (`status`,`received_at`);