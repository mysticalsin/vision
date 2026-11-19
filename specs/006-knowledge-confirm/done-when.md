# Done when: confirm a knowledge item before it is stored

- [x] POST without a title or confidentiality returns 400 before any row or storage write.
- [x] A missing confidentiality is not filled in as `internal`, on the page or in `readUpload`.
- [x] Save is disabled until a confidentiality is chosen. Nothing is pre-selected.
- [x] Picking a file and then cancelling leaves no row and no stored object.
- [x] An empty title is filled from the filename. The file stays on the card until Save.
