# Done when: Retention run audit and declined tracking

**Risk**: high. Retention and deletion. Tony, t1399u.

**TEST COMMAND**:

```bash
npm test -w @vision/api -- test/privacy.test.ts test/admin-privacy-security.test.ts test/worker.test.ts && npm test -w @vision/web -- test/privacy-security.test.tsx src/routes/screening-detail.test.tsx && npm test -w @vision/core -- src/retention.test.ts
```

- [x] A successful run writes one audit row. The counts match the rows removed. Two buyers still leave one row.
- [x] The row's metadata is only `startedAt`, `endedAt`, `outcome`, and `counts`. It has no buyer body, address, or id.
- [x] A delete that throws still writes one row. The outcome is the error class, not the message.
- [x] The scheduled handler returns the same work it passes to `waitUntil`, so the event stays open until that row is written.
- [x] With no recorded run, the retention panel states the daily job at 00:00 BRT (03:00 UTC) and says no run is recorded yet. The panel does not say "automated".
- [x] With a recorded run, the panel shows that run's start, end, outcome, and counts.
- [x] A buyer who declined tracking is labelled "Declined tracking". The figure cells are not dashes.
- [x] Desktop and 375 px screenshots of the empty notice, the recorded notice, and the declined row are in the pull request. The 375 px page does not scroll sideways.
