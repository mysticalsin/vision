# Plan debate: Send a bid

Risk: high. An external send and a privacy boundary. No new provider.

| Role      | Round 1                                                                         |
| --------- | ------------------------------------------------------------------------------- |
| Optimist  | The existing mailer and a confirmation screen are enough.                      |
| Pessimist | OBJECT. The points below are for Devin or Sentinel. Sign-off is not this file. |
| Realist   | Build only the answers in this file. Do not treat that as their acceptance.    |

## Optimist

`Mailer.send` already takes a recipient and a text body. Dev and e2e already use the outbox, so a test can prove the message without delivering it. The 409 for an open field already exists. Showing the text and requiring its hash is a small addition on the bid page.

## Pessimist — for Devin or Sentinel to sign

Sign-off: NOT RUN.

These are the points a send off this machine has to clear. The plan's answer is under each one. Signing this section is a separate act. This file does not sign it.

1. The existing mailer can send a body. It cannot attach a file. Do not add a provider, a binding, a from address, or a domain in this change, and do not switch `MAILER`.
   Answer: the plan uses `deps.mailer` only. Worker wiring and `MAILER` stay as they are. Cost is unchanged: no per-message price is recorded in the repo, and this slice spends nothing.

2. A button in the browser is not the confirmation. The server rebuilds the document and sends only when `confirm` is true and the hash matches that text.
   Answer: preview does not send. A missing or stale hash returns 400 and does not call the mailer.

3. Recipients are only the strings in the request. No address book, and no query of Knowledge, facts, or users to suggest or fill an address.
   Answer: the page is one text box with autocomplete off and no list. The server parses that array and nothing else.

4. The body is the title, the company label, and each field's label and value. It does not include a citation id, a fact source, an owner section, the raw RFP, or a Knowledge item.
   Answer: `bidDocument` takes those fields and no other input. HTML is the escaped text, with no link and no image.

5. An open field still returns 409, the same sentence as export, and the mailer is not called.
   Answer: send and preview both use the export check.

6. Only `bid` can send. Anyone else gets 404, as with the rest of the pipeline.
   Answer: `/send` and `/send/preview` go through `bidAccess`.

7. One append-only audit row per message that was sent: who, when, the recipient domain, and the document hash. Not the local part and not the body. The daily job already deletes old `audit_log` rows. This slice does not exempt `bid.send` and does not add a purge. Whether that existing deletion is acceptable for an external send is part of this sign-off.
   Answer: metadata is `{ domain, documentHash }` after `mailer.send` returns. No new table.

8. No automatic, scheduled, or retried send. A throw stops the loop. The failed address is not tried again, and later addresses in that request are not sent.
   Answer: one `await mailer.send` per recipient, then audit. The catch does not call `send` again.

9. A rate limit runs before any send in the request. Over the limit, that request sends nothing.
   Answer: 10 messages per person per hour, counted after the hash matches and before the first send.

10. Tests and hands-on QA use `.invalid` recipients only. They must not deliver mail.
    Answer: unit tests reject any other suffix in the stub. The e2e reads `dev_outbox` for `buyer@test.invalid`. The outbox does not open a connection.

## Realist

The build follows the answers above. Round 1 does not close with AGREED, because the pessimist sign-off is NOT RUN. There is no second round until Devin or Sentinel signs the section above.

CONSENSUS: the answers are what will be built. Devin or Sentinel sign-off: NOT RUN.
