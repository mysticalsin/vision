# Vision Constitution

## Core Principles

### I. Fit the architecture, or stop

Vision is a ports-and-adapters monorepo. Domain rules live in `packages/core` and import nothing from a platform. Persistence lives in `packages/db`. Cloudflare adapters live in `packages/cf`. HTTP lives in `apps/api`. The staff and viewer UI lives in `apps/web`.

A feature is added as a module on those boundaries. It is not wired through an unrelated route, table, or page "for now". If the feature cannot sit on the current boundaries without first changing them, work stops and the required refactor is written down. It is not started inside the feature.

### II. One rule, one module

Privacy, consent, retention, domain locks, email checks, and the audit log already have owners. Settings may show and edit those rules. Settings must not copy them. A second writer for the same decision is a defect.

### III. Spec before code

Every change starts with Spec Kit, using constitution, specify, clarify, plan, tasks, and analyze. The specify CLI is not a dependency. The current feature directory is `.specify/feature.json`.

### IV. Test first

Behaviour is pinned by a failing test before the production change. Tests use synthetic fixtures. They do not call live MCP servers, production D1, or production R2.

### V. Secrets stay in a vault boundary

No secret in source, config committed to git, URLs, prompts, logs, or the UI. The UI may say that a connection is authenticated. It must not show a token, a token prefix, or a token length that identifies the value. Tokens are not query parameters.

### VI. Explain the number

A status, a count, or a timestamp says what it measures, in which unit, and as of when. Empty and error are shown as themselves. Cached, stale, live, and unavailable are different states. A missing fact is not filled in.

### VII. Quiet interface

Copy is the control and the fact. Taglines, helper paragraphs, and secondary labels are cut. The same voice as the rest of Vision: short, concrete, no marketing.

### VIII. Client-facing output is an allowlist

A client-facing surface shows only content an administrator has marked approved for that surface. Internal notes, raw transcripts, restricted pages, and unapproved client information are not selectable for it. Reading a source never grants writing. A connection used internally is not used for client-facing output unless that use is separately allowed, and the MVP does not offer that switch.

### IX. No new infrastructure in a spec

This repository runs on Cloudflare Workers, D1, and R2. A design that needs a new paid service, a new cloud, a deploy, or a remote migration says so and waits. It does not assume the spend.

### X. A rule before a model

Parsing, deduplication, chunking, search, and field extraction use rules and libraries. A model is for a judgment those rules cannot make, and that use is written down before any call exists.

### XI. Do not invent

A number, a name, a retention period, or a permission the owner has not set stays an open question. It is not filled in.

## Security and privacy constraints

- Staff and viewer sessions stay as they are. MCP and settings work do not add a cookie.
- Watch analytics stay optional and fail closed: no current Allow receipt means no new watch event. A Deny or a withdrawal stops future tracking and erases that viewer's past watch history. The consent module owns that erasure. Settings may show it and must not reimplement it, and must not describe the old keep-history behaviour as the rule.
- Essential access records (who verified on a link, and when) are not optional analytics.
- Audit rows carry ids and action names. They do not carry secrets, raw prompts, or full source bodies.
- Personal data at rest stays in the EU jurisdiction already used for D1 and R2. Workers AI remains the documented demo exception and is not part of this feature.
- Outbound calls to MCP servers are HTTPS, allowlisted, and absent from automated tests.

## Access defaults

Tony, 2026-11-19, verbatim: "Keep today's Manager default for new users" and "Internal-only videos are visible to every signed-in member". Both are the rule. There is no viewer role.

A new staff user who is not the bootstrap admin gets the Manager role. `apps/api/src/routes/auth.ts` sends `member`. `packages/db/src/repos/users.ts` maps that to `ROLE_IDS.manager`.

A video whose audience is internal is visible in the Library to every signed-in member. On a video, internal is the field `video_rights.audience` with value `internal`. The Library listing has no audience filter.

A published read requires the `video.read_published` gate. `apps/api/src/routes/library.ts` line 30 checks that permission and refuses the request without it.

An internal video is never shown externally. `packages/core/src/rooms.ts` line 116 blocks audience `internal` with `internal_only`, so that story does not go on a screening link.

## Delivery

- Gates before a behaviour change is called done: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`. UI behaviour also needs an end-to-end check. This spec-only change runs the four commands and does not change product behaviour.
- Deploys and remote migrations are an administrator action. A spec does not perform them.
- Synthetic names only. No real customer, candidate, or employee record in fixtures, examples, or screenshots.

## Governance

This constitution is the authority for `specs/001-buyer-experience`, `specs/003-mcp-connections`, `specs/004-bid-pipeline-knowledge`, `specs/005-retention-audit`, and `specs/009-company-facts`. Where it and a later plan disagree, the plan must record the violation under Complexity Tracking or change. Amendments are a new constitution version in this file, with the date and the reason.

Buyer questions, calculator entries, calculator-open marks, and champion-brief text are kept 90 days, then deleted by one function inside the retention job that already runs. Rooms stay synthetic. No new cron, binding, or infrastructure. The retention run stays at most 900 D1 statements, including one audit insert.

The code is the authority for behaviour that already shipped. A spec that describes that behaviour quotes it. It does not replace it with a rule the tests do not enforce.

**Version**: 1.0.5 | **Ratified**: 2026-11-18 | **Last Amended**: 2026-11-20

## Sync Impact Report

Spec Kit v1.4.0 was not previously installed in this repository. This run created `.specify/memory/constitution.md` (same text as this file) and `.specify/feature.json`. It did not add command templates, scripts, or agent hooks. No product template was rewritten.

2026-11-19: Amended for Bid Pipeline. Principles X and XI record deterministic handling before a model, and the rule against inventing an unset fact. The file already held the quality, testing, simplicity, and security rules. The specify CLI was not added.

2026-11-19: Amended for the retention-run audit. The daily job writes one audit row. That insert is the statement the cap had left unused, so the worst case is 900 rather than under 900.

2026-11-19: Amended to record the access defaults Tony set the same day. A new non-bootstrap staff user is a Manager, and a video with audience `internal` stays in the Library for every signed-in member. Docs and tests only. No product behaviour change.

2026-11-20: Amended to record two limits the code already enforces. A published read requires the `video.read_published` gate, and an internal video is never shown externally. The Manager default and the Library visibility of internal videos are unchanged. Docs and tests only. No product behaviour change.
