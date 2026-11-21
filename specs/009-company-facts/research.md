# Research: Company facts register

## Decision: owner is a section

The access model already grants sections. A second owner-user column would be another permission system. The section is the owner. Platform admin is the existing override.

## Decision: the value is a substring of the source

A later claim check asks whether a value occurs in a cited span. The register uses that rule now, in the domain and in a SQL `instr` check, so a row cannot be stored that the checker would reject.

## Decision: no Refine package

Knowledge already recorded this. The resource methods are `getList`, `getOne`, `create`, `update` and `verify`. React Query caches them. Adding `@refinedev/core` would be a second UI runtime.

## Decision: migration 0015

0010 is access. 0011 is knowledge. 0012 and 0013 are reserved by another change. 0014 is reserved by retention. The next free number this slice may use is 0015.

## Alternatives rejected

- Storing the source only as a knowledge item id. A rate can be typed from a contract that is not in the store yet. The source text is the span.
- A per-user owner. The overdue list would follow employment changes instead of the section that is accountable.
