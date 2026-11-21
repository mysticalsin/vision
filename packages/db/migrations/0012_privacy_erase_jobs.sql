-- One erase job per address hash. The row is the resume point: R2 keys captured before
-- redaction, the viewer count, and how many runs have started. The completion audit is not
-- this row. Local only. Not applied remotely.
CREATE TABLE `privacy_erase_jobs` (
  `email_sha256` text PRIMARY KEY NOT NULL,
  `status` text NOT NULL,
  `r2_keys` text NOT NULL,
  `viewers` integer NOT NULL,
  `attempts` integer NOT NULL,
  `started_at` integer NOT NULL,
  `completed_at` integer,
  CONSTRAINT `privacy_erase_jobs_status_check` CHECK (`status` IN ('open', 'complete'))
);
