# Feature Specification: MCP Connections and Privacy Settings

**Feature Branch**: `cursor/vision-mcp-connections`

**Created**: 2026-11-18

**Status**: Draft

**Input**: User description: "MCP connections as a first-class Settings feature, plus a Privacy and security section that surfaces cookies, video access, email validation, retention, consent records, and the audit log."

## User Scenarios & Testing _(mandatory)_

### User Story 1 - See what Vision is connected to (Priority: P1)

An administrator opens Settings, then Integrations, then MCP Connections, and sees a card for every connection. The page is empty until someone adds one. An empty page says that there are no connections. A failed load says that the list could not be loaded and offers a retry. It does not invent a card.

Each card shows: name, server type, description, status, the time of the last successful connection, the time of the last request, the tools the last successful test reported, the data sources an administrator selected, the responsible person, the permission, and a Test connection action.

Status is one of: Connected, Not connected, Connection error, Expired credentials, Disabled. Times are absolute, in the viewer's locale, with the timezone stated. A time that has never happened is shown as "Never", not as a dash that could mean zero.

**Why this priority**: Without the list, nothing else on this feature is visible. Tony asked for MCP early.

**Independent Test**: With no rows, the page shows the empty state and no example cards. With one synthetic row in each status, each card shows that status and its times, and a member cannot open the page.

**Acceptance Scenarios**:

1. **Given** an administrator and no connections, **When** they open MCP Connections, **Then** they see an empty state and no server names from the example list.
2. **Given** a connection whose last success and last request are unset, **When** the card renders, **Then** both times read "Never".
3. **Given** a member, **When** they open the MCP Connections address, **Then** they get the same not-found treatment as the rest of admin, and no connection data is requested.
4. **Given** the list request fails, **When** the page renders, **Then** it shows the error and does not show a stale or empty list as if it were the truth.

---

### User Story 2 - Add a connection without a config file (Priority: P1)

An administrator adds a connection by answering a short form: name, server address or a registered connector, authentication method, credential, tools they expect, data sources Vision may use, who it is for, whether it starts active, and which uses are allowed.

The MVP offers one authentication method: a token held by the service. The form accepts the token once, then never shows it again. The confirmation reads "Connected using secure enterprise authentication" only after a successful test. Before that, the status is Not connected or Disabled. The token is not echoed, not placed in the address, and not written to the audit record.

The server address must be on the administrator allowlist. The allowlist starts empty, so the first add fails until an administrator adds an https origin. Private addresses, bare IP addresses, and addresses with a username or password in them are rejected.

Permission in the MVP is Read only. The form does not offer write, drafts, or publish. Starting active means the connection is eligible to be tested. It does not mean Connected.

Allowed uses and data sources are stored on the connection. No other Vision screen queries them in this release. The form does not claim that meeting preparation or a client page is already calling the server.

**Why this priority**: A list with no way to add a row does not meet the brief.

**Independent Test**: Add a synthetic https origin to the allowlist, add a connection with a fake token against the test double, and confirm the token is absent from the page, the network response, and the audit row. A second attempt to a host that is not allowlisted is rejected and stores nothing.

**Acceptance Scenarios**:

1. **Given** an empty allowlist, **When** an administrator submits a connection, **Then** it is refused and no connection row exists.
2. **Given** an allowlisted https origin, **When** they submit a read-only connection with a token and "active" on, **Then** the card appears as Not connected, the token is not in the response, and the audit row names the actor, the connection, and the action.
3. **Given** the same form, **When** they choose any permission other than Read only, **Then** the form does not offer it and a crafted request is rejected.
4. **Given** a saved connection, **When** they open it again, **Then** they see that a credential is stored and they cannot reveal it.

---

### User Story 3 - Turn a connection on or off, and test it (Priority: P1)

An administrator disables a connection. Its status becomes Disabled. Test is unavailable until they enable it. Enabling returns it to Not connected. It does not become Connected until a test succeeds.

Test connection calls the server through the transport, asks it which tools it offers, and records the outcome. The result shows: the call that was made, the data sources selected on the connection, the response time in milliseconds, success or failure, how many tool records came back, and whether the failure was permission or authentication. A success sets status to Connected and sets the last-success time. An authentication failure sets Expired credentials. Any other failure sets Connection error and keeps a short message with no response body and no credential.

