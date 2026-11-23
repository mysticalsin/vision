# Untangle decision log: deploy-migration-list

Scope is the two files the rebased PR touched. Comments and tests were not swept. No screen changes, so unslop was not applied. This repo is not a Refine app, so no resource or changeset was added.

- Keep `Watching as` as one assertion with no width branch.
  - The rebased spec hid the line below 640px. The component no longer hides it. A width branch would be a special case for a layout that commit `3134d0d` removed, and it would have to change again whenever the breakpoint class changes.
  - The phone describe already owns the 390px layout. The side-by-side test runs on the desktop projects. A skip below 1024px would be a second copy of the `lg` breakpoint that those projects do not hit.
- Keep one sentence as the list of migration files.
  - The paragraph and `packages/db/migrations/*.sql` name the same set. They change together, and the sentence is the only docs list. Extending it is the link. A second "apply before deploy" sentence would restate the next paragraph, so it goes.
