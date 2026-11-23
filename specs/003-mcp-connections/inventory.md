# Inventory: what Vision has today

**Commit**: `df6f62c4d2f4022021466712bd62c6822b45ab43`
**Date**: 2026-11-18
**Scope**: Settings, staff access, integrations, secrets, audit, consent, privacy, retention, source attribution. Cited lines are from that commit. Where this note and the code disagree, the code wins.

There is no MCP client, no connector registry, and no outbound integration port. Searches for `mcp`, `connector`, Outline, Metis, Key Vault usage in application code, and a second-brain client return nothing in `apps/`, `packages/`, or `services/`.

## 1. Settings and admin pages

The admin area is a gated route tree. A member is answered 404 before an admin module loads (`apps/web/src/router.tsx:51-63`, pages at `33-49`). The API rejects a non-admin on every `/api/admin/*` path before the handler (`apps/api/src/app.ts:61-62`, `apps/api/src/middleware/auth.ts:11-16`).

Admin navigation (`apps/web/src/components/shell/nav.ts:36-47`):

| Label          | Path                |
| -------------- | ------------------- |
| Dashboard      | `/admin`            |
| Upload         | `/admin/upload`     |
| Review queue   | `/admin/review`     |
| Videos         | `/admin/videos`     |
| All screenings | `/admin/screenings` |
| Analytics      | `/admin/analytics`  |
| Users          | `/admin/users`      |
| Settings       | `/admin/settings`   |
| Audit log      | `/admin/audit`      |
| Privacy        | `/admin/privacy`    |

Settings is one page of tabs, not the six-section map Tony described (`apps/web/src/routes/admin/settings.tsx:12-22`):

| Tab                              | What it edits                                          |
| -------------------------------- | ------------------------------------------------------ |
| Service lines, Offers, Use cases | Taxonomy                                               |
| Customers, Not a customer        | Customer list and the ignore list                      |
| Sign-in domains                  | Who may create a staff session                         |
| Screening rooms                  | Rights gate for new links                              |
| Retention                        | `retentionMonths`                                      |
| AI provider                      | Read-only banner while Workers AI is the demo provider |

The page header is the only helper sentence (`settings.tsx:35-37`). Tab state is the `tab` query (`27-31`).

The settings API is small (`apps/api/src/routes/admin-settings.ts`):

- `GET /api/admin/settings` and `PUT /api/admin/settings` read and write `retentionMonths` (`37-58`). The write audits `settings.update`.
- `PUT /api/admin/settings/rooms` writes the rights gate and audits `settings.rooms_update` (`61-88`). A stored `viewerAnalyticsConsent` value is ignored. The handler does not return that key, and a request that tries to set it writes no audit row (`apps/api/test/rooms.test.ts:1024-1045`). Watch analytics are not an admin switch.

Storage is a key-value table, `settings(key, value JSON)` (`packages/db/src/schema.ts:587-590`). It is not a sectioned settings model.

Privacy is a separate page, not a settings tab: export and erase by email, with the address typed twice (`apps/web/src/routes/admin/privacy.tsx:19-50`, routes `apps/api/src/routes/admin-privacy.ts:16` and `:36`). Audit is a separate page (`apps/web/src/routes/admin/audit.tsx:74`).

Analytics already uses the data-view machine: loading, error, empty, success, and a note when a previous window is still on screen (`packages/core/src/data-view.ts:6-18`, `apps/web/src/routes/admin/analytics.tsx:128-137`). Empty copy is specific (`analytics.tsx:258-283`). That is the pattern a connection list should follow.

## 2. Roles and staff access

Two roles, `admin` and `member` (`packages/core/src/authz.ts:3`). `can` fails closed: an unknown role or an unknown action is denied (`38-47`). Members may read published videos and manage their own screenings (`25-30`). Admins may do every listed action, including `settings.write`, `user.manage`, `audit.read`, and `privacy.manage` (`5-21`, `41-42`).

There is no grant table, no team, no business line, and no "authorized user" who is not an admin. "Staff access limited to the group" is the allowed-domain list, not an Entra group.

