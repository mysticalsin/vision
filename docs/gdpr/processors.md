# Processors register

Who processes personal data for Vision, for what, where, and under which contract. Keep it current. Review whenever a service is added or a region changes.

Links were not fetched when this was written (no network review). Check each before you rely on it.

## Controller

Mantu Group. Contact: the address in `PRIVACY_CONTACT_EMAIL` (default `privacy@mantu.com`). DPO: (name, to be filled).

## Processors in use

### Cloudflare, Inc.

| Item | Detail |
|---|---|
| Role | Processor (hosting and platform) |
| Services used | Workers (API and web app), D1 (database), R2 (video and file storage), Vectorize (search vectors), Workers AI (analysis, transcription, embeddings), Workflows (processing), Containers (media processing), Email Service (outgoing mail, once a domain exists), DNS and Registrar |
| Data | Staff email, name, role. Viewer email, domain and viewing activity. Shortened IP addresses. Videos, transcripts, on-screen text (may contain personal data). Email content in transit. |
| Contract | Cloudflare Customer DPA, with Standard Contractual Clauses for transfers. Customer DPA: https://www.cloudflare.com/cloudflare-customer-dpa/ . GDPR information: https://www.cloudflare.com/gdpr/introduction/ |
| Where data rests | D1 created with `--jurisdiction eu`. R2 bucket created with `--jurisdiction eu`. See [deploy-cloudflare.md](../deploy-cloudflare.md). |
| Where requests are handled | The nearest Cloudflare edge location, which can be outside the EU. Covered by the DPA and SCCs. |
| Sub-processors | Cloudflare publishes its list. Subscribe to change notices. |

### Cloudflare Zero Trust (Access, One-time PIN)

Part of the same Cloudflare contract, listed on its own because it holds data Vision cannot erase. While `AUTH_PROVIDER=cloudflare-access` (the deployed setting), every staff member and every external viewer proves their email through Cloudflare Access before Vision starts a session.

| Item | Detail |
|---|---|
| Role | Processor (sign-in) |
| Data | The email address, the one-time PIN it sends, the IP address and user agent of each sign-in attempt, the time and outcome. For viewers, the screening link itself: the share token is part of the path Access redirects through (`/auth/s/<token>`), so it appears in Access's logs. A `CF_Authorization` cookie (the Access session, 30 minutes) is set on the browser. |
| Where it is kept | Cloudflare's Zero Trust authentication logs and Access user records, under Cloudflare's own retention schedule. Vision does not hold or control these logs. Zero Trust is a global service: the EU jurisdiction on D1 and R2 does not apply to it. |
| Retention | Set by Cloudflare. Read the current period in the Zero Trust dashboard (Logs, Access) and write it in the change log below. Vision's own 24-month rules do not reach it. |
| Erasure | Not covered by the Vision Privacy tool. See [dsar-procedure.md](dsar-procedure.md#cloudflare-access-logs). |
| Contract | The Cloudflare Customer DPA above. |

**What the EU jurisdiction does and does not cover.** D1 and R2 keep data at rest in the EU. A Worker runs wherever the request lands. Cloudflare Containers: `apps/api/wrangler.jsonc` sets `constraints.jurisdiction: "eu"` on the media container, so instances run only in EU regions (confirmed in the Task 28 deployment). Workers AI and Vectorize are the exceptions, see below.

### Demo-phase exception: Workers AI and Vectorize

Workers AI has no EU-only processing guarantee. Vectorize holds embeddings, which are derived from transcripts and screen text, and carries no EU guarantee in this setup either.

Rule while `AI_PROVIDER=workers-ai`:

- Process **only non-confidential demo videos**. No customer-confidential footage, no videos naming real customers unless the customer agreed.
- Before confidential content is allowed, switch the `Ai` and `SearchIndex` ports to Azure OpenAI (EU Data Zone) and pgvector or Azure AI Search ([deploy-azure.md](../deploy-azure.md)).

Cloudflare states that Workers AI does not use customer content to train its models. Confirm the current wording in the Workers AI documentation before relying on it.

## Processors planned

### Microsoft Corporation (Azure, Entra ID)

| Item | Detail |
|---|---|
| Role | Processor |
| Status | Not used yet. Added with the Azure move. |
| Services | Container Apps and Jobs, Azure Database for PostgreSQL, Blob Storage, Azure OpenAI (EU Data Zone), Azure Communication Services Email, Service Bus or Durable Functions, Key Vault, Log Analytics, Entra ID |
| Contract | Microsoft Products and Services Data Protection Addendum (DPA): https://www.microsoft.com/licensing/docs/view/Microsoft-Products-and-Services-Data-Protection-Addendum-DPA . Mantu may already hold terms through its enterprise agreement: check with IT. |
| Data location | EU regions, EU Data Zone for Azure OpenAI. Choose the region in the infrastructure code and record it here. |

When Azure goes live: move the rows above to "in use", retire the Cloudflare rows that no longer apply, and update the privacy notice ("Cloudflare hosts the service").

## Not processors

- Mantu staff using Vision act under Mantu's authority.
- Viewers are data subjects, not processors.
- No analytics, advertising, tag manager, font CDN or session replay service is used. Fonts are self-hosted (`@fontsource/space-grotesk`).

## Change log

| Date | Change | By |
|---|---|---|
| 2026-11-04 | First version: Cloudflare in use, Microsoft planned | the controller's product owner |
| 2026-11-05 | Added Cloudflare Zero Trust (Access) as the sign-in processor; the log retention period still has to be read from the dashboard and recorded here | Final-review fixes |
