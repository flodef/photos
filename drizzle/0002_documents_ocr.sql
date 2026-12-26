-- documents source for scanned paper documents + cached OCR text.
-- idempotent on purpose: the indexer applies the same statements at startup,
-- so production self-migrates even where drizzle-kit migrate is not run.
ALTER TYPE "media_source" ADD VALUE IF NOT EXISTS 'documents';
ALTER TABLE "media" ADD COLUMN IF NOT EXISTS "ocr_text" text;