The result carries attribution: connection name, source label, title, date, and link when the server actually returned them, plus "Retrieved through" the connection name and the time of this test. If the test only listed tools and returned no document, the title, date, and link say they were not returned. They are not filled with an example such as a customer case study.

**Why this priority**: Status and a test are the rest of the MVP Tony named.

**Independent Test**: Against the test double, a success, an authentication failure, a timeout, and a disable/enable cycle each produce the status above. The result never contains the token.

**Acceptance Scenarios**:

1. **Given** a Not connected connection, **When** the test double answers with a tool list, **Then** the status is Connected, last success is the test time, and the result lists those tools and the elapsed milliseconds.
2. **Given** a Connected connection, **When** the administrator disables it, **Then** the status is Disabled and Test is not offered.
3. **Given** a Disabled connection, **When** they enable it, **Then** the status is Not connected until a new test succeeds.
4. **Given** a test that the server rejects as unauthenticated, **When** the result is shown, **Then** the status is Expired credentials and the message does not include the token or the response body.
5. **Given** a test that returns no document, **When** attribution is shown, **Then** title, date, and link are explicitly not returned.

---

### User Story 4 - Choose data sources, still read-only (Priority: P1)

On add, and later on edit, an administrator selects which kinds of data this connection may be used for. The choices are: sales knowledge, client references, case studies, recruitment, internal processes, project records, marketing, confidential customer folders. None are selected by default. Confidential customer folders can be selected, and that selection does not by itself allow client-facing use.

Client-facing use cannot be turned on. The control is absent. A crafted request that sets it is rejected.

**Why this priority**: Tony put selected data sources in the MVP, and the client-facing ban is a safety property of the same form.

**Independent Test**: Save a connection with two sources, reload, and see those two. A request with client-facing allowed is rejected and the stored value stays off.

**Acceptance Scenarios**:

1. **Given** the add form, **When** it first renders, **Then** no data source is selected and client-facing is not a choice.
2. **Given** a stored selection, **When** the card renders, **Then** it names those sources and no others.
3. **Given** a crafted update that turns client-facing on, **When** it is submitted, **Then** the connection is unchanged and the response is a rejection.

---

### User Story 5 - Privacy and security is a settings area (Priority: P1)

An administrator opens Settings and sees Privacy and security as its own area, next to Integrations. The area contains: Cookies, Video access, Staff access, Email checks, Retention, Consent records, and Audit log.

Each part shows the rule Vision already enforces. Where a control already exists, this area is the place that control lives. The old settings tab for that control redirects here, so there are not two editors. Where no control exists, the area states the rule and does not invent a switch.

**Why this priority**: Tony asked for this section in the same settings structure, in this spec.

**Independent Test**: An administrator can open each part. A member cannot. Domains and retention still save through the same behaviour they have today, and the previous tab addresses land on the new parts.

**Acceptance Scenarios**:

1. **Given** an administrator, **When** they open Privacy and security, **Then** they see the seven parts and no introductory paragraph.
2. **Given** the old Retention tab address, **When** it is opened, **Then** the retention editor is shown inside Privacy and security.
3. **Given** a member, **When** they open the area, **Then** they receive the admin not-found treatment.

---

### User Story 6 - Cookies and the Allow choice are explained, not rebuilt (Priority: P1)

The Cookies part states that Vision sets strictly necessary session cookies and no tracking cookie, and that there is no cookie banner. It lists each cookie by name, purpose, and lifetime: `__Host-vision_session` (staff session; 7 days, or 8 hours idle) and `__Host-vision_viewer` (viewer session; until the screening ends, or 7 days). Our sign-in provider's cookie (kept for as long as our sign-in provider is configured to keep it) is on that list only when a separate sign-in provider sends the code. The same list is in the viewer privacy notice. Watch tracking waits for Allow.

It states the watch-analytics rule Tony set on 12 November 2026:

- Nothing optional is recorded until the viewer presses Allow on that screening.
- No, thanks, or no choice yet, records nothing optional. Watching and questions still work.
- A Deny or a withdrawal stops future tracking and erases that viewer's past watch history.
- The consent receipt is kept. The latest choice for the current wording is the one that counts.
- An administrator cannot turn this ask off.

The erasure belongs to the consent module in PR #7 (`cursor/vision-consent-withdrawal`). This page depends on that change landing. It shows what that module does. It does not delete watch rows itself, and it does not tell the administrator that past watch history is kept.

