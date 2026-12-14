ALTER TABLE `notifications` ADD `type` text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE `notifications` ADD `replace_key` text;--> statement-breakpoint
ALTER TABLE `notifications` ADD `expires_at` integer;--> statement-breakpoint
CREATE INDEX `idx_notifications_user_replace_key` ON `notifications` (`user_id`,`replace_key`);--> statement-breakpoint
UPDATE `notifications` SET `type` = 'shift-publication' WHERE substr(`event_key`, 1, 21) = 'shift-publication:v1:';--> statement-breakpoint
UPDATE `notifications` SET `type` = 'availability-request-reminder' WHERE substr(`event_key`, 1, 24) = 'availability-request:v1:';
