-- Migration 003 added `content` but backfilled with the condition inverted
-- (WHERE content IS NOT NULL), so existing notes were never copied and the
-- app, which reads `content`, showed every note as empty. 003 has already
-- run in production and must not be edited, so backfill here instead.
UPDATE notes SET content = body WHERE content IS NULL;
