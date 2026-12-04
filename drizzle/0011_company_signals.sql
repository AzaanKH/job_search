CREATE TABLE `company_signals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`source` text NOT NULL,
	`external_id` text NOT NULL,
	`company` text NOT NULL,
	`company_key` text NOT NULL,
	`signal_at` integer NOT NULL,
	`headline` text NOT NULL,
	`detail` text,
	`location` text,
	`local` integer DEFAULT 0 NOT NULL,
	`remote` integer DEFAULT 0 NOT NULL,
	`entry_level` integer DEFAULT 0 NOT NULL,
	`url` text NOT NULL,
	`website` text,
	`amount_raised` integer,
	`industry` text,
	`status` text DEFAULT 'new' NOT NULL,
	CONSTRAINT "company_signals_source_check" CHECK("company_signals"."source" IN ('hn', 'form_d')),
	CONSTRAINT "company_signals_status_check" CHECK("company_signals"."status" IN ('new', 'tracked', 'dismissed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `company_signals_source_external_unique` ON `company_signals` (`source`,`external_id`);--> statement-breakpoint
CREATE INDEX `idx_company_signals_company` ON `company_signals` (`company_key`);--> statement-breakpoint
CREATE INDEX `idx_company_signals_status` ON `company_signals` (`status`,`signal_at`);