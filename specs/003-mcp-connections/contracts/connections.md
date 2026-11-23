# Contract: MCP connections

Admin only. Mounted under `/api/admin/*`, so a non-admin is rejected by `requireAdmin` before the handler. JSON body limit stays 64 KiB. Mutating requests need the existing CSRF header and matching Origin. Responses are `Cache-Control: no-store`.

Times are integer epoch milliseconds. The UI formats them. The API does not format them.

The token appears in exactly one place: the request body of create, and the request body of credential replace. It is never in a response, a URL, or an audit row.

## Allowlist

### `GET /api/admin/connections/allowlist`

```json
{ "items": [{ "origin": "https://wiki.example.com", "createdAt": 1763400000000 }] }
```

Empty `items` is a successful empty list, not an error.

### `POST /api/admin/connections/allowlist`

```json
{ "origin": "https://wiki.example.com" }
```

201 with the item. 400 when the origin is not https, has a path, has userinfo, is an IP, or is a private or link-local host. 409 when it exists.

### `DELETE /api/admin/connections/allowlist/:origin`

204. Connections that used that origin are not deleted. A live one moves to `connection_error` and its cached tools are cleared. A disabled one stays disabled and its tools are cleared too.

## Connections

### `GET /api/admin/connections`

```json
{
  "items": [
    {
      "id": "01J...",
      "name": "Example wiki",
      "description": "Synthetic wiki for tests",
      "serverType": "outline",
      "serverUrl": "https://wiki.example.com/mcp",
      "authMethod": "token",
      "status": "not_connected",
      "permission": "read_only",
      "clientFacingAllowed": false,
      "dataSources": ["case_studies"],
      "allowedUses": ["meeting_prep"],
      "responsible": { "id": "01J...", "name": "Ada Admin" },
      "credential": { "set": true, "setAt": 1763400000000 },
      "lastSuccessAt": null,
      "lastRequestAt": null,
      "lastErrorClass": null,
      "tools": [],
      "updatedAt": 1763400000000
    }
  ]
}
```

`credential` is `{ "set": false }` when no token is stored. There is no other credential field.

### `POST /api/admin/connections`

Request:

```json
{
  "name": "Example wiki",
  "description": "Synthetic wiki for tests",
  "serverType": "outline",
  "serverUrl": "https://wiki.example.com/mcp",
  "authMethod": "token",
  "token": "synthetic-token",
  "permission": "read_only",
  "clientFacingAllowed": false,
  "dataSources": ["case_studies"],
  "allowedUses": ["meeting_prep"],
  "responsibleUserId": "01J...",
  "active": true
}
```

201 returns the same shape as a list item. 400 on a bad URL, a non-allowlisted origin, `authMethod` other than `token`, `permission` other than `read_only`, `clientFacingAllowed: true`, or `client_facing` inside `allowedUses`. 400 if the responsible user is not an active admin.

### `PATCH /api/admin/connections/:id`

Same fields as create, all optional, except `token` is not accepted here. Changing `serverUrl` re-checks the allowlist. 404 for an unknown id.

### `PUT /api/admin/connections/:id/credential`

```json
{ "token": "synthetic-token" }
```

200 returns the connection. Status becomes `not_connected` unless it was `disabled`. The body has no token.

### `POST /api/admin/connections/:id/enable`

### `POST /api/admin/connections/:id/disable`

200 returns the connection. Enable from a non-disabled row is 409. Disable from `disabled` is 409.

### `POST /api/admin/connections/:id/test`

200 always when the attempt finished, including a failed attempt. The connection status changes as the state machine says. 409 when status is `disabled`.

```json
{
  "connection": {},
  "result": {
    "id": "01J...",
    "startedAt": 1763400000000,
    "elapsedMs": 840,
    "outcome": "success",
    "call": "tools/list",
    "dataSources": ["case_studies"],
    "toolCount": 2,
    "toolNames": ["search", "read"],
    "permissionIssue": false,
    "authIssue": false,
    "errorClass": null,
    "attribution": {
      "connectionName": "Example wiki",
      "sourceLabel": "Outline",
      "title": null,
      "sourceDate": null,
      "sourceUrl": null,
      "retrievedThrough": "Example wiki",
      "retrievedAt": 1763400000000,
      "missing": ["title", "sourceDate", "sourceUrl"]
    }
  }
}
```

`title`, `sourceDate`, and `sourceUrl` are null when the server did not return a document. `missing` lists those fields. The UI says "not returned". It does not omit them.

`elapsedMs` is present on failure too, including a timeout (the cap is 10 seconds; `errorClass` is `timeout`).

## Errors

The existing error shape `{ "error": { "code", "message" } }`. Messages name the rule ("That host is not on the allowlist") and do not include the token or the upstream body.
