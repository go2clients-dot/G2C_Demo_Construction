CREATE TABLE IF NOT EXISTS `client_portal_permissions` (
  `client_id` text NOT NULL,
  `permission_key` text NOT NULL CHECK (`permission_key` IN ('project_approval','stage_approval','document_drawing_approval','project_details','project_progress','stage_progress','gallery_images','documents_drawings','financial_summary','payment_history','outstanding_payments','project_timeline','view_payment_requests','stage_redo_request','request_document_changes','download_documents','make_payments_submit_proof')),
  `enabled` integer DEFAULT 1 NOT NULL CHECK (`enabled` IN (0,1)),
  `changed_by` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (`client_id`,`permission_key`),
  FOREIGN KEY (`client_id`) REFERENCES `clients`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`changed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `client_portal_permissions_client_idx` ON `client_portal_permissions` (`client_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `project_client_permission_overrides` (
  `project_id` text NOT NULL,
  `client_id` text NOT NULL,
  `permission_key` text NOT NULL CHECK (`permission_key` IN ('project_approval','stage_approval','document_drawing_approval','project_details','project_progress','stage_progress','gallery_images','documents_drawings','financial_summary','payment_history','outstanding_payments','project_timeline','view_payment_requests','stage_redo_request','request_document_changes','download_documents','make_payments_submit_proof')),
  `enabled` integer NOT NULL CHECK (`enabled` IN (0,1)),
  `changed_by` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (`project_id`,`client_id`,`permission_key`),
  FOREIGN KEY (`project_id`,`client_id`) REFERENCES `project_clients`(`project_id`,`client_id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`changed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_client_permission_overrides_client_idx` ON `project_client_permission_overrides` (`client_id`);
--> statement-breakpoint
WITH permission_keys(permission_key) AS (VALUES
  ('project_approval'),('stage_approval'),('document_drawing_approval'),('project_details'),('project_progress'),
  ('stage_progress'),('gallery_images'),('documents_drawings'),('financial_summary'),('payment_history'),
  ('outstanding_payments'),('project_timeline'),('view_payment_requests'),('stage_redo_request'),
  ('request_document_changes'),('download_documents'),('make_payments_submit_proof')
)
INSERT OR IGNORE INTO `client_portal_permissions` (`client_id`,`permission_key`,`enabled`)
SELECT c.id, p.permission_key, 1 FROM clients c CROSS JOIN permission_keys p;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `client_portal_permissions_after_client_insert`
AFTER INSERT ON `clients`
BEGIN
  INSERT OR IGNORE INTO `client_portal_permissions` (`client_id`,`permission_key`,`enabled`) VALUES
    (NEW.id,'project_approval',1),(NEW.id,'stage_approval',1),(NEW.id,'document_drawing_approval',1),
    (NEW.id,'project_details',1),(NEW.id,'project_progress',1),(NEW.id,'stage_progress',1),(NEW.id,'gallery_images',1),
    (NEW.id,'documents_drawings',1),(NEW.id,'financial_summary',1),(NEW.id,'payment_history',1),(NEW.id,'outstanding_payments',1),
    (NEW.id,'project_timeline',1),(NEW.id,'view_payment_requests',1),(NEW.id,'stage_redo_request',1),
    (NEW.id,'request_document_changes',1),(NEW.id,'download_documents',1),(NEW.id,'make_payments_submit_proof',1);
END;
