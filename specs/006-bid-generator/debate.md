# Plan debate: Bid Pipeline generator

Risk: high. Migration 0016, permissions, and a share path. The same three reviewers debated this plan with the facts register. Round 2 closed it.

| Role      | Round 1 | Round 2 |
| --------- | ------- | ------- |
| Optimist  | OBJECT  | AGREE   |
| Pessimist | OBJECT  | AGREE   |
| Realist   | OBJECT  | AGREE   |

CONSENSUS: AGREED (359152e4c07f4f64af3a7a4cefaaf5475e3ad31e)

No third round. The blocks that changed this plan:

- Register fields fill only when the fact is verified and the review date is not before now.
- Citations are sliced by the server and are at most 500 characters.
- Always-validate fields have one write, the validate call, and prefill never writes them.
- Only Buyer, Need, Scope and Context are labels. Price, Reference, Start and Certification labels do not map.
- Knowledge passages are read only when the caller holds `knowledge`, and internal items stay hidden from anyone who is not the owner or an actual admin.
- Coverage is derived on each response.
- `/bids` is added to the recognition script policy, and `POST /api/bids` uses the existing large body limit.
- A successful validate sets the field to filled, so the coverage count moves.

## Retention

Decided by Tony, 19 Nov 2026, 14:15 BRT: "Keep company facts and bids until deleted, same as Knowledge."

The daily job does not delete bids. There is no automatic deletion in this slice.

## Share in this slice

Share creates no outbound send. The link is `/bids/:id`, and only a person with `bid` can open it.

Sending a generated bid to an outside client is a later change. It is not this slice.
