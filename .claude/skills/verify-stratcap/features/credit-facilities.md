# Credit Facilities

A user lists a fund's credit lines, creates one, edits it, and draws down or pays down against it. Create, edit and list work. Drawdown and paydown do not yet (phase 2 of the credit facility plan).

## Sub-features

- `credit-facility-list` at `/credit-facilities`.
- `credit-facility-create` and `credit-facility-edit` from the form.
- `credit-facility-drawdown` and `credit-facility-paydown` against an existing facility (not working yet).

## How to get to it (user POV)

- Sidebar: `Credit Facilities` (route `/credit-facilities`).
- The `New Facility` button opens `/credit-facilities/new`. The pencil on a row opens `/credit-facilities/<id>/edit`.
- The drawdown and paydown buttons on a row open `/credit-facilities/<id>/drawdown` and `/credit-facilities/<id>/paydown`.

## Units

- The form takes rates in percent. The API stores and returns fractions: `0.0655` is 6.55%.
- A floating facility stores its all-in rate in `interestRate` (benchmark fixing plus margin), the margin in `margin`, and the benchmark's name in `benchmarkRate`. The form shows the fixing as the all-in rate less the margin.
- The upfront fee is charged once on the commitment at close, and on each later increase of the commitment, on the increase only. Each charge is a row in the facility's `upfrontFees`.

## Driving it with ui

Preconditions: launched, seeded, signed in. The seed adds `Aurora Sub Line` on AGF1: $50,000,000, SOFR + 2.25% at 6.55% all-in, 0.25% commitment fee, 0.25% upfront fee.

- **List.** `$S/ui "$RUN" open /credit-facilities text`. Expected: `ok`, the row `Aurora Sub Line` with `Subscription Line`, `First Harbor Bank`, `Aurora Growth Fund I` and `$50,000,000.00`.
- **Create.** `$S/ui "$RUN" open /credit-facilities/new wait 1000 click "#fundId" wait 300 click 'li[data-value="2"]' fill "#facilityName" "Aurora II Sub Line" fill "#lender" "Northbridge Capital" fill "#totalCommitment" 75000000 set "#effectiveDate" 2026-03-01 set "#maturityDate" 2029-03-01 fill "#benchmarkFixing" 4.3 fill "#margin" 2.1 fill "#commitmentFeeRate" 0.3 fill "#upfrontFeeRate" 0.2 click "button[type=submit]" wait 2000 report cf-create text`. Expected: `writes: 201 POST /api/credit-facilities`, the route `/credit-facilities` and `Credit facility created`.
- **Edit with an increase.** `$S/ui "$RUN" open /credit-facilities/1/edit wait 1500 fill "#totalCommitment" 60000000 click "button[type=submit]" wait 2000 report cf-edit`. Expected: `writes: 200 PUT /api/credit-facilities/1`.
- **Refusal.** The create steps with `set "#maturityDate" 2025-03-01`. Expected: `writes: none` and `Maturity date must be after the effective date`.
- **Proof.**
  - After create, `$S/api "$RUN" GET "/api/credit-facilities?fundId=2"` has `interestRate` `0.064000`, `margin` `0.021000`, `commitmentFeeRate` `0.003000`, and one `upfrontFees` row with `basis` `75000000.00`, `amount` `150000.00` and `reason` `close`.
  - After the edit, `$S/api "$RUN" GET /api/credit-facilities/1` has `totalCommitment` and `availableAmount` at `60000000.00`, and a second `upfrontFees` row with `basis` `10000000.00`, `amount` `25000.00` and `reason` `increase`.
- **Drawdown and paydown.** `$S/ui "$RUN" open /credit-facilities/1/drawdown wait 1500 report dd-open text`. Expected today: the page reads only `Loading...`.

## Gotchas

- The API refuses a commitment below the outstanding balance with `400`, and ignores `outstandingBalance` and `availableAmount` in a request body. Balances change only through drawdowns and paydowns.
- Deleting a fund that has a facility is refused (`ON DELETE RESTRICT`).
- MUI selects have an id on the visible combobox: click `#fundId`, then `li[data-value=<fund id>]`.
- Drawdown and paydown pages read `useParams().facilityId`, but the route's param is `:id`. They also call `/drawdowns/validate`, `/drawdowns/request`, `/borrowing-base/current`, `/interest/outstanding` and `/paydowns/preview`, which do not exist. Phase 2 replaces them.
- There is no facility detail page yet, so the list has no View action.
- Interest and commitment fee accruals are calculated, but `FeeService.createFee` only logs them, so nothing is stored.
