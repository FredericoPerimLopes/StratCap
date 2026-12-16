# Waterfall and distributions

A manager calculates a fund's waterfall, and creates and approves a distribution that splits an amount across the investors.

## Sub-features

- `waterfall-calculate` from the page, saved with one distribution event per investor.
- `waterfall-approve`.
- `distribution-create`, which calculates each investor's share, and `distribution-approve` (see [governance-and-approvals.md](governance-and-approvals.md) when maker-checker is on).

## How to get to it (user POV)

- Sidebar: `Waterfall` (route `/waterfall`), and `Calculation History` (route `/waterfall/history`).
- Sidebar: `Capital Activities`, then a distribution (route `/capital-activities/<id>`).

## Driving it

Preconditions: launched, and `$S/distribution-to-payment "$RUN" --amount 90.00` run once (AGF2, fund 2, then has three investors with equal commitments). Sign in as the admin.

- **Calculate.** `$S/ui "$RUN" open /waterfall set "#wf-fund" 2 fill "#wf-amount" 300000 set "#wf-date" 2026-12-16 click "::-p-text(Calculate Waterfall)" wait 3000 report calculated text`. Expected: `writes: 201 POST /api/waterfall/calculate`, and the text has `Calculation validated.`, `LP Total $240,000.00` and `GP Total $60,000.00`.
- **Per investor.** `$S/api "$RUN" GET /api/waterfall/1/distributions`: three rows of `distributionAmount` `80000.00`. The two non-US investors have `withholdingAmount` `12000.00` and `netDistribution` `68000.00`.
- **Approve.** `$S/api "$RUN" --as manager POST /api/waterfall/1/approve '{}'` answers `200` with `"status": "approved"`.
- **A distribution.** `$S/ui "$RUN" open /capital-activities/2 text`. The text has `Total Amount $90.00`, `3 allocations · $90.00 allocated` and `$30.00` for each investor.

## Gotchas

- Without an amount the calculate button sends nothing and the page still reads `ok`: `report` shows `writes: none`.
- A distribution of `100.00` over three equal investors stores `33.33` each, `99.99` in all, and its page reads `$99.99 allocated` under `Total Amount $100.00`. That is a known bug, not the expected result.
- Return of capital is split by called capital: a fund whose commitments have nothing called answers `400` to any `returnOfCapital` above `0.00`. Put the amount in `gain`.
