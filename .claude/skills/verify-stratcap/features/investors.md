# Investors

A user lists investors, searches them, creates one, and opens one.

## Sub-features

- `investors-list` and `investors-search`.
- `investor-create` from the form.
- `investor-detail`.
- `investor-edit`.
- `investor-delete` and `investor-transfer` (not driven yet).

## How to get to it (user POV)

- Sidebar: `Investors` (route `/investors`).
- `Add Investor` opens `/investors/new`.
- A row's eye icon opens `/investors/<id>`.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **List and search.** `$S/ui "$RUN" open /investors count "table tbody tr" fill 'input[placeholder="Search investors..."]' Helios wait 800 count "table tbody tr"`. The counts are 4, then 1.
- **Create.** `$S/ui "$RUN" open /investors/new fill "input[name=name]" "Orion Insurance Group" fill "input[name=legalName]" "Orion Insurance Group" fill "input[name=domicile]" GB click "button[type=submit]" wait 1500 report after-create text`. Expected: `writes: 201 POST /api/investors`, route `/investors`, and the text `Investor created`.
- **Edit.** `$S/ui "$RUN" open /investors/1/edit wait 1500 click "button[type=submit]" wait 1500 report after-edit`. Expected: `writes: 200 PATCH /api/investors/1`, route `/investors`, and no new row. Clearing a filled optional field saves it as `null`.
- **Detail.** `$S/ui "$RUN" open /investors/1 wait 1500 text`. Expected: `Northwind Pension Plan`, `Domicile US`, the type, the two flags and the created date, with `Back` and `Edit`.
- **Proof.** `$S/snapshot "$RUN" after-create`: `InvestorEntities` has one more row.

## Gotchas

- The API wraps this list as `data.investors`; funds use `data` directly.
