# Contract: inert screening message (H1.b)

Check id `H1.b`, area `xss`, severity `high`. The check is not removed and is not easier to pass.

## Unverified landing

`GET /api/public/s/{token}` with no viewer session.

- Status 200 for an active screening.
- `content-type` matches `^application/json`.
- `x-content-type-options` is `nosniff`.
- The JSON object has no `message` field. Reading it must not throw.

## Verified reel

`GET /api/public/s/{token}/reel` after the invited viewer verifies.

- `content-type` matches `^application/json`.
- `x-content-type-options` is `nosniff`.
- `message` is a string.
- `message` includes the literal `<img src=x` when that text was in the sender's message.

H1.b passes only when the landing clauses and the reel clauses all hold. A missing string, a non-JSON content type, a missing nosniff header, or a stripped payload fails the check. It does not abort the process.
