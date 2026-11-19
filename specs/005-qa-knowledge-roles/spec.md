# QA: Knowledge reading and one place to set a person

**Branch**: `cursor/vision-qa-highs-fd48835` | **Date**: 2026-11-19

## Goal

A file added to Knowledge is either kept, with its reading, or the page says what failed. An admin sets a person's job title and roles in one place. Bid Pipeline stays on the `bid` section.

## Done when

1. A reviewed image is stored before Save. Reloading the page shows that review. Saving it creates the item and removes the draft.
2. Upload and the item page both offer Confidentiality, including `confidential`. A confidential item is hidden from a knowledge holder who is not the owner and not an actual Admin. The owner and an actual Admin still see it. `internal` stays on that same rule.
3. These inputs do not end as a blank success: an image-only PDF, a multi-page PDF, a JPEG, a DOCX whose only content is an image, a PPTX whose only content is an image, a file over 25 MB, and a scan whose script is Cyrillic. Each one shows the reading, or an error on that file. Progress is visible while a reading is in progress.
4. On Users, one dialog sets the job title and one or more existing roles, and saves both together. The job title grants no section. Roles stay the roles from Access. Bid Pipeline, `/bids`, and `/api/bids` answer only when the person holds `bid`. An actual Admin holds every section, including `bid`.
5. Hands-on QA drives the running app with synthetic data and records `QA: PASS` with the command, the exit code, and the screenshot path.
