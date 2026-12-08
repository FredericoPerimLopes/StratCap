# Fund families

A user lists fund families and creates one.

## Sub-features

- `families-list`.
- `family-create`.
- `family-edit`.
- `family-detail`, `family-configuration` (not driven yet).

## How to get to it (user POV)

- Sidebar: `Fund Management` then `Fund Families` (route `/fund-families`).
- `New Fund Family` opens `/fund-families/new`.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **List.** `$S/ui "$RUN" open /fund-families count "table tbody tr" text`. The count is 1 and the row names `Aurora Capital Partners`.
- **Create.** `$S/ui "$RUN" open /fund-families/new fill "#name" "Boreal Capital" fill "#code" BCP fill "#managementCompany" "Boreal GP Ltd" set "#fiscalYearEnd" 2026-12-31 click "button[type=submit]" wait 1500 report after-create text`. Expected: `writes: 201 POST /api/fund-families`, route `/fund-families`, and the text `Fund family created`.
- **Proof.** `$S/snapshot "$RUN" after-create`: `FundFamilies` has one more row. `$S/api "$RUN" GET /api/fund-families/<id>` shows `"fiscalYearEnd": "12-31"`.
- **Edit.** `$S/ui "$RUN" open /fund-families/1/edit wait 1500 click "button[type=submit]" wait 1500 report after-edit`. Expected: `writes: 200 PATCH /api/fund-families/1`, route `/fund-families`, and no new row.
- **Refusal.** Create again with code `BCP`. Expected: `writes: 500 POST /api/fund-families (Validation error)` and the page shows `Validation error`.

## Gotchas

- The API stores `fiscalYearEnd` as `MM-DD`. The form sends the month and day of its date field, and an edit shows the stored value in the current year.
- A duplicate code answers `500 Validation error`, not a 4xx with the field name.
- The four tiles above the list are literals, not data.
