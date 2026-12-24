CREATE TABLE "order_stream_leases" (
  "id" uuid PRIMARY KEY NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "order_stream_leases_user_expiry_idx" ON "order_stream_leases" ("user_id", "expires_at");
