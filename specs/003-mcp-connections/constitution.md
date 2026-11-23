# Vision Constitution

## Core Principles

### I. Fit the architecture, or stop

Vision is a ports-and-adapters monorepo. Domain rules live in `packages/core` and import nothing from a platform. Persistence lives in `packages/db`. Cloudflare adapters live in `packages/cf`. HTTP lives in `apps/api`. The staff and viewer UI lives in `apps/web`.

A feature is added as a module on those boundaries. It is not wired through an unrelated route, table, or page "for now". If the feature cannot sit on the current boundaries without first changing them, work stops and the required refactor is written down. It is not started inside the feature.

### II. One rule, one module

Privacy, consent, retention, domain locks, email checks, and the audit log already have owners. Settings may show and edit those rules. Settings must not copy them. A second writer for the same decision is a defect.

### III. Spec before code

Every change starts with Spec Kit v1.4.0, using only constitution, specify, clarify, plan, tasks, and analyze. Implementation waits until that set exists for the feature. This feature's set is `specs/003-mcp-connections/`.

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

## Security and privacy constraints

- Staff and viewer sessions stay as they are. MCP and settings work do not add a cookie.
- Watch analytics stay optional and fail closed: no current Allow receipt means no new watch event. A Deny or a withdrawal stops future tracking and erases that viewer's past watch history. The consent module owns that erasure. Settings may show it and must not reimplement it, and must not describe the old keep-history behaviour as the rule.
- Essential access records (who verified on a link, and when) are not optional analytics.
- Audit rows carry ids and action names. They do not carry secrets, raw prompts, or full source bodies.
- Personal data at rest stays in the EU jurisdiction already used for D1 and R2. Workers AI remains the documented demo exception and is not part of this feature.
- Outbound calls to MCP servers are HTTPS, allowlisted, and absent from automated tests.

## Delivery

- Gates before a behaviour change is called done: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`. UI behaviour also needs an end-to-end check. This spec-only change runs the four commands and does not change product behaviour.
- Deploys and remote migrations are an administrator action. A spec does not perform them.
- Synthetic names only. No real customer, candidate, or employee record in fixtures, examples, or screenshots.

## Governance

This constitution is the authority for `specs/003-mcp-connections`. Where it and a later plan disagree, the plan must record the violation under Complexity Tracking or change. Amendments are a new constitution version in this file and in `.specify/memory/constitution.md`, with the date and the reason.

The code is the authority for behaviour that already shipped. A spec that describes that behaviour quotes it. It does not replace it with a rule the tests do not enforce.

**Version**: 1.0.1 | **Ratified**: 2026-11-18 | **Last Amended**: 2026-11-18

## Sync Impact Report

Spec Kit v1.4.0 was not previously installed in this repository. This run created `.specify/memory/constitution.md` (same text as this file) and `.specify/feature.json`. It did not add command templates, scripts, or agent hooks. No product template was rewritten.