- Table `allowed_domains` (`packages/db/src/schema.ts:62-66`).
- Seeded with `mantu.com` and `amaris.com` (`packages/db/migrations/0003_seed_defaults.sql:3-5`).
- Sign-in allows the bootstrap address or an allowed domain (`apps/api/src/routes/auth.ts:37-43`).
- First sign-in creates `admin` only for `BOOTSTRAP_ADMIN_EMAIL`; everyone else is `member` (`auth.ts:63-70`).
- An admin changes role with `PATCH /api/admin/users/:id`, audited as `user.role_change`. The last active admin cannot be removed (`apps/api/src/routes/admin-users.ts:30-71`).
- The domains editor is `DomainsTab` (`apps/web/src/components/admin/settings/DomainsTab.tsx:16-17`): removing a domain blocks new sign-ins; existing accounts stay.
- Entra ID is designed and not built (`docs/entra-id.md:3-8`). No group claim is read.

A disabled user loses the session on the next request because the user row is loaded every time (`docs/architecture.md:197`).

## 3. Integrations and connectors

None. Platform ports are Clock, Mailer, Workflow, Storage, SearchIndex, MediaJobs, Ai, and the stores in `packages/core/src/ports.ts:1` and the table in `docs/architecture.md:59-71`. The Worker calls Cloudflare bindings (D1, R2, Vectorize, Workers AI, Email, Containers). It does not call an arbitrary third-party API.

The closest "source" words are video source files (`packages/db/src/schema.ts:299-314`) and detection sources `speech` and `screen` (`packages/db/src/types.ts:39`). Those are the media pipeline, not external knowledge systems.

Named examples from the brief, checked against this repository and public product docs. No host was contacted.

| Name                            | In this repo              | What is publicly true                                                                                                                                                                              | Reachable from Vision                                    |
| ------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Amaris Wiki / Outline           | No                        | Outline (getoutline.com) ships an MCP endpoint at `https://<workspace>/mcp`, OAuth by default, API key optional (Outline docs, "MCP", retrieved 2026-11-18). Amaris's host, if any, is not in git. | Not established. No URL to call.                         |
| Collective Second Brain         | No                        | No product by this name in the repo. Public pages use "second brain" as a description of an Outline wiki, not as a server we can address.                                                          | Not established.                                         |
| Metis                           | No                        | A public project named Metis is a local research MCP (SVerITG/Metis_PH). Nothing ties it to Mantu.                                                                                                 | Not established. Local stdio would not run on a Worker.  |
| MCP Smart                       | No                        | No match.                                                                                                                                                                                          | Not established.                                         |
| Outlook / Microsoft 365         | No                        | Graph exists. Vision's Entra design asks only for `openid`, `profile`, `email` (`docs/entra-id.md:24`) and is not implemented.                                                                     | Not an MCP server here.                                  |
| CRM                             | No                        | Product not named.                                                                                                                                                                                 | Not established.                                         |
| Vision Video Library            | This application          | Library, search, and playback exist. There is no MCP route.                                                                                                                                        | The app is reachable as itself. It is not an MCP server. |
| LP Studio                       | No                        | No match.                                                                                                                                                                                          | Not established.                                         |
| Analytics                       | Admin screening analytics | `/admin/analytics` summarises watch events. Not an MCP server.                                                                                                                                     | In-app only.                                             |
| Project and case-study database | No                        | No match.                                                                                                                                                                                          | Not established.                                         |
| Recruitment knowledge base      | No                        | No match.                                                                                                                                                                                          | Not established.                                         |

## 4. Secret handling

Secrets are Worker secrets, named in config and absent from `wrangler.jsonc` (`apps/api/wrangler.jsonc:10-12`, `apps/api/src/config.ts:32-38`):

`OTP_PEPPER`, `SESSION_PEPPER`, `PLAYBACK_SECRET`, `MEDIA_SECRET`, `MEDIA_TOKEN_SECRET`, `SHARE_LINK_KEY`, `BOOTSTRAP_ADMIN_EMAIL`.

`loadConfig` rejects a short secret and the error names the variable, never the value (`config.ts:89-96`). Production refuses fake providers and a non-https origin (`100-108`).