The part does not add a banner, a second consent button, or a setting that skips the ask.

**Why this priority**: Tony asked for cookies and the Allow gate in this section. The page is only ready once the consent module implements his rule.

**Independent Test**: The page text states both halves of the rule: future tracking stops, and that viewer's past watch history is erased. Submitting a setting that would skip consent changes nothing. The page contains no sentence that says past watch history is kept.

**Acceptance Scenarios**:

1. **Given** the Cookies part, **When** an administrator reads it, **Then** it says there is no cookie banner, lists both session cookies by name, purpose, and lifetime, and states the Allow gate and the erasure rule.
2. **Given** a viewer who allowed tracking and then chooses No, thanks, **When** the Cookies part describes that event, **Then** it says future tracking stopped and that viewer's past watch history was erased.
3. **Given** this settings change on its own, **When** the consent module from PR #7 is not yet present, **Then** the page is not shipped against the old behaviour. It waits for that module and then surfaces it.

---

### User Story 7 - Video access, staff access, and email checks (Priority: P1)

Video access describes the rule on a screening link: empty means anyone with the link; a list means exact domains plus people who were invited. It links to the screening, which is where the list is edited. It does not add a second, global domain list for viewers.

Staff access is the sign-in domain list that already exists, moved here. Seeded domains remain `mantu.com` and `amaris.com`. Adding or removing a domain behaves as it does today: new sign-ins follow the list; accounts already created stay; the change is audited.

Email checks are read-only. The part says an address is trimmed, lowercased, and must be a valid email of at most 254 characters, and that the same rule is used for staff sign-in, screening invites, and viewer verification. There is no toggle.

**Why this priority**: Tony named these three beside cookies. They already have one implementation each.

**Independent Test**: Add and remove a synthetic domain from this part and see the same audit action as today. The video-access part has no save button. The email part has no save button.

**Acceptance Scenarios**:

1. **Given** the staff-access list, **When** an administrator adds `example.com`, **Then** a new sign-in at that domain is allowed and the audit log records who added it.
2. **Given** the video-access part, **When** it renders, **Then** it states the exact-domain rule and does not save a lock of its own.
3. **Given** the email part, **When** it renders, **Then** it states the normalisation rule and has no editor.

---

### User Story 8 - Retention, consent records, and the audit log (Priority: P1)

Retention shows the existing control for view events and the audit log: one period, in months, from 1 to 60, default 24. It also states the fixed periods. Sign-in codes are 24 hours. Read notifications are 90 days. Buyer questions are kept for 90 days and then removed by a scheduled purge. Buyer calculator entries and champion-brief text are kept for 90 days and then deleted fully, once those records exist.

Tony set those 90-day rules on 11 and 12 November 2026. The privacy notes state them. The scheduled purge is a separate change: main does not run it yet, and this settings work does not add the job or a second editor. The page states the target and surfaces the retention module. It does not reimplement the purge.

The viewer notice that says "24 months" for viewing activity follows the saved months setting, so the notice and that setting cannot disagree. The same notes state the 90-day buyer-data rule. That sentence belongs with the purge change, so the notes do not claim a job that has not landed. This page shows that sentence once the purge change is present.

Consent records lists receipts: viewer, screening, allow or no, policy version, and the time of the choice, newest first. It is read-only. Empty means no choices yet. Export and erase stay on the privacy tools and remain the way a person's data is removed.

Audit log in this area opens the existing audit log. It does not render a second copy.

**Why this priority**: Tony asked for retention, consent records, and audit logs inside the section, using what exists.

**Independent Test**: Change retention from 24 to 12, see `settings.update`, and see the viewer notice say 12 months. Consent list matches `viewer_consents` and has no delete button. The audit link opens the current audit page.

**Acceptance Scenarios**:

1. **Given** retention set to 12 months, **When** a viewer opens the privacy notice, **Then** the notice says 12 months for viewing activity.
2. **Given** a viewer who chose No, thanks, **When** an administrator opens consent records, **Then** the row shows the refusal, the policy version, and the time. The list has no control that deletes the receipt. Watch history is erased by the consent module, not by this list.
3. **Given** the audit part, **When** the administrator follows it, **Then** they are on the existing audit log, with the existing filters.
4. **Given** the retention part, **When** it lists fixed periods, **Then** buyer questions are 90 days and then a scheduled purge, and calculator entries and champion-brief text are 90 days and then fully deleted once those records exist.

