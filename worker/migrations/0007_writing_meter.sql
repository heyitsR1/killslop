-- 2026-12-10: a one-row-a-day meter for the writing check's daily budget.
--
--   npx wrangler d1 execute killslop --remote --file=migrations/0007_writing_meter.sql
--
-- Additive only. Fresh databases get this from schema.sql and must not run it.
--
-- The budget used to be COUNT(*) over the last day of texts, which reads one
-- row per model call already made: up to WRITING_BUDGET_PER_DAY rows on every
-- request, and every request once the budget was spent. This reads one.
-- Keyed by UTC day ('YYYY-MM-DD'), so the budget resets at 00:00 UTC.

CREATE TABLE IF NOT EXISTS writing_meter (
  day    TEXT PRIMARY KEY,
  calls  INTEGER NOT NULL
);