The one application encryption pattern is AES-GCM for share tokens: SHA-256 of the secret becomes the key, a fresh 12-byte IV, stored as `base64url(iv).base64url(ciphertext)` (`packages/core/src/shares.ts:87-117`). The lookup copy of a share token is only a SHA-256 (`shares.ts:77-80`).

Semgrep rule `vision-secret-in-log` forbids logging token, secret, pepper, cookie, grant, or password (`/.semgrep.yml:85-93`). Audit metadata is documented as "Never put secrets or file contents here" (`packages/db/src/repos/audit.ts:14-15`).

Azure Key Vault is the planned mapping for those same Worker secrets when the Azure phase exists. That phase is not built (`docs/deploy-azure.md:1-3`, `:22`, `:99`; `docs/gdpr/processors.md:52-60`). There is no Key Vault client in the repo.

Cloudflare Secrets Store (documented behaviour, retrieved 2026-11-18) is an account store. A Worker reads a secret through a binding configured at deploy time. Creating a secret is a dashboard, Wrangler, or Cloudflare API call by a token with Secrets Store Write. The Worker does not create a secret per request, and a new secret is not visible to the Worker until it is bound. That does not fit a token an administrator pastes for one connection.

## 5. Audit log

Append-only `audit_log` (`packages/db/src/schema.ts:567-585`): actor type (`user`, `viewer`, `system` at `packages/db/src/types.ts:56`), actor id, action, target type, target id, JSON metadata, truncated IP, epoch milliseconds.

Action names in use are listed in `packages/core/src/audit.ts:4-42`. Connection actions are not among them. The audit page groups by prefix (`apps/web/src/lib/admin.ts:330-345`). Unknown actions still render (`348-349`). A new `connection.` prefix would show up without a new page.

Retention deletes audit rows older than `retentionMonths`, default 24, range 1 to 60 (`packages/core/src/audit.ts:45-48`, `docs/gdpr/retention.md:23`, `:30-32`). The daily job is 03:00 UTC (`docs/gdpr/retention.md:7`).

Privacy export and erase log a hash of the address, not the address (`docs/architecture.md:209`). Failed sign-in codes are counted, not written as audit rows (pentest residual R-10).

## 6. Consent, cookies, and privacy

### Cookies

Two cookies, both treated as strictly necessary. There is no cookie banner and no tracking cookie.

- Staff: `__Host-vision_session`, HttpOnly, Secure, SameSite=Lax, Path=/ (`docs/architecture.md:197`).
- Viewer: `__Host-vision_viewer`, up to five screening sessions (`docs/architecture.md:198`).
- The viewer notice says so, including a short-lived Cloudflare Access cookie when Access performs sign-in (`apps/web/src/components/viewer/PrivacyNotice.tsx:79-80`, `:112-117`).
- The design record says the same (`docs/specs/2026-10-31-vision-design.md:190`).
- State-machine inventory row 5 classifies the banner as "not a machine" because it does not exist (`docs/state-machines.md:17`).

### Watch-analytics consent (this is the Allow gate)

Optional watch analytics are recorded only after the viewer allows them under the current policy.

- Policy version `viewer-analytics-v1` (`packages/core/src/rooms.ts:132-133`).
- `analyticsAllowed` is true only when the latest receipt has `analytics === true` and that version (`rooms.ts:140-147`). No receipt, a refusal, or an older version means do not record.
- The choice is not pre-selected. Buttons are "No, thanks" and "Allow" (`apps/web/src/components/viewer/ConsentChoice.tsx:40-48`). Copy is `docs/gdpr/consent-copy.md:21-28`.
- `POST /api/public/s/:token/consent` inserts a receipt. It does not update an old row (`apps/api/src/routes/public-share.ts:430-440`, `packages/db/src/repos/rooms.ts:257-268`).
- `POST .../events` stores nothing unless `analyticsAllowed` (`public-share.ts:411-414`). The answer is still 204.
- Watching and questions work after a refusal (`apps/api/test/rooms.test.ts:962-991`).
- Essential records do not wait for the choice: the viewer row and `viewer.verify` (`rooms.test.ts:925-928`).
- An admin cannot turn the ask off. A leftover `viewerAnalyticsConsent = not_required` setting does not start recording (`rooms.test.ts:1024-1045`).

