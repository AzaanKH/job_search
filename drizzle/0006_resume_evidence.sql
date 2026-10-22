CREATE TABLE `evidence_records` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`evidence_key` text NOT NULL,
	`version` integer NOT NULL,
	`kind` text NOT NULL,
	`parent_key` text,
	`document_id` integer,
	`section` text,
	`page` integer,
	`line_start` integer,
	`excerpt` text NOT NULL,
	`statement` text NOT NULL,
	`fields_json` text NOT NULL,
	`origin` text NOT NULL,
	`review_status` text DEFAULT 'pending' NOT NULL,
	`reviewed_at` integer,
	FOREIGN KEY (`document_id`) REFERENCES `resume_documents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `evidence_records_key_version_unique` ON `evidence_records` (`evidence_key`,`version`);--> statement-breakpoint
CREATE INDEX `idx_evidence_status_kind` ON `evidence_records` (`review_status`,`kind`);--> statement-breakpoint
CREATE TABLE `resume_documents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`filename` text NOT NULL,
	`kind` text NOT NULL,
	`sha256` text NOT NULL,
	`byte_size` integer NOT NULL,
	`storage_path` text NOT NULL,
	`role` text DEFAULT 'source' NOT NULL,
	`variant_id` integer,
	`status` text NOT NULL,
	`method` text NOT NULL,
	`error` text,
	`quality_json` text NOT NULL,
	`text` text NOT NULL,
	`lines_json` text NOT NULL,
	`sections_json` text NOT NULL,
	`page_count` integer,
	`review_status` text DEFAULT 'pending' NOT NULL,
	`reviewed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `resume_documents_hash_role_unique` ON `resume_documents` (`sha256`,`role`);--> statement-breakpoint
CREATE TABLE `resume_variants` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`canonical_job_id` integer,
	`name` text NOT NULL,
	`content_json` text NOT NULL,
	`facts_snapshot_json` text NOT NULL,
	`coverage_json` text NOT NULL,
	`validation_json` text NOT NULL,
	`export_path` text,
	`export_check_json` text,
	`exported_at` integer,
	FOREIGN KEY (`canonical_job_id`) REFERENCES `canonical_jobs`(`id`) ON UPDATE no action ON DELETE set null
);
