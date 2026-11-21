# Contract: company facts

All paths require a signed-in user who holds `bid`. Without `bid`, 404. Without a session, 401.

## `GET /api/bids/facts`

Facts the caller may manage. Platform admin receives every fact. Anyone else receives facts whose owner section they hold.

```json
{
  "facts": [
    {
      "id": "…",
      "company": "mantu",
      "kind": "fact",
      "subject": "legal_name",
      "value": "…",
      "source": "…",
      "ownerSection": "bid.qualify",
      "verifiedAt": null,
      "reviewDueAt": 1700000000000,
      "overdue": true,
      "updatedAt": 1700000000000
    }
  ]
}
```

## `GET /api/bids/facts/overdue`

The same shape, limited to facts with `reviewDueAt` before the server clock.

## `POST /api/bids/facts`

Body: `company`, `kind`, `subject`, `value`, `source`, `ownerSection`, `reviewDueAt`.

- 201 and `{ "fact": { … } }` when stored.
- 400 when the value is not in the source, or a field is not allowed.
- 403 when the caller does not hold `ownerSection` and does not hold platform admin.
- 409 when that company, kind and subject already exist for that owner section.

`verifiedAt` is null until verify.

## `GET /api/bids/facts/:id`

`{ "fact": { … }, "revisions": [ { "previousValue": "…", "changedBy": { "id": "…", "email": "…" }, "changedAt": 1700000000000 } ] }`

404 when the id is unknown or the caller cannot manage it. The status and the body are the same in both cases.

## `PATCH /api/bids/facts/:id`

Body may include `value`, `source`, `reviewDueAt`. At least one. The resulting value must occur in the resulting source.

A value change appends a revision and clears `verifiedAt`. 404 as on the read.

## `POST /api/bids/facts/:id/verify`

Sets `verifiedAt` to the server clock. Does not append a revision. 404 as on the read.
