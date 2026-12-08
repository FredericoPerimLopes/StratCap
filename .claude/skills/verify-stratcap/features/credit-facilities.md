# Credit Facilities

A user lists a fund's credit lines, creates one, and draws down or pays down against it. None of these saves today.

## Sub-features

- `credit-facility-list` at `/credit-facilities`.
- `credit-facility-create` from the form.
- `credit-facility-drawdown` and `credit-facility-paydown` against an existing facility.
- `credit-facility-edit` (not driven).

## How to get to it (user POV)

- Sidebar: `Credit Facilities` (route `/credit-facilities`).
- The `New Facility` button opens `/credit-facilities/new`.
- `/credit-facilities/<id>/drawdown` and `/credit-facilities/<id>/paydown` have no link in the UI. Open them by URL.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **List.** `$S/ui "$RUN" open /credit-facilities text`. Expected today: `SHOWS ERROR`, `404 GET /api/credit-facilities`, and the page reads `No credit facilities found` and `Failed to load credit facilities`.
- **Create.** `$S/ui "$RUN" open /credit-facilities/new fill "input[name=facilityName]" "Aurora Sub Line" fill "input[name=lender]" "First Harbor Bank" click "[role=combobox]:has(+ input[name=fundId])" wait 300 click 'li[data-value="1"]' fill "input[name=originalAmount]" 50000000 click '[role=spinbutton][aria-label="Month"]' press 1 press 2 press 3 press 1 press 2 press 0 press 2 press 9 fill "input[name=interestRate]" 6.5 click "button[type=submit]" wait 1500 report cf-create text`. Expected today: `writes: 400 POST /api/credit-facilities ([DecimalError] Invalid argument: undefined)`, and a red snackbar with the same text.
- **Drawdown.** `$S/ui "$RUN" open /credit-facilities/1/drawdown wait 1500 report dd-open text`. Expected today: `writes: none`, and the page reads only `Loading...`.
- **Paydown.** `$S/ui "$RUN" open /credit-facilities/1/paydown wait 1500 report pd-open text`. Same as drawdown.
- **Proof.** `$S/api "$RUN" GET /api/credit-facilities/fund/1` answers `400 Cannot convert undefined or null to object`, since the tables do not exist.

## Gotchas

- The routes list the roles `fund_manager` and `credit_admin`, which `User.role` cannot hold. `admin` passes every role check, so the dev sign-in reaches them.
- The database has no `CreditFacilities`, `CreditDrawdowns` or `CreditPaydowns` table.
- `CreditFacility.fundId` is a UUID. `Funds.id` is an integer.
- There is no `GET /api/credit-facilities`, so the list always reads 404.
- The form's payload does not match the controller. The form sends `originalAmount`, `interestType`, `baseRate`, `spread` and `unusedFeeRate`. The controller reads `totalCommitment`, `rateType`, `benchmarkRate`, `margin`, `utilizationFeeRate`, and needs `effectiveDate`, which the form lacks. The form's types `term` and `acquisition` are not in the model's enum (`revolving`, `term_loan`, `bridge`, `subscription_line`). The rate fields take percentages and send them unconverted.
- Drawdown and paydown read `useParams().facilityId`. The route's param is `:id`, so the page never loads the facility and stays on `Loading...`. Drawdown also calls `/drawdowns/validate` and `/drawdowns/request`, which do not exist. The route is `POST /api/credit-facilities/drawdowns`.
- MUI selects have no id. Reach one through its hidden input: `[role=combobox]:has(+ input[name=<field>])`, then `li[data-value=<value>]`.
- The date picker is the MUI X v8 section field. Click `[role=spinbutton][aria-label="Month"]` and `press` the digits `MMDDYYYY`.
