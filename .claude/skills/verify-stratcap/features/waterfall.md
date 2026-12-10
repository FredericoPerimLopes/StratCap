# Waterfall

A user runs a distribution waterfall for a fund at `/waterfall` (or the API), and models what-if waterfalls at `/scenarios`. Both use the same engine, `stratcap/backend/src/services/scenarioEngine.ts`. The fund waterfall reads the fund's terms and history through `services/fundWaterfall.ts`, as the scenarios base case does.

## Sub-features

- `waterfall-calculate`: `POST /api/waterfall/calculate`, and the `/waterfall` page.
- `waterfall-approve`: `POST /api/waterfall/:id/approve`, and the page's Approve button.
- `waterfall-hypothetical`: `POST /api/waterfall/hypothetical`.
- `scenarios`: `POST /api/scenarios/run`, the saved scenarios under `/api/scenarios`, and the `/scenarios` page.
- `waterfall-distribution`: `POST /api/waterfall/:id/distribution` turns an approved calculation into a draft distribution with one allocation per investor; the page shows **Create distribution**, then **View distribution**. Refused (`409`) when the calculation already has a live distribution or the fund's history changed since it ran.
- `waterfall-preferred-return`: `POST /api/waterfall/preferred-return/calculate`. Pure math, not used by the fund waterfall.
- `fee-carried-interest`: `POST /api/fees/funds/:id/carried-interest/calculate` runs this same engine on the fund's history (plus a proposed distribution with `onDistribution`), so its carry equals the GP's catch-up plus carry split here.

## How the fund waterfall reads a fund

- **Terms:** the fund's `preferredReturnRate` and `carriedInterestRate`, as one whole-fund hurdle with simple interest and a full catch-up.
- **History:** the fund's approved or completed capital calls and distributions dated on or before the distribution date, by `eventDate`. A capital call counts for what has been paid on it (`CapitalAllocation.paidAmount`), a distribution for its `totalAmount`. The activity named in `capitalActivityId` is left out.
- **Investor split:** LP money is shared by `Commitment.capitalCalled` (paid-in capital), in cents that add up exactly. With nothing paid in, the calculation answers 400. Approval answers 400 if the investor and GP rows do not add up to the distribution.
- **The run:** the engine runs that history and then the new distribution. It stores one tier row for each tier the new distribution reached. Each tier is rounded to the cent, and the last tier takes the remainder.
- **Rerunning it:** `auditTrail.engine` holds the terms and cash flows, enough to rerun the calculation in `POST /api/scenarios/run`.

## Driving it with api

Preconditions: launched, `seed "$RUN" --paid`, signed in. That approves and pays the seeded call (10M dated 2026-02-01).

- **Calculate.** `POST /api/waterfall/calculate '{"fundId":1,"distributionAmount":"15000000.00","distributionDate":"2026-12-01","calculationType":"distribution"}'`, expected `201`:
  - Return of Capital `10000000.00`.
  - Preferred Return `664109.59`: 10M x 0.08 x 303/365, counted from the call date.
  - Catch-Up `166027.40`: preferred x 0.2/0.8.
  - Carried Interest Split `4169863.01`, 80/20.
  - `summary` `lpTotalDistribution 14000000`, `gpTotalDistribution 1000000`. That is 20% of the 5M profit.
- **Hypothetical.** `/api/waterfall/hypothetical` with `{"fundId":1,"scenarios":[{"distributionAmount":"15000000.00","date":"2026-12-01"}]}`. Same numbers.

## Driving it with ui

- **Calculate and approve.**

  ```sh
  $S/ui "$RUN" login open /waterfall wait 2500 set "select" 1 wait 1500 fill 'input[type="number"]' 15000000 set 'input[type="date"]' 2026-12-01 click '::-p-xpath(//button[contains(., "Run Calculation")])' wait 4000 click '::-p-xpath(//button[contains(., "Approve")])' wait 2500 report wf text
  ```

  Expected: `201 POST /api/waterfall/calculate` and `200 POST /api/waterfall/<id>/approve`. The page then shows LP `$14M`, GP `$1M`, Effective Carry `20.0%`, and the four tiers with their formulas.

## Proving every waterfall type

`$S/prove-waterfall "$RUN"` on a launched and seeded run. It is safe to rerun on the same run. It checks answers worked out by hand in its comments.

- **Scenario engine runs:**
  - European and American.
  - Simple and compound hurdles.
  - Full, partial and no catch-up.
  - Two hurdles.
  - A lower hurdle's timing.
  - Clawback.
  - A loss.
- **Fund waterfall on AGF1:**
  - 20% and 15% carry.
  - A distribution with fractions of a cent, which must add up exactly, pass the audit checks and be approvable.
  - Agreement with the scenarios base case.
  - A second distribution after a recorded and approved first one.
- **Investor split on AGF2, three equal investors:** nothing paid, one of three paid, equal thirds to the cent, a missing row blocking approval, a rerun of a saved calculation, and the hypothetical endpoint. The unpaid and part-paid checks run only on a fresh run; a rerun prints a `note:` and skips them.
- **Expected at 2026-12-08:** 108 of 108 pass on a fresh run (103 on a rerun), exit 0.
- **What it changes in the run:**
  - It records and approves distribution `DIST-PROOF-1` (15M, 2026-12-10).
  - It leaves several approved and calculated waterfall calculations on AGF1.

## Gotchas

- Funds are edited with `PATCH /api/funds/:id`. `PUT` answers 404.
- Approving a capital call or a distribution answers `200` with a `warnings` list when notices cannot be sent. A fresh run has no SMTP server and the seed's investors have no contact email, so expect `1 investor notice not sent because the investor has no contact email: ...` (see [notices.md](notices.md)).
- `paidAmount` on `PUT /api/capital-allocations/:id/payment` is the total paid to date, not an instalment. A total that is not larger than the recorded one answers 400.
- `POST /api/capital-activities/distributions` takes `totalDistributionAmount` and a `distributionBreakdown` with `returnOfCapital`, `gain`, `carriedInterest`, `managementFees`, `otherFees` and `expenses`.
- Rates are fractions everywhere: `0.2` is 20% carry, `0.08` is an 8% hurdle.
- `WaterfallTier.lpAllocation`/`gpAllocation` and `DistributionEvent.percentageOfTotal`/`allocationPercentage` hold percentages from 0 to 100.
- `customTiers` in a calculate or hypothetical request answers 400.
- Hand-checked unit tests, pure, with no database: `npx jest --config '{"preset":"ts-jest","testEnvironment":"node"}' tests/fundMath tests/scenarioEngine`.
- `tests/waterfall.test.ts` needs a throwaway Postgres with a `stratcap_test` database, like the rest of `npm test`: set `DB_HOST`, `DB_PORT`, `DB_USER` and `DB_PASSWORD`. Its setup drops every table.