Receipts live in `viewer_consents` (`packages/db/src/schema.ts:509-522`).

### The consent rule

Tony's ruling of 12 November 2026 is the rule: a Deny or a withdrawal stops future tracking and erases that viewer's past watch history.

The consent module that implements it is PR #7, branch `cursor/vision-consent-withdrawal` (https://github.com/mysticalsin/vision/pull/7). It is not merged. The Privacy and security page depends on that change. It surfaces that module. It does not delete watch rows itself.

On `df6f62c4`, main still leaves the earlier event and stat in place after Allow then Decline (`apps/api/test/rooms.test.ts:994-1008`). That is a known gap, not the rule. `summarizeViewers` hides the figures when the latest receipt is a refusal (`packages/core/src/analytics.ts:63-72`, used from `apps/api/src/routes/shares.ts:357`). Privacy erase is a separate path: it deletes `view_events` for an address and keeps `view_stats` totals (`packages/db/src/repos/privacy.ts:241-249`).

What already holds, and what the page also states:

- Nothing optional is recorded before Allow (`rooms.ts:140-147`, `apps/api/src/routes/public-share.ts:411-414`).
- The buttons are "No, thanks" and "Allow" (`apps/web/src/components/viewer/ConsentChoice.tsx:40-48`).
- A receipt is inserted, not rewritten (`packages/db/src/repos/rooms.ts:257-268`).
- Watching and questions work after a refusal (`apps/api/test/rooms.test.ts:962-991`).
- An administrator cannot turn the ask off (`rooms.test.ts:1024-1045`).

### Video access rules

Per screening, not a global settings switch.

- `domainLockAllows`: no lock means anyone with the link; a lock is an exact domain list (no wildcards, no subdomains) plus invited addresses (`packages/core/src/rooms.ts:104-128`).
- The builder collects exact domains (`apps/web/src/routes/screening-new.tsx:281-284`). The detail shows the lock (`apps/web/src/routes/screening-detail.tsx:133-134`).
- A refused code request gets the same 202 as an allowed one (`rooms.ts:111-113`), so the lock is not an oracle.

Staff access to the library is the role plus the allowed-domain list above, not a per-video group.

### Email validation

`EmailSchema` trims, lowercases, checks the address, and caps it at 254 characters (`packages/core/src/schemas/common.ts:5`). `normalizeEmail` and `emailDomain` live in `packages/core/src/ids.ts:42-48`. The same normal form is used for OTP, recipients, and the domain lock. There is no separate "email validation" setting.

### Retention

The target, from Tony's rulings on 11 and 12 November 2026:

| Data                | Target                                                                 |
| ------------------- | ---------------------------------------------------------------------- |
| Buyer questions     | Kept 90 days, then a scheduled purge. The privacy notes document this. |
| Calculator entries  | Kept 90 days, then deleted fully, once those records exist.            |
| Champion-brief text | Kept 90 days, then deleted fully, once those records exist.            |

What main does today, which is a gap owned by a separate change and not a decision of this spec:

| Data                                 | On `df6f62c4`                                                      | Source                                                                        |
| ------------------------------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| OTP and admin links                  | 24 hours                                                           | `docs/gdpr/retention.md:17`                                                   |
| Staff sessions                       | 7 days absolute, 8 hours idle                                      | `:18`                                                                         |
| Viewer sessions                      | Screening end or 7 days                                            | `:19`                                                                         |
| Rate-limit counters                  | 24 hours                                                           | `:20`                                                                         |
| View events                          | `retentionMonths`, default 24, range 1–60                          | `:22`, `:30-32`                                                               |
| Audit log                            | Same `retentionMonths`                                             | `:23`                                                                         |
| Read notifications                   | 90 days; unread kept                                               | `:24`                                                                         |
| Viewer email after a screening ended | Anonymised after `retentionMonths`                                 | `:25`                                                                         |
| Questions and answers                | Kept until a privacy erase. No 90-day purge.                       | `PrivacyNotice.tsx:106-107`                                                   |
| Calculator entries                   | Not stored                                                         | No table or route                                                             |
| Champion-brief text                  | Not stored. A meeting brief is generated when staff open questions | `packages/core/src/rooms.ts:194-206`, `apps/api/src/routes/shares.ts:453-475` |

