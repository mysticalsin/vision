# Done when: confirm a knowledge item before it is stored

- [x] POST without a title or confidentiality returns 400 before any row or storage write.
- [x] A picked plain file reaches Uploaded. The request sends a title, taken from the filename when the field is empty, and the confidentiality already on the form.
- [x] The default is 'internal'.
