# Investors

A user lists investors, searches them, creates one, and opens one.

## Sub-features

- `investors-list` and `investors-search`.
- `investor-create` from the form.
- `investor-detail`.
- `investor-edit`, `investor-delete` and `investor-transfer` (not driven yet).

## How to get to it (user POV)

- Sidebar: `Investors` (route `/investors`).
- `Add Investor` opens a dialog on `/investors`. The same form as a page is `/investors/new`, which the recipe below drives.
- A row links to `/investors/<id>`.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **List and search.** `$S/ui "$RUN" open /investors count "table tbody tr" fill 'input[placeholder="Search investors..."]' Helios wait 800 count "table tbody tr"`. The counts are 4, then 1.
- **Create.** `$S/ui "$RUN" open /investors/new fill "input[name=name]" "Orion Insurance Group" fill "input[name=legalName]" "Orion Insurance Group" fill "input[name=domicile]" GB click "button[type=submit]" wait 3000 report after-create`. Expected: `after-create -> /investors` and `writes: 201 POST /api/investors`.
- **Detail.** `$S/ui "$RUN" open /investors/1 text`. The text has `Northwind Pension Plan`, `Domicile US` and the KYC and AML review state.
- **Proof.** `$S/snapshot "$RUN" after-create`: `InvestorEntities` has one more row.
- **Who may create.** `$S/api "$RUN" --as analyst POST /api/investors '{"name":"A","legalName":"A LLC","type":"institution","domicile":"US"}'` answers `201`. The same call `--as viewer` answers `403`.

## Gotchas

- The API wraps this list as `data.investors`; funds use `data` directly.
