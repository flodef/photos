-- manual move buttons: origin tracking + move request queue.
-- idempotent: the indexer applies the same statements at startup.
ALTER TABLE "media" ADD COLUMN IF NOT EXISTS "moved_from" text;
CREATE TABLE IF NOT EXISTS "move_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "media_id" uuid NOT NULL REFERENCES "media"("id") ON DELETE cascade,
  "direction" text NOT NULL,
  "requested_at" timestamp with time zone DEFAULT now() NOT NULL,
  "processed_at" timestamp with time zone,
  "error" text
);
