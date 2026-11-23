# Contract: Consent race (F-RT-2, not built)

Name: `recordEvent.does_not_store_after_withdrawal_commit`.

This test is not added to the suite. Pull request 7 owns the files.

Setup: a viewer with a current Allow receipt, and one stored play from that period. After Allow has been read and before the event insert commits, commit a withdrawal with a later decision time.

Action: record a play whose time is after the withdrawal.

Expected: no new `view_events` row and no increase in `view_stats`. The earlier play is still there.

On main, `POST .../events` reads consent and then `recordEvent` inserts with no consent predicate. The test fails there. On pull request 7, `recordEvent` re-reads the receipt and returns when it is not Allow, then inserts in a later batch, so the gap is only between that read and the batch.
