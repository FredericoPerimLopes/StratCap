# Fee Management

A user records a management fee or carried interest calculation for a fund and reads back how it was calculated.

## Sub-features

- `fee-dashboard` at `/fee-management`. Summary tiles, the **Fee Calculations** table, and the **Working** trail behind each row.
- `fee-calculation-create` from the form at `/fee-management/calculations/new`.
- `fee-postings` (not driven). The Postings tab lists postings the dashboard derives from calculations, not records the API returns.

## How to get to it (user POV)

- Sidebar: `Fee Management` (route `/fee-management`).
- **Run Calculation** on the dashboard opens the form. The form is also at `/fee-management/calculations/new`. `/fee-management/calculation` renders the same form.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **Management fee.** `$S/ui "$RUN" open /fee-management/calculations/new set "#fundId" 1 set "#periodStartDate" 2026-07-01 set "#periodEndDate" 2026-09-30 click "button[type=submit]" wait 2500 report after-fee shot fee-trail`. Expected: `writes: 200 POST /api/fees/funds/1/management-fees/calculate`, a **Management fee calculated** snackbar, and below the form **How this fee was calculated** with Basis `60000000`, Period days `92`, and Gross fee `$302,465.75`. The fee is `basis x rate x days/365`, the rate is a fraction, and both period dates count.
- **Carried interest.** Same, with `set "#feeType" carried_interest`. Expected: `writes: 200 POST /api/fees/funds/1/carried-interest/calculate` and a trail whose first steps are Total returns and Preferred return. On a seeded instance both are `0`, because no capital call is approved or paid and the fund has no investments.
- **Dashboard.** `$S/ui "$RUN" open /fee-management click "::-p-text(Fee Calculations)" wait 800 shot fee-calculations`. The rows show the fund, the period, the basis, the rate, and the amounts. **All Periods** offers the quarters present in the data. The tab label is `Fee Calculations`. `::-p-text(Calculations)` hits the **Pending Calculations** tile instead and changes nothing.
- **Working.** Add `click "::-p-text(Working)" wait 800 shot fee-working`. The modal shows the fund, the period, the headline, and every step with the records it was built from, such as `Commitment 1 — Northwind Pension Plan · 2024-01-15`.
- **Proof.** The **Working** modal is the second view. It reads `metadata.trail` from the stored record through `GET /api/fees/funds/<id>/calculations`, so the trail on screen is the one the API kept.

## Gotchas

- The summary tab's **Fee Revenue Trend** chart and **Fee Composition** pie are static fixtures. They do not come from the calculations.
- **Recent Activity** shows relative times that read `1 hour ago` for minutes-old records. The dates in the table are right.
- Nothing in the UI or the seed creates fee basis data, so a `nav` basis is refused. The `commitments` basis needs no snapshot and is the one the seed can prove.
- The basis counts commitments by `commitmentDate`, not by when the row was entered. Before 2026-12-08 it used `createdAt` and returned a plausible `$0`.
- The Annualized rate step prints the full Decimal, `0.0050410958904109589041`. That is the exact value the fee used.
- `/fee-management/calculations/:id/edit` renders the create form. Calculations are immutable in the API. They are posted, reversed, or trued up instead.
