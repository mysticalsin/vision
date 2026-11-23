# Quickstart: proving the feature

Do not deploy. Do not point the transport at a real server.

## Automated

1. Write the tests named in `tasks.md` for one story.
2. Run that test file and confirm it fails for the missing behaviour.
3. Implement only that story.
4. Run the file again and confirm it passes.
5. After the last story: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`.

The connection tests must use the fake transport. A grep of the test run's configuration should show no external MCP origin.

## Consent

The Cookies part states Tony's rule: a Deny or a withdrawal stops future tracking and erases that viewer's past watch history. That behaviour comes from PR #7. This page is proved only after that pull request has landed. The page must not say that past watch history is kept.

Do not add a test here that expects an event to remain after No, thanks.

## What a person can click, later

Use synthetic data only.

1. Sign in as an administrator. Open Integrations → MCP Connections. The page says there are no connections.
2. Add `https://mcp.example.test` to the allowlist. It will not resolve. That is fine: do not test it against the network. Confirm a non-https origin is rejected.
3. Add a connection with the fake transport enabled in the e2e environment. Status is Not connected. The token is not on screen.
4. Run Test. The fake returns two tools. Status becomes Connected. The result shows milliseconds and "Title: not returned".
5. Disable. Status is Disabled. Enable. Status is Not connected.
6. Open Privacy and security, after PR #7 has landed. Cookies says there is no banner, and that No, thanks stops future tracking and erases that viewer's past watch history.
7. Set the view-event retention to 12 months. The notice says 12 months for viewing activity. Buyer questions are stated as 90 days, then a scheduled purge. Calculator entries and champion-brief text are stated as 90 days, then fully deleted, once those records exist. This click-through does not implement the purge.
8. Open consent records. A fixture refusal is listed. There is no delete control.
9. Sign in as a member. Both new addresses 404, and the network tab shows no connection payload.

## Not part of the proof

- A successful call to Outline, Metis, Outlook, or any host Tony has not put on the allowlist.
- A cookie banner.
- Building the 90-day purge in this feature. The purge is a separate change. The page only states the target.
- A client-facing page that reads a connection.
