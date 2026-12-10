# Investors

A user lists investors, searches them, creates one, and opens one.

## Sub-features

- `investors-list` and `investors-search`.
- `investor-create` from the form.
- `investor-detail`.
- `investor-edit`.
- `investor-delete` (not driven yet).
- `investor-transfer`: **Transfer a commitment** on `/investors/<id>` opens the 4-step wizard (`/investors/transfers/new?investorId=<id>`), then approve and complete from either investor's Transfers table (`/api/investor-transfers`).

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
- **Transfer a commitment.** On `/investors/<id>`, click **Transfer a commitment** to open the 4-step wizard (`Fund and commitment`, `Transferee` — existing or new investor, `Amount and date` — amount or percentage, `Review` previewing moved commitment, paid-in, distributions and unfunded). Saving creates a `draft` transfer (`201 POST /api/investor-transfers`). On either investor's page, click **Approve** (`POST /api/investor-transfers/<id>/approve`) then **Complete** (`POST /api/investor-transfers/<id>/complete`, manager/admin only). Expected: a proportional slice of commitment, paid-in capital, distributions received and unfunded commitment moves to the transferee (same class), the transferor's commitment is reduced (or `terminated` at 100%), transfer history shows on both investors' pages, and `fundWaterfall.fundCashFlows` reflects the moved share. Refused (`400`/`409`): above transferor's commitment, from a terminated commitment, while an approved-but-unpaid call is outstanding on that commitment, or dated before the commitment's latest completed activity.
- **Proof.** `$S/snapshot "$RUN" after-create`: `InvestorEntities` has one more row.

## Gotchas

- The API wraps this list as `data.investors`; funds use `data` directly.
