CREATE TABLE `availability_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`department_code` text NOT NULL,
	`start_date` integer NOT NULL,
	`end_date` integer NOT NULL,
	`deadline_date` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_availability_requests_department` ON `availability_requests` (`department_code`);