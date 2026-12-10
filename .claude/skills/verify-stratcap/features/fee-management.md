# Fee Management

A user records a management fee or carried interest calculation for a fund, reads back how it was calculated, and takes a management fee through to investors: posted, billed in a capital call, paid.

## Sub-features

- `fee-dashboard` at `/fee-management`. Summary tiles, the **Fee Calculations** table, and the **Working** trail behind each row.
- `fee-calculation-create` from the form at `/fee-management/calculations/new`.
- `fee-detail`: the modal behind **Working** on a row (also shown under the form after a calculation). Step-down parts, each investor's share, where the fee is billed, the actions for its status, and the trail.
- `fee-billing`: **Post fee**, **Bill in capital call** (new draft call or an existing draft call), **Remove from call**, **Mark paid**, **Reverse fee**, all inside `[data-testid="fee-actions"]`.
- `accrued-carry`: the **Accrued carried interest** panel on the Dashboard tab (`[data-testid="accrued-carry"]`).
- `fee-postings` (not driven). The Postings tab lists postings the dashboard derives from calculations, not records the API returns.

## How to get to it (user POV)

- Sidebar: `Fee Management` (route `/fee-management`).
- **Run Calculation** on the dashboard opens the form. The form is also at `/fee-management/calculations/new`. `/fee-management/calculation` renders the same form.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **Management fee.** `$S/ui "$RUN" open /fee-management/calculations/new set "#fundId" 1 set "#periodStartDate" 2026-07-01 set "#periodEndDate" 2026-09-30 click "button[type=submit]" wait 2500 report after-fee shot fee-trail`. Expected: `writes: 200 POST /api/fees/funds/1/management-fees/calculate`, a **Management fee calculated** snackbar, and below the form **How this fee was calculated** with Basis `60000000`, Period days `92`, and Gross fee `$302,465.75`. The fee is `basis x rate x days/365`, the rate is a fraction, and both period dates count.
- **Carried interest.** Same, with `set "#feeType" carried_interest`. Expected: `writes: 200 POST /api/fees/funds/1/carried-interest/calculate` and a trail from the fund waterfall: cash flows, distributed, return of capital, preferred return, GP catch-up, GP carry split. With nothing distributed the carry is `0`. With `--paid` and a 15,000,000 proposed distribution on 2026-12-09 (`onDistribution`), the carry is `1000000`. With the accrual box ticked (`#isAccrual`) it is accrued carry at value, the same calculation as the dashboard panel below; a distribution amount with it is refused (`400`).
- **Dashboard.** `$S/ui "$RUN" open /fee-management click "::-p-text(Fee Calculations)" wait 800 shot fee-calculations`. The rows show the fund, the period, the basis, the rate, and the amounts. **All Periods** offers the quarters present in the data. The tab label is `Fee Calculations`. `::-p-text(Calculations)` hits the **Pending Calculations** tile instead and changes nothing.
- **Working.** Add `click "::-p-text(Working)" wait 800 shot fee-working`. The modal shows the fund, the period, the headline, and every step with the records it was built from, such as `Commitment 1 — Northwind Pension Plan · 2024-01-15`.
- **Step-down.** On `/funds/1/edit`: `set "#investmentPeriodEnd" 2026-08-15 fill "#postPeriodFeeRate" 1.5 set "#postPeriodFeeBasis" commitments click "button[type=submit]"`. Expected `writes: 200 PATCH /api/funds/1`. The rate is typed as a percent and stored as a fraction (`post_period_fee_rate` `0.0150`). The quarter 2026-07-01 to 2026-09-30 then shows a **Step-down** table with two parts of 46 days: 2.00% through 2026-08-15 and 1.50% from 2026-08-16. With 100,000,000 committed the fee is `$441,095.89` (`252,054.79 + 189,041.10`).
- **Investor shares.** The detail lists one row per commitment and a Total equal to the net fee to the cent. With commitments of 60m, 30m and 10m on AGF1 (add two with `POST /api/commitments`; the seed has one) the shares of 441,095.89 are `264,657.53`, `132,328.77` and `44,109.59`. Rows live in `"FeeCharges"`.
- **Post, then bill in an existing draft call.** `open /fee-management click "::-p-text(Fee Calculations)" wait 1000 click "::-p-text(Working)" wait 1500 click "::-p-xpath(//div[@data-testid='fee-actions']//button[contains(., 'Post fee')])" wait 2000 click "::-p-xpath(//label[contains(., 'Existing draft call')]/input)" wait 500 click "::-p-xpath(//div[@data-testid='fee-actions']//button[contains(., 'Bill in capital call')])" wait 2500 report billed expect "Billed in capital call"`. Expected `writes: 200 POST /api/fees/calculations/1/bill`, the fee `billed` with `capital_activity_id` set, each `"CapitalAllocations"` row's `allocation_amount` raised by its share with the share in `fee_amount`, the call's `fee_amount` and `total_amount` raised by the fee, and investors that had no allocation on the call given one. Needs the seed without `--paid` (a draft call).
- **Bill in a new draft call.** Leave the radio on **New draft call for this fee**, set `#billEventDate` and `#billDueDate`, click the same button. A draft call `FEE-<calculation id>` appears with one allocation per investor and no base amount.
- **Bill from the call form.** `/capital-activities/new` lists the fund's posted, unbilled fees under **Management fees to bill in this call** (`[data-testid="call-fees"]` checkboxes). The Management Fee figure on the form is read-only for a call and is the total of the ticked fees.
- **Paid through the call.** Approve the call and record every allocation's payment in full (see capital-activities.md). After the last payment the fee is `paid`, `paid_at` is that payment's date and `metadata.payment.method` is `capital_call`. Until then it stays `billed` while the paid investors' `"FeeCharges"` rows are already `paid`. The detail reads **Paid through capital call CC-2026-001** and **Paid on <date>**.
- **Mark paid.** On a posted, unbilled fee: `fill "#feePaidReference" "WIRE-778" click "::-p-xpath(//div[@data-testid='fee-actions']//button[normalize-space()='Mark paid'])"`. Expected `writes: 200 POST /api/fees/calculations/<id>/mark-paid` and **from fund cash (WIRE-778)** on the detail. Needs the manager or admin role.
- **Remove from call.** On a billed fee whose call is still a draft: **Remove from call**. Expected `writes: 200 POST /api/fees/calculations/<id>/unbill`, the fee `posted` again, the shares taken back off the allocations, and a call that was created only for the fee deleted.
- **Accrued carry.** `open /fee-management wait 1500 set "#accrualFundId" 1 set "#accrualAsOf" 2026-12-09 click "::-p-text(Calculate accrued carry)" wait 3000 report accrued click "::-p-text(Show working)"`. Expected `writes: 200 POST /api/fees/funds/1/carried-interest/calculate` and five figures: accrued carry, portfolio at value, uninvested cash, carry at liquidation, already distributed. Worked case: 10,441,095.89 paid in on a call dated 2026-02-01, one investment at cost 8,000,000 valued 20,000,000, 441,095.89 of fees paid: uninvested cash `2,000,000.00`, liquidation `22,000,000.00`, preferred return 8% simple for 311 days `711,710.87`, accrued carry `$2,311,780.82` (20% of the 11,558,904.11 profit).
- **Proof.** The **Working** modal is the second view. It reads `metadata.trail` from the stored record through `GET /api/fees/funds/<id>/calculations`, so the trail on screen is the one the API kept.

