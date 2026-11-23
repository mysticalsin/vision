# Decision

severity: LOW

Reason: docs and tests only, no behaviour change.

Tony, Nov 19 2026 15:03 BRT, card t1415s5825 via Jarvis, verbatim "Keep today's Manager default for new users" and "Internal-only videos are visible to every signed-in member". Those defaults are already what the code does. The constitution records them. Characterization tests pin them. No route, query, role mapping, or migration changes.

The cleared internal row alone left a rights mutant alive: hide an unreviewed internal row, and hide a published video with no `video_rights` row, and the cleared-row test still passed. Two tests next to it pin both cases for a Manager.
