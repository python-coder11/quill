CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"message_id" uuid NOT NULL,
	"part_key" text NOT NULL,
	"filename" text,
	"media_type" text NOT NULL,
	"size" bigint,
	"content_id" text,
	"storage_key" text,
	CONSTRAINT "attachments_message_id_part_key_unique" UNIQUE("message_id","part_key")
);
--> statement-breakpoint
CREATE TABLE "folder_messages" (
	"mailbox_id" uuid NOT NULL,
	"folder_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"remote_key" text NOT NULL,
	"seen" boolean DEFAULT false NOT NULL,
	"flags" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	CONSTRAINT "folder_messages_folder_id_remote_key_pk" PRIMARY KEY("folder_id","remote_key")
);
--> statement-breakpoint
CREATE TABLE "folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"remote_key" text NOT NULL,
	"name" text NOT NULL,
	"role" text,
	"uid_validity" bigint,
	"last_uid" bigint,
	"highest_mod_seq" bigint,
	CONSTRAINT "folders_mailbox_id_remote_key_unique" UNIQUE("mailbox_id","remote_key"),
	CONSTRAINT "folders_mailbox_id_id_unique" UNIQUE("mailbox_id","id")
);
--> statement-breakpoint
CREATE TABLE "mailbox_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"email" text NOT NULL,
	"provider" text NOT NULL,
	"encrypted_credentials" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mailbox_accounts_user_id_provider_email_unique" UNIQUE("user_id","provider","email")
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"message_id" text,
	"in_reply_to" text,
	"references" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"sender" text NOT NULL,
	"recipients" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"body_text" text DEFAULT '' NOT NULL,
	"sanitized_html" text,
	"received_at" timestamp with time zone NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, subject || ' ' || body_text)) STORED,
	"embedding" vector(1536),
	CONSTRAINT "messages_mailbox_id_id_unique" UNIQUE("mailbox_id","id")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"latest_message_at" timestamp with time zone NOT NULL,
	CONSTRAINT "threads_mailbox_id_id_unique" UNIQUE("mailbox_id","id")
);
--> statement-breakpoint
CREATE TABLE "user_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_email_lowercase" CHECK ("users"."email" = lower("users"."email"))
);
--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_messages" ADD CONSTRAINT "folder_messages_mailbox_id_folder_id_folders_mailbox_id_id_fk" FOREIGN KEY ("mailbox_id","folder_id") REFERENCES "public"."folders"("mailbox_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_messages" ADD CONSTRAINT "folder_messages_mailbox_id_message_id_messages_mailbox_id_id_fk" FOREIGN KEY ("mailbox_id","message_id") REFERENCES "public"."messages"("mailbox_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_mailbox_id_mailbox_accounts_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_accounts" ADD CONSTRAINT "mailbox_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_mailbox_id_mailbox_accounts_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_mailbox_id_thread_id_threads_mailbox_id_id_fk" FOREIGN KEY ("mailbox_id","thread_id") REFERENCES "public"."threads"("mailbox_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_mailbox_id_mailbox_accounts_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "folder_messages_message_idx" ON "folder_messages" USING btree ("mailbox_id","message_id");--> statement-breakpoint
CREATE INDEX "messages_thread_received_idx" ON "messages" USING btree ("thread_id","received_at");--> statement-breakpoint
CREATE INDEX "messages_mailbox_message_id_idx" ON "messages" USING btree ("mailbox_id","message_id");--> statement-breakpoint
CREATE INDEX "messages_search_idx" ON "messages" USING gin ("search");--> statement-breakpoint
CREATE INDEX "messages_embedding_idx" ON "messages" USING hnsw ("embedding" vector_cosine_ops) WHERE "messages"."embedding" is not null;--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_expiry_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "threads_mailbox_latest_idx" ON "threads" USING btree ("mailbox_id","latest_message_at" DESC NULLS LAST);