# Fund families

A user lists fund families and creates one.

## Sub-features

- `families-list`.
- `family-create`.
- `family-detail`, `family-edit`, `family-configuration` (not driven yet).

## How to get to it (user POV)

- Sidebar: `Fund Management` then `Fund Families` (route `/fund-families`).
- `New Fund Family` opens `/fund-families/new`.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **List.** `$S/ui "$RUN" open /fund-families count "table tbody tr" text`. The count is 1 and the row names `Aurora Capital Partners`.
- **Create.** `$S/ui "$RUN" open /fund-families/new fill "#name" "Boreal Capital" fill "#code" BCP fill "#managementCompany" "Boreal GP Ltd" set "#fiscalYearEnd" 2026-12-31 click "button[type=submit]" wait 3000 report after-create`. Expected: `writes: 201 POST /api/fund-families`, then a redirect to the list.
- **Proof.** `$S/snapshot "$RUN" after-create`: `FundFamilies` has one more row.

## Gotchas

- **Create fails today** with `400`: an empty Description is refused, and `fiscalYearEnd` must be `MM-DD` while the date field can only send `YYYY-MM-DD`. There is no input that works.
- The four tiles above the list are literals, not data.
