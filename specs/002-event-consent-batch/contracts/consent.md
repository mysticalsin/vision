# Contract: Record a watch-analytics choice

**Endpoint**: `POST /api/public/s/:token/consent`

**Caller**: The verified viewer of that screening. Watching and questions do not depend on the choice.

**Body**: `{ "analytics": boolean, "policyVersion": string }`

**Success**: `200` and `{ "analytics": boolean, "policyVersion": string }` echoing the posted choice. The shape does not change.

## Rules

1. `policyVersion` must be the current wording (`viewer-analytics-v1`). Anything else is refused before a row is written. Unchanged.
2. **Allow** (`analytics: true`):
   - Counts toward 30 posts for that viewer per hour. Over the budget, the response is `429` with `error.code = rate_limited` and `Retry-After: 3600`. No row is written.
   - When it is under the budget and the latest choice is not already this allow, one new choice record is appended. Watch history is not deleted.
   - When the latest choice is already this allow, the response is still `200` and no row is written.
3. **Denial** (`analytics: false`), including a withdrawal after an allow:
   - Does not count toward the allow budget and is not refused by it.
   - When the latest choice is not already this denial, one new choice record is appended, one `viewer.watch_erasure` audit row is inserted, and that viewer's watch events and per-video totals on that screening are deleted. Those three statements commit together. The choice record is first, then the audit row, then the deletes. The audit row's actor id, target id, and `viewerIdHash` are the SHA-256 hex of the viewer id. Metadata also has `viewEvents` and `viewStats`, the counts deleted. `created_at` is the time of this request. The row has no email and no raw viewer id.
   - If the audit insert fails, the choice record and the deletes are rolled back with it. The response is the server error. A later denial of the same choice is not treated as a repeat.
   - When the latest choice is already this denial, the response is still `200`, no choice row is written, nothing is deleted, and no second audit row is written.
4. After a stored denial, `POST /events` for that viewer still answers `204` and stores nothing. Another viewer's events and totals on the same screening are unchanged. Questions already stored for the denying viewer remain.

## Out of scope

This contract does not change `POST /events`'s request body, the playback grant, or the admin privacy export and erase endpoints.