---

### Edge Cases

- A connection test that exceeds the time limit is Connection error, with the limit stated in seconds. It is not left spinning and not marked Connected.
- Replacing a credential clears Connected. The card returns to Not connected until a new test succeeds. The previous token is discarded and not recoverable.
- Two administrators saving the same connection: the later save wins, and both writes are audited. The UI does not merge.
- A disabled responsible user stays named on the card. The connection does not silently change owner.
- Consent list for a viewer who was erased: the erase already removes receipts. The list shows no row for that person. It does not show the address of an erased viewer.
- Retention set outside 1 to 60 is rejected. A hand-edited illegal stored value still displays as the default 24, as it does today, and the part says it is using the default.
- The allowlist entry and the connection URL must match on scheme and host. A redirect to another host is a failed test, not a success.
- Example connection names are documentation only. They are not created as rows.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: Administrators MUST be able to open Settings → Integrations → MCP Connections. Members MUST NOT.
- **FR-002**: The connection list MUST show the empty state and the error state as specified in User Story 1, and MUST NOT seed example servers.
- **FR-003**: A card MUST show name, server type, description, one of the five statuses, last success, last request, tools from the last successful test, selected data sources, responsible person, permission, and Test connection.
- **FR-004**: An administrator MUST be able to add a connection with name, https server URL on an allowlist, a service token, read-only permission, zero or more data sources, a responsible administrator, active or not, and zero or more allowed uses.
- **FR-005**: The token MUST be write-only. Responses, pages, addresses, logs, and audit metadata MUST NOT contain it.
- **FR-006**: The allowlist MUST start empty and MUST reject non-https URLs, IP literals, private and link-local hosts, and URLs that embed credentials.
- **FR-007**: The only permission the MVP accepts is Read only. Any broader permission MUST be rejected.
- **FR-008**: Client-facing use MUST be stored as not allowed and MUST be rejected if a request sets it allowed.
- **FR-009**: Disable, enable, and test MUST follow the status rules in User Story 3.
- **FR-010**: A test result MUST include the call name, selected data sources, response time in milliseconds, success or failure, record count, and a permission or authentication flag when that was the cause.
- **FR-011**: A test result MUST include attribution fields, left explicitly empty when the server did not return them.
- **FR-012**: Creating, updating, enabling, disabling, replacing a credential, changing the allowlist, and testing MUST append an audit row with actor, time, action, and connection id, and without the token or response body.
- **FR-013**: Settings MUST include a Privacy and security area with Cookies, Video access, Staff access, Email checks, Retention, Consent records, and Audit log.
- **FR-014**: Cookies MUST describe the existing session cookies and MUST state that there is no cookie banner. It MUST NOT add one.
- **FR-015**: The Cookies part MUST state that a Deny or a withdrawal stops future tracking and erases that viewer's past watch history. It MUST surface the consent module from PR #7 and MUST NOT delete those rows itself. It MUST NOT say that past watch history is kept.
- **FR-016**: Staff sign-in domains and the retention period MUST be edited only from Privacy and security, using the current save behaviour. Previous tab addresses MUST open those editors.
- **FR-017**: Video access and email checks MUST be read-only explanations of the current rules.
- **FR-018**: Retention MUST state that buyer questions are kept 90 days and then removed by a scheduled purge, and that calculator entries and champion-brief text are kept 90 days and then deleted fully once those records exist. The purge job is a separate change. This feature MUST NOT add that job and MUST NOT describe questions as kept until a privacy erase.
- **FR-019**: The viewer privacy notice MUST state the saved viewing-activity period, not a hardcoded 24 months, when an administrator has set a different legal value.
- **FR-020**: Consent records MUST be a read-only list of existing receipts. Erase and export MUST stay on the current privacy tools.
- **FR-021**: The audit entry in Privacy and security MUST navigate to the existing audit log.
- **FR-022**: No workflow in this release, including meeting preparation, live assistance, summaries, ingestion, client pages, recruitment, and analytics, MAY call an MCP connection. Stored "allowed uses" are labels for a later release.

### Key Entities

