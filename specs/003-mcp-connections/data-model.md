# Data model: MCP Connections

**Date**: 2026-11-18
**Migration**: `packages/db/migrations/0006_mcp_connections.sql` (present; applied by Wrangler from the SQL file, and listed in `packages/db/migrations/meta/_journal.json`)

Conventions match `packages/db/src/schema.ts:40-42`: text ULID primary keys, integer epoch milliseconds, booleans as 0/1, JSON as text, no SQL defaults for time or ids.

Privacy and consent do not gain tables. `viewer_consents`, `settings`, `allowed_domains`, and `audit_log` stay as they are.

## mcp_connections

| Column                | Type         | Notes                                                                                                                 |
| --------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------- |
| id                    | text pk      | ULID                                                                                                                  |
| name                  | text         | Required, 1–80 characters, unique                                                                                     |
| description           | text         | Required, 1–280 characters. The card uses it as the only descriptive line                                             |
| server_type           | text         | `outline`, `http`, or `other`. A label, not a behaviour switch in the MVP                                             |
| server_url            | text         | Absolute https URL, no userinfo, origin must match an allowlist row                                                   |
| auth_method           | text         | `token` only                                                                                                          |
| status                | text         | One of the five states in the plan                                                                                    |
| active                | integer      | 1 when not disabled. Kept in step with status by the reducer, not edited alone                                        |
| permission            | text         | `read_only` only                                                                                                      |
| client_facing_allowed | integer      | Always 0                                                                                                              |
| data_sources          | text JSON    | Array of the vocabulary below. Default `[]`                                                                           |
| allowed_uses          | text JSON    | Array of the vocabulary below. Labels only. Default `[]`                                                              |
| responsible_user_id   | text         | FK `users.id`, must be an admin at save time                                                                          |
| credential_ciphertext | text null    | Sealed token. Null when no credential                                                                                 |
| credential_set_at     | integer null |                                                                                                                       |
| credential_set_by     | text null    | FK `users.id`                                                                                                         |
| last_success_at       | integer null | Last `test_succeeded`                                                                                                 |
| last_request_at       | integer null | Last test attempt, success or failure                                                                                 |
| last_error_class      | text null    | Short class: `unauthenticated`, `permission`, `timeout`, `unreachable`, `bad_response`, `off_allowlist`. Never a body |
| tools                 | text JSON    | Names from the last successful test. `[]` until the first success. A failed retest leaves them                        |
| created_at            | integer      |                                                                                                                       |
| created_by            | text         | FK `users.id`                                                                                                         |
| updated_at            | integer      |                                                                                                                       |
| updated_by            | text         |                                                                                                                       |

Index: `status`, `responsible_user_id`.

### Data-source vocabulary

`sales_knowledge`, `client_references`, `case_studies`, `recruitment`, `internal_processes`, `project_records`, `marketing`, `confidential_customer`.

### Allowed-use vocabulary

`meeting_prep`, `live_assistance`, `post_meeting`, `knowledge_ingestion`, `client_facing`, `recruitment`, `analytics`.

`client_facing` is reserved for a later release. The MVP form does not offer it, and the API rejects it, so it is not stored. `client_facing_allowed` stays 0. The card says "Client-facing: not available".

## mcp_allowlist

| Column     | Type    | Notes                                                           |
| ---------- | ------- | --------------------------------------------------------------- |
| origin     | text pk | `https://host` or `https://host:port`, lowercased host, no path |
| created_at | integer |                                                                 |
| created_by | text    | FK `users.id`                                                   |

Empty after migration. No seed.

## mcp_test_results

| Column        | Type      | Notes                                  |
| ------------- | --------- | -------------------------------------- |
| id            | text pk   |                                        |
| connection_id | text      | FK, cascade delete                     |
| actor_id      | text      | FK `users.id`                          |
| started_at    | integer   |                                        |
| elapsed_ms    | integer   |                                        |
| outcome       | text      | `success`, `unauthenticated`, `failed` |
| tool_count    | integer   |                                        |
| tool_names    | text JSON |                                        |
| attribution   | text JSON | See below                              |
| error_class   | text null |                                        |

Keep the latest 20 per connection. Older rows deleted in the same write. This is operational detail, not personal watch history.

### Attribution object

| Field             | When empty                                            |
| ----------------- | ----------------------------------------------------- |
| connection_name   | Always the connection's name                          |
| source_label      | The server type label, or "not returned"              |
| title             | "not returned" when the test did not fetch a document |
| source_date       | "not returned"                                        |
| source_url        | "not returned". Never a URL built by Vision           |
| retrieved_through | The connection name                                   |
| retrieved_at      | The test's `started_at`                               |

The MVP test lists tools. It does not search a client or a case study, so title, date, and URL are "not returned" unless a later, explicit document call is added. The shape is fixed now so a later call cannot omit it.

## Audit actions

Added to `AUDIT_ACTIONS`:

- `connection.create`
- `connection.update`
- `connection.enable`
- `connection.disable`
- `connection.credential_replace`
- `connection.test`
- `connection.allowlist_add`
- `connection.allowlist_remove`

Metadata: connection id, status before and after, data source names, permission. Not the URL userinfo (there is none), not the token, not the response body. `connection.test` metadata includes outcome, elapsed_ms, and tool_count.

## What is not stored

- OAuth refresh tokens, client secrets, or authorization codes.
- Cache entries, health probes, or per-workflow routes.
- A copy of watch events, questions, or consent receipts.
- Calculator entries or champion briefs.
