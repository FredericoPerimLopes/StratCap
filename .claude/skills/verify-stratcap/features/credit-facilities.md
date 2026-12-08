# Credit Facilities

A user lists a fund's credit lines, creates one, edits it, and draws down or pays down against it. A drawdown is requested, approved, then funded; only funding moves the balances. A payment is recorded, then processed.

## Sub-features

- `credit-facility-list` at `/credit-facilities`.
- `credit-facility-create` and `credit-facility-edit` from the form.
- `credit-facility-detail` at `/credit-facilities/<id>`: what is owed today, drawdown and payment history, upfront fees.
- `credit-facility-drawdown`: request, approve, fund, reject, cancel.
- `credit-facility-paydown`: record, process, cancel.

## How to get to it (user POV)

- Sidebar: `Credit Facilities` (route `/credit-facilities`).
- The `New Facility` button opens `/credit-facilities/new`. The eye on a row opens the detail page, the pencil opens `/credit-facilities/<id>/edit`.
- The drawdown and paydown buttons on a row, and on the detail page, open `/credit-facilities/<id>/drawdown` and `/credit-facilities/<id>/paydown`.
- Approve, Fund, Reject, Process and Cancel are buttons on the history rows of the detail page. All but Approve open a dialog with a `Confirm` button.

## Units

- The form takes rates in percent. The API stores and returns fractions: `0.0655` is 6.55%.
- A floating facility stores its all-in rate in `interestRate` (benchmark fixing plus margin), the margin in `margin`, and the benchmark's name in `benchmarkRate`. The form shows the fixing as the all-in rate less the margin.
- The upfront fee is charged once on the commitment at close, and on each later increase of the commitment, on the increase only. Each charge is a row in the facility's `upfrontFees`.

## What is owed

- Accrual is actual/365, from a day up to but not including the as-of day: interest and utilization fee on the drawn balance, commitment fee on the unused commitment from the effective date until maturity.
- A payment goes to fees, then interest, then principal. The upfront fee is not part of this: it is charged separately.
- A change of rate or commitment applies from the day of the edit (`termsHistory`).
- Funding and payment dates cannot be in the future, before the effective date, or before the latest funding or payment.
- A backdated funding must also fit the commitment in force from that day on. Raising the commitment does not allow a larger draw dated before the raise.
- A terminated facility refuses every edit and a second termination (`400`), and has no Edit button.

## Driving it with ui

Preconditions: launched, seeded, signed in. The seed adds `Aurora Sub Line` on AGF1: $50,000,000, SOFR + 2.25% at 6.55% all-in, 0.25% commitment fee, 0.25% upfront fee.

- **List.** `$S/ui "$RUN" open /credit-facilities text`. Expected: `ok`, the row `Aurora Sub Line` with `Subscription Line`, `First Harbor Bank`, `Aurora Growth Fund I` and `$50,000,000.00`.
- **Create.** `$S/ui "$RUN" open /credit-facilities/new wait 1000 click "#fundId" wait 300 click 'li[data-value="2"]' fill "#facilityName" "Aurora II Sub Line" fill "#lender" "Northbridge Capital" fill "#totalCommitment" 75000000 set "#effectiveDate" 2026-03-01 set "#maturityDate" 2029-03-01 fill "#benchmarkFixing" 4.3 fill "#margin" 2.1 fill "#commitmentFeeRate" 0.3 fill "#upfrontFeeRate" 0.2 click "button[type=submit]" wait 2000 report cf-create text`. Expected: `writes: 201 POST /api/credit-facilities`, the route `/credit-facilities` and `Credit facility created`.
- **Edit with an increase.** `$S/ui "$RUN" open /credit-facilities/1/edit wait 1500 fill "#totalCommitment" 60000000 click "button[type=submit]" wait 2000 report cf-edit`. Expected: `writes: 200 PUT /api/credit-facilities/1`.
- **Refusal.** The create steps with `set "#maturityDate" 2025-03-01`. Expected: `writes: none` and `Maturity date must be after the effective date`.
- **Proof.**
  - After create, `$S/api "$RUN" GET "/api/credit-facilities?fundId=2"` has `interestRate` `0.064000`, `margin` `0.021000`, `commitmentFeeRate` `0.003000`, and one `upfrontFees` row with `basis` `75000000.00`, `amount` `150000.00` and `reason` `close`.
  - After the edit, `$S/api "$RUN" GET /api/credit-facilities/1` has `totalCommitment` and `availableAmount` at `60000000.00`, and a second `upfrontFees` row with `basis` `10000000.00`, `amount` `25000.00` and `reason` `increase`.
- **Draw.** On a freshly seeded facility, before the edit above. `$S/ui "$RUN" open /credit-facilities/1/drawdown wait 1500 fill "#drawdownAmount" 10000000 fill "#purpose" "Bridge capital call" click "button[type=submit]" wait 2500 click '::-p-xpath(//button[.="Approve"])' wait 2000 click '::-p-xpath(//button[.="Fund"])' wait 500 set "#fundingDate" 2026-02-14 click '::-p-xpath(//button[.="Confirm"])' wait 2500 report dd text`. Expected: `201` then two `200` writes, `Outstanding $10,000,000.00`, `Available $40,000,000.00`.
- **Overdraw.** `$S/ui "$RUN" open /credit-facilities/1/drawdown wait 1500 fill "#drawdownAmount" 45000000 fill "#purpose" "Too much" click "button[type=submit]" wait 1000 report dd-over text`. Expected: `writes: none` and `Only $40,000,000.00 is available`. `$S/api "$RUN" POST /api/credit-facilities/drawdowns '{"facilityId":1,"drawdownAmount":"45000000","purpose":"x"}'` answers `400`.
- **Repay.** `$S/ui "$RUN" open /credit-facilities/1/paydown wait 1500 set "#paymentDate" 2026-03-16 fill "#paydownAmount" 1000000 wait 1500 text click "button[type=submit]" wait 2500 click '::-p-xpath(//button[.="Process"])' wait 500 click '::-p-xpath(//button[.="Confirm"])' wait 2500 report pd text`. Expected: the preview and the payment row show fees `$18,493.15`, interest `$53,835.62`, principal `$927,671.23`; then `Outstanding $9,072,328.77`, `Available $40,927,671.23`.

## Gotchas

- The API refuses a commitment below the outstanding balance with `400`, and ignores `outstandingBalance` and `availableAmount` in a request body. Balances change only through drawdowns and paydowns.
- The effective date cannot change once money has been drawn or repaid.
- Deleting a fund that has a facility is refused (`ON DELETE RESTRICT`).
- MUI selects have an id on the visible combobox: click `#fundId`, then `li[data-value=<fund id>]`.
- The newest drawdown or payment is the first row, so the first button of a name on the page belongs to it.
- Accruals are worked out on each read from the history. Nothing books them: `FeeService.createFee` only logs.
- The borrowing base routes answer, but a new calculation cannot be submitted without certifications, which no page records.