## Gotchas

- The summary tab's **Fee Revenue Trend** chart and **Fee Composition** pie are static fixtures. They do not come from the calculations.
- **Recent Activity** shows relative times that read `1 hour ago` for minutes-old records. The dates in the table are right.
- A `nav` basis uses an entered NAV snapshot if there is one, otherwise the fund's recorded portfolio value on the period end (record an investment on the fund page first, or it is refused). The `commitments` basis counts active and suspended commitments only.
- The row buttons in the Fee Calculations table are also labelled **Bill in capital call** and **Post**. With the modal open, scope the click to `[data-testid="fee-actions"]` or it lands on the row behind the modal and nothing is sent.
- Rows are sorted by period end, so `(//button[normalize-space()='Working'])[1]` is not always the newest calculation. An accrued carry dated today usually comes first.
- A fee is billed once (`409` on a second bill). A billed fee cannot be reversed or marked paid (`409`): remove it from its draft call first. Cancelling or deleting the call puts its fees back to `posted`. A paid fee cannot be reversed.
- A typed `feeAmount` on a capital call is refused (`400`) unless it equals the fees billed in it; `0` is accepted on a new call.
- Fees count against the unfunded commitment unless the fund is set to call them outside commitment (the checkbox at the bottom of the fund form). Inside commitment, a share that would take an investor past its unfunded commitment refuses the bill (`400`).
- An accrual management fee can be posted but never billed or marked paid.
- A fund's period is charged once: a management fee overlapping an earlier one that is not reversed is refused (`409`). Posted and reversed fees are final, so offsets on them are refused (`409`).
- The basis counts commitments by `commitmentDate`, not by when the row was entered. Before 2026-12-08 it used `createdAt` and returned a plausible `$0`.
- The Annualized rate step prints the full Decimal, `0.0050410958904109589041`. That is the exact value the fee used.
- `/fee-management/calculations/:id/edit` renders the create form. Calculations are immutable in the API. They are posted, reversed, or trued up instead.
