# Decisions for Tony

**Date**: 2026-11-18
**Settled**: 2026-11-18
**Feature**: `specs/003-mcp-connections`

Tony took the recommendation on every item that was still open. Nothing in this file is waiting on a choice.

## Settled

1. **Credential storage.** Seal tokens in D1 with AES-GCM under one new Worker secret, `MCP_CREDENTIAL_KEY`.
2. **Authentication.** A service token only for the MVP. The outbound call sends `Authorization: Bearer`. OAuth is rejected.
3. **Transport.** Remote HTTPS only. The allowlist starts empty. No stdio, and no call to a host that is not on the allowlist.
4. **Examples.** No example servers are seeded or called.
5. **Administrator.** The existing Vision `admin` role. Members are refused by the existing admin gate.
6. **Client-facing.** Locked off. `client_facing_allowed` stays false, `client_facing` is rejected, and no public route reads connections.
7. **Settings.** The domain-lock editor and the retention editor move into Privacy and security. Each keeps the save path it has today.

**Cookies.** There is no site-wide banner. The privacy notice and Settings → Privacy and security list `__Host-vision_session` and `__Host-vision_viewer` by name, purpose, and lifetime. Our sign-in provider's cookie is on that list only when a separate sign-in provider sends the code. They say watch tracking waits for Allow.

Consent (a Deny or a withdrawal stops future tracking and erases that viewer's past watch history) and the 90-day buyer-data purge stay requirements owned elsewhere: PR #7 and a separate purge change. This feature does not reimplement either.

The tables below are the comparison that led to those choices.

## 1. Credential storage

Tony suggested Azure Key Vault or an equivalent.

| Option                                                                                                         | Fit on Cloudflare today                                                                                                                                        | New spend                                                       | Recommendation                                                           |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A. Seal tokens in D1 with AES-GCM under one new Worker secret (`MCP_CREDENTIAL_KEY`), behind a credential port | Uses the same pattern as share links (`packages/core/src/shares.ts:87-117`). EU D1. No new product.                                                            | No                                                              | **Yes, for the MVP**                                                     |
| B. Cloudflare Secrets Store                                                                                    | Account-level secrets, created by dashboard or API, read through a deploy-time binding. The Worker cannot file a new token per connection on the request path. | Included with the account, but the operating model does not fit | No                                                                       |
| C. A Worker secret per connection via `wrangler secret put`                                                    | Redeploy to change a token. Tokens end up in the Worker environment. Does not scale past a handful, and the UI cannot do it.                                   | No                                                              | No                                                                       |
| D. Azure Key Vault                                                                                             | Documented as the Azure-phase home for the existing Worker secrets (`docs/deploy-azure.md:22`). No client in the repo. Cross-cloud from the Worker.            | Yes. Needs approval.                                            | Later, as the adapter behind the same port, when the Azure phase is real |

## 2. OAuth or token

| Option                         | Recommendation                                                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| A. Service token (bearer) only | **Yes.** Outline's own MCP accepts an API key as `Authorization: Bearer`. Enough for a first real server once Tony names the host. |
| B. OAuth only                  | No. Redirect URI, client id, and refresh, before any host is confirmed.                                                            |
| C. Both in the MVP             | No. Two lifecycles.                                                                                                                |

Outlook or Microsoft 365 needs OAuth and is therefore not a connection the MVP can finish. The card may exist only after someone has a token-based server. It is not seeded.

## 3. How the Worker reaches MCP servers

| Option                                                                                                                                                                      | Recommendation                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| A. Remote HTTPS only: streamable HTTP and SSE. Admin allowlist of origins, empty at first. Reject private IPs, IP literals, credentialled URLs, and redirects off the list. | **Yes**                                                                   |
| B. Stdio or a local process                                                                                                                                                 | No. A Worker cannot own that process, and it would be new infrastructure. |
| C. Any public host                                                                                                                                                          | No.                                                                       |

Allowed domains: none until you name them. Please send origins, not tokens.

## 4. Which example connections exist and are reachable

No live call was made.

| Name                            | Verdict                                                                                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Amaris Wiki / Outline           | Outline the product has an official `/mcp` endpoint (OAuth, or a bearer API key). This repo has no Amaris host. Not reachable from here. |
| Collective Second Brain         | Not in the repo. Not a confirmed server.                                                                                                 |
| Metis                           | Not in the repo. A public Metis project is local-only and would not run on the Worker.                                                   |
| MCP Smart                       | Not found.                                                                                                                               |
| Outlook / Microsoft 365         | Not connected. Entra sign-in is a design note, not code, and it does not include Graph or MCP.                                           |
| CRM                             | Not named, not connected.                                                                                                                |
| Vision Video Library            | This app. It has no MCP server.                                                                                                          |
| LP Studio                       | Not in the repo.                                                                                                                         |
| Analytics                       | In-app screening analytics only.                                                                                                         |
| Project and case-study database | Not in the repo.                                                                                                                         |
| Recruitment knowledge base      | Not in the repo.                                                                                                                         |

**Recommendation**: Do not seed any of them. Add a host when you provide the origin.

## 5. Who counts as an administrator

Today: role `admin`. The bootstrap email becomes admin on first sign-in (`apps/api/src/routes/auth.ts:63-70`). Other staff are members. There is no separate "authorized user".

| Option                                           | Recommendation                        |
| ------------------------------------------------ | ------------------------------------- |
| A. MVP is admin-only, on the existing admin gate | **Yes**                               |
| B. Named members may manage connections          | Later. Needs a grant. Not this build. |

## 6. Client-facing profile must not leak internal material

There is no client-facing AI answer in the product today, so there is nothing to filter yet.

| Option                                                                                                                                           | Recommendation                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| A. The connection cannot be marked client-facing. No viewer, member, or public route reads connections. No workflow calls them. Profiles are V2. | **Yes.** The guarantee is that the path does not exist. |
| B. Rely on the model to withhold internal notes, raw transcripts, restricted pages, and unapproved client data                                   | No.                                                     |

When a client-facing profile is built, it should be an allowlist of approved items, default empty, with a test that a fixture marked internal is absent from the output. That test belongs to that later release.

## 9. Where domains and retention sit

| Option                                                                                            | Recommendation               |
| ------------------------------------------------------------------------------------------------- | ---------------------------- |
| A. Move the existing editors into Privacy and security. Old tab links open them. One writer each. | **Yes**                      |
| B. Leave the editors on the old tabs and only describe them in the new section                    | Two places to learn. Weaker. |
