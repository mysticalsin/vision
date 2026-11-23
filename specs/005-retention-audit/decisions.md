# Decision log: retention run audit

The area is the daily purge, the retention notice, and the declined-tracking row. Comments that only restate code were not added.

## Fixes

- Record the run in `audit_log` through `recordAudit`.
  - A new table would be migration `0014`. `0011` is on main. `0012` and `0013` are reserved. The audit table already stores an action, a time, and a small JSON document.
- The core module decides the document. The database module inserts it.
  - `packages/core` does not import D1. `runRetention` calls a store method. `createRetentionStore` calls `recordAudit`.
- The document is an allowlist.
  - `startedAt`, `endedAt`, `outcome`, `counts`. The outcome is `ok` or an error class name. The database message is not stored. A reader that finds any other shape does not show it as a run, and it does not copy extra keys to the page.
- Buyer delete counts come back from the statements that already run.
  - `purgeBuyerConcern` returned 0. The audit would then report a purge that did not happen. Each delete's change count is the number of rows that statement removed. No extra count query.
- The notice sentence lives next to `BUYER_RETENTION_MS`.
  - The API route and the page were each holding "Not automated yet". Two copies of a false sentence. One constant.
- The declined label replaces the dashes in the figure cells and is also on the buyer, so a 375 px window does not have to scroll sideways to read it.

## Kept special cases

- The purge hard stop stays 899. The audit insert is the statement after that, so a full day is 900. The constitution now says at most 900.
- A skipped or overdue buyer purge still fails the run. The outcome class is `Error`, because that path throws `Error` and there is no database exception to name.
- Knowledge items stay until an administrator deletes them. This slice does not add them to the purge.

## Not done

Nothing in this slice adds a cron, a table, or a per-buyer audit row.
