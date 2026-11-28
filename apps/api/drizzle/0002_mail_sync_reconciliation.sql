ALTER TABLE "mailbox_accounts" ADD COLUMN "sync_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "orphaned_at" timestamp with time zone;