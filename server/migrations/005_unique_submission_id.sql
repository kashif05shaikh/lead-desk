-- The enquiry form sends a stable submission_id per form, but nothing stopped
-- a double-tap (or retry) from inserting the same submission twice.
-- First remove existing duplicates, keeping the earliest lead per
-- submission_id (and deleting the duplicates' notes first for the FK).
DELETE FROM notes
WHERE lead_id IN (
  SELECT id FROM leads
  WHERE submission_id IS NOT NULL
    AND id NOT IN (SELECT MIN(id) FROM leads WHERE submission_id IS NOT NULL GROUP BY submission_id)
);
DELETE FROM leads
WHERE submission_id IS NOT NULL
  AND id NOT IN (SELECT MIN(id) FROM leads WHERE submission_id IS NOT NULL GROUP BY submission_id);

-- Then make duplicates impossible. SQLite unique indexes allow multiple
-- NULLs, so leads without a submission_id are unaffected.
CREATE UNIQUE INDEX idx_leads_submission_id ON leads (submission_id);