The editor for `retentionMonths` is `RetentionTab` (`apps/web/src/components/admin/settings/RetentionTab.tsx:77`). The notice hardcodes "24 months" for viewing activity (`PrivacyNotice.tsx:4-5`). Surfacing that control must keep using `resolveRetentionMonths` (`admin-settings.ts:27`).

Buyer questions are `share_questions` (`packages/db/src/schema.ts:485`, migration `packages/db/migrations/0005_screening_rooms.sql:23`). `retention.ts` does not delete them. Privacy erase does (`privacy.ts:247`, test `rooms.test.ts:1082`). The 90-day scheduled purge is the target. Building it is outside this spec.

### Consent records and DSAR

Export returns viewers, events, stats, recipients, OTP metadata (not code hashes), questions, and consents (`packages/db/src/repos/privacy.ts:142-238`). Erase is one batch and refuses a staff address (the privacy page shows the server's "Staff accounts are managed in Users" answer, `privacy.tsx:49`). Procedure: `docs/gdpr/dsar-procedure.md`.

## 7. Source attribution

Nothing in the product cites an external document on an answer. There is no recommendations, coaching, or client-proposal surface.

What "source" means today:

- Raw media files attached to a video (`schema.ts:299-314`).
- Where a customer name was detected: `speech` or `screen` (`packages/db/src/types.ts:39`).
- Search chunks of kind `transcript`, `ocr`, or `summary` (`types.ts:45`), from the published version.

A citation (connection, title, date, link, retrieved-through, retrieved-at) would be a new value. It has nowhere to attach until a surface emits an answer. The MVP can require it on a connection test result, which is the only output this feature creates.

## 8. Architecture-fit verdict

The MVP can be built as a module. No refactor of the current boundaries is required first.

| Piece                                                                                     | Where it goes                                                                                       | Why it fits                                                                                                          |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Connection rules, status machine, permission vocabulary, citation shape, allowlist checks | `packages/core/src/connections/`                                                                    | Same place as `rooms.ts` and `analytics.ts`: pure, tested, no platform imports. Status uses `state-machine.ts:1-38`. |
| Tables and repositories                                                                   | `packages/db`, next migration after `0005_screening_rooms.sql`                                      | Repositories already own SQL (`docs/architecture.md:224`).                                                           |
| Credential sealing                                                                        | A small port implemented with the existing AES-GCM pattern and one new Worker secret                | Same shape as `SHARE_LINK_KEY`. Not a new system.                                                                    |
| HTTP transport                                                                            | A port with a Cloudflare `fetch` adapter and a fake adapter                                         | Same shape as Mailer and Ai. Tests bind the fake.                                                                    |
| Routes                                                                                    | `apps/api/src/routes/admin-connections.ts`, mounted beside the other admin routers (`app.ts:65-81`) | `/api/admin/*` is already admin-only.                                                                                |
| UI                                                                                        | `/admin/integrations/mcp` and `/admin/privacy`, using `PageHeader`, tabs, empty and error states    | New pages on the existing admin gate (`router.tsx:109-114`).                                                         |

Privacy and security is not a second implementation of consent or retention. The section renders the existing domains editor, the existing months editor for view events and the audit log, a read-only account of cookies and the consent rule, a read-only list of consent receipts, and a link to the audit log.

The consent rule is implemented by PR #7. This page depends on that pull request and surfaces it. The 90-day purge of buyer questions, calculator entries, and champion-brief text is the target. Main has no such purge. That job is a separate change. This page states the target and does not add the job.

What this feature must not do, because it would be a bolt-on:

- Store MCP tokens in the `settings` key-value table.
- Add connection cards as another tab on the taxonomy page.
- Add a cookie banner that repeats `ConsentChoice`.
- Add a second retention number that does not feed `runRetention`.
- Call live MCP servers from tests, or seed the eleven example names as connected.
