# Contract: Sign-in code slot

## Accept

`consume(id, at)` sets `consumed_at` only when the row is unused and `expires_at > at`. Otherwise it changes nothing and returns false.

## Issue

`issueOtp` calls one store method, `replaceActive(scope, challenge)`, which marks every open row in that slot used and inserts the new row before returning. A second issue that starts only after the first method has returned sees the first code already cleared.

`invalidateActive` and `create` remain for callers that are not issuing a replacement.
