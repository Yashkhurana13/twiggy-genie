ALTER TABLE "conversations" ADD COLUMN "options" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "known_facts" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "reply_language" text DEFAULT 'english' NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "lock_owner" uuid;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "lock_expires_at" timestamp with time zone;