- **Connection**: A named MCP server an administrator has registered. Has a status, a responsible person, a read-only permission, selected data sources, allowed-use labels, and times of last success and last request.
- **Credential**: The secret for one connection. Write-only. Has a stored-at time and the actor who stored it. Has no display value.
- **Allowlist entry**: An https origin an administrator has approved for outbound MCP calls.
- **Test result**: One test attempt. Status effect, timing, tool names returned, attribution, and a short error class.
- **Consent receipt**: An existing viewer choice. Unchanged in meaning. Listed, not rewritten, by this feature.
- **Retention period**: The existing months setting for view events and the audit log. Buyer questions, calculator entries, and champion-brief text have a separate 90-day period, then a scheduled purge.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: An administrator can add a connection and see it on the list in under three minutes, without editing a file.
- **SC-002**: In a review of the add, edit, test, and audit responses for a connection, zero of them contain the token.
- **SC-003**: A member who requests the connection list, a single connection, or a test receives the same not-found or denial they already receive for other admin data, and the body contains no connection fields.
- **SC-004**: For each of the five statuses, a reviewer can point at the card and say which event last caused it.
- **SC-005**: Every test result shows a response time in milliseconds and a time of the attempt. A result with no document does not show a title.
- **SC-006**: An administrator can find cookies, the Allow rule, staff domains, the retention period, consent receipts, and the audit log from Privacy and security without being shown a second, conflicting control.
- **SC-007**: After a viewer allows tracking and then chooses No, thanks, future tracking has stopped, that viewer's past watch history has been erased by the consent module, and the Cookies part says both of those facts.
- **SC-008**: Changing the retention period changes the figure in the viewer notice to the same number of months.

## Assumptions

- An administrator is a user whose role is admin, including the bootstrap address on first sign-in. Members are not given connection access in this release.
- Authentication for the MVP is a service token. OAuth, per-user tokens, and Outlook are later.
- The Worker calls MCP servers over remote HTTPS only. Stdio servers are out of reach and out of scope.
- The allowlist is empty until an administrator fills it. No example host is pre-approved.
- Credentials are sealed in D1 with AES-GCM under the Worker secret `MCP_CREDENTIAL_KEY`. The value of that secret is not in the repository. A cloud vault from another vendor is not introduced in this release. Settled in `decisions.md`.
- "Active by default" means eligible, not Connected.
- Cookies: no site-wide banner. The privacy notice and Privacy and security list `__Host-vision_session` and `__Host-vision_viewer` with purpose and lifetime, and say watch tracking waits for Allow.
- Allowed uses are stored and not acted on.
- The six example searches (a known client, a case study, a video, a second brain, a project record, a draft) are not part of Test connection. Test connection lists tools.
- Privacy and security surfaces the consent module and the retention module. It does not reimplement either.
- The consent rule is the 12 November 2026 ruling: a Deny or a withdrawal stops future tracking and erases that viewer's past watch history. The page depends on PR #7 (`cursor/vision-consent-withdrawal`).
- Buyer questions are kept 90 days and then purged on a schedule. Calculator entries and champion-brief text follow the same 90 days and are then deleted fully, once those records exist. The purge job is a separate change. This specification records the target and does not decide the job.
- V2 and V3 below are out of scope for the first build.

## Out of scope

### V2

- Role-based connection profiles (sales, recruitment, pre-sales, client-facing).
- Cache controls and the live / cached / stale / unavailable labels on answers.
- Health monitoring beyond the status set by the last test (rate limits, schema changes, fifteen-minute silence, expiry notifications).
- Tool-level permissions, and any permission above Read only.
- Query audit (every read, with data classification and workflow), as distinct from the mutation audit in FR-012.
- Approval workflow: request, approve, write approval, client-facing allowlist.
- Per-workflow routing (which connection a meeting or a recap may call).
- OAuth and per-user credentials.

### V3

- A marketplace or catalog, auto-discovery, intelligent source selection, failover, query-cost monitoring, per-connection usage analytics, source recommendations, and cross-connector orchestration.

### Not a version of this feature

- A GDPR cookie banner. Session cookies stay strictly necessary, and watch analytics stay on the screening choice.
- Settings sections with no behaviour yet: Workspace, Knowledge, and AI configuration as new areas. Taxonomy, customers, screening-room rights, and the AI provider banner stay where they are.
- Any live call to an external MCP server from automated tests.

## Clarifications

Consent withdrawal and the 90-day buyer-data purge are settled. See `clarify.md`. Open choices that remain are in `decisions.md` (items 1 to 6 and 9). Nothing in this section is an open `[NEEDS CLARIFICATION]` marker.
