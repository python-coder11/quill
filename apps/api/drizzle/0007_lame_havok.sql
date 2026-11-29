CREATE TABLE "push_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"sealed_token" text NOT NULL,
	"environment" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_devices_user_id_fingerprint_environment_unique" UNIQUE("user_id","fingerprint","environment")
);
--> statement-breakpoint
ALTER TABLE "folder_messages" ADD COLUMN "native_sync_epoch" uuid;--> statement-breakpoint
ALTER TABLE "mailbox_accounts" ADD COLUMN "provider_cursors" jsonb;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "native_id" text;--> statement-breakpoint
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_mailbox_id_native_id_unique" UNIQUE("mailbox_id","native_id");