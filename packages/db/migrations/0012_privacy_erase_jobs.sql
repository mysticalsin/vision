-- One erase job per tenant and address hash. The row is the resume point: R2 keys captured
-- before redaction, the viewer count, who started it, and how many runs have started.
-- The completion audit is not this row. The filename stays 0012 until merge, when it is
-- renumbered to max(main)+1. Local only. Not applied remotely.
CREATE TABLE `privacy_erase_jobs` (
  `tenant_id` text NOT NULL,
  `actor_id` text NOT NULL,
  `email_sha256` text NOT NULL,
  `status` text NOT NULL,
  `r2_keys` text NOT NULL,
  `vector_ids` text NOT NULL,
  `viewers` integer NOT NULL,
  `attempts` integer NOT NULL,
  `started_at` integer NOT NULL,
  `completed_at` integer,
  PRIMARY KEY (`tenant_id`, `email_sha256`),
  CONSTRAINT `privacy_erase_jobs_status_check` CHECK (`status` IN ('open', 'complete'))
);
