# Contract: Privacy and security settings

No new writer for consent, domain lock, email normalisation, or the audit log. This contract is the read side, plus the two saves that already exist, now addressed from the new page.

## Page

`GET /admin/privacy-security` is the SPA route. It is behind the admin loader (`apps/web/src/router.tsx`). Parts are query `part`:

| `part`         | Content                                       |
| -------------- | --------------------------------------------- |
| `cookies`      | Read-only. Default when `part` is absent      |
| `video-access` | Read-only                                     |
| `staff-access` | Existing domains editor                       |
| `email`        | Read-only                                     |
| `retention`    | Existing retention editor                     |
| `consent`      | Read-only receipt list                        |
| `audit`        | Link only. The log remains `GET /admin/audit` |

`/admin/settings?tab=domains` redirects to `/admin/privacy-security?part=staff-access`. Staff access is its own part so the domains editor is not placed inside the read-only video-access text.

`/admin/settings?tab=retention` redirects to `/admin/privacy-security?part=retention`.

## Existing saves (unchanged bodies)

- `PUT /api/admin/settings` with `{ "retentionMonths": 12 }` still updates the one setting and audits `settings.update`.
- Domain create and delete stay on their current routes and audit `allowed_domain.create` and `allowed_domain.delete`.

The new page calls those routes. It does not add `/api/admin/privacy-security/retention`.

## `GET /api/admin/privacy-security`

One read for the parts that are explanatory, so the page does not hardcode a second copy of numbers that can change.

```json
{
  "cookies": {
    "banner": false,
    "trackingCookies": false,
    "trackingWaitsForAllow": true,
    "necessary": [
      {
        "name": "__Host-vision_session",
        "purpose": "Staff session",
        "lifetime": "7 days, or 8 hours idle"
      },
      {
        "name": "__Host-vision_viewer",
        "purpose": "Viewer session",
        "lifetime": "Until the screening ends, or 7 days"
      }
    ]
  },
  "consentRule": {
    "policyVersion": "viewer-analytics-v1",
    "recordsBeforeChoice": false,
    "refusalStopsFutureEvents": true,
    "refusalErasesStoredEvents": true,
    "adminCanDisable": false
  },
  "videoAccess": {
    "editedOn": "screening",
    "emptyLockMeans": "anyone with the link",
    "lockMeans": "exact domains, plus invited addresses"
  },
  "email": {
    "normalises": true,
    "maxCharacters": 254
  },
  "retention": {
    "months": 24,
    "usingDefault": false,
    "appliesTo": ["view events", "audit log"],
    "fixed": [
      { "data": "sign-in codes", "period": "24 hours" },
      { "data": "read notifications", "period": "90 days" },
      { "data": "buyer questions", "period": "90 days, then a scheduled purge" },
      { "data": "calculator entries", "period": "90 days, then deleted fully, once stored" },
      { "data": "champion-brief text", "period": "90 days, then deleted fully, once stored" }
    ]
  }
}
```

`refusalErasesStoredEvents` is true. That flag reports the consent module from PR #7. This payload does not perform the delete. `months` is the resolved view-event setting. `usingDefault` is true when the stored value is missing or illegal, matching `resolveRetentionMonths`. The 90-day buyer-data periods are the target. The scheduled purge is a separate change and is not started by this route.

This payload is assembled by calling the existing resolvers. It is not a new table.

## `GET /api/admin/privacy-security/consents`

Paged like the audit list. Query: `limit`, `cursor`.

```json
{
  "items": [
    {
      "id": "01J...",
      "decidedAt": 1763400000000,
      "analytics": false,
      "policyVersion": "viewer-analytics-v1",
      "viewerId": "01J...",
      "shareId": "01J...",
      "shareTitle": "Synthetic screening"
    }
  ],
  "nextCursor": null
}
```

The viewer's email is included only when the viewer row still has it. After an erase the receipt is already gone, so an erased person does not appear. The list has no delete. 200 with `items: []` when nobody has chosen.

Staff-only. A member is rejected by the admin middleware.
