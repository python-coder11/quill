CREATE TYPE "public"."mailbox_sync_status" AS ENUM('queued', 'syncing', 'ready', 'error');--> statement-breakpoint
CREATE TABLE "trusted_image_senders" (
	"user_id" uuid NOT NULL,
	"sender" text NOT NULL,
	CONSTRAINT "trusted_image_senders_user_id_sender_pk" PRIMARY KEY("user_id","sender")
);
--> statement-breakpoint
ALTER TABLE "mailbox_accounts" ALTER COLUMN "encrypted_credentials" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox_accounts" ADD COLUMN "sync_status" "mailbox_sync_status" DEFAULT 'queued' NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox_accounts" ADD COLUMN "sync_folder" text;--> statement-breakpoint
ALTER TABLE "mailbox_accounts" ADD COLUMN "sync_processed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox_accounts" ADD COLUMN "sync_total" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox_accounts" ADD COLUMN "last_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mailbox_accounts" ADD COLUMN "last_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "content_key" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "sender_address" text;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "normalized_subject" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "trusted_image_senders" ADD CONSTRAINT "trusted_image_senders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "folder_messages_visible_idx" ON "folder_messages" USING btree ("folder_id","message_id");--> statement-breakpoint
CREATE INDEX "mailbox_provider_attempt_idx" ON "mailbox_accounts" USING btree ("provider","last_attempt_at");--> statement-breakpoint
CREATE INDEX "messages_reply_idx" ON "messages" USING btree ("mailbox_id","in_reply_to");--> statement-breakpoint
CREATE INDEX "messages_references_idx" ON "messages" USING gin ("references");--> statement-breakpoint
CREATE INDEX "threads_mailbox_subject_idx" ON "threads" USING btree ("mailbox_id","normalized_subject","latest_message_at");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_mailbox_id_content_key_unique" UNIQUE("mailbox_id","content_key");