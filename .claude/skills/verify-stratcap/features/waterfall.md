# Waterfall

A user runs a distribution waterfall for a fund, and the carried interest and preferred return math behind it. Driven through the API; the waterfall pages in the UI (`/waterfall` under Reporting) were not driven in this pass.

## Sub-features

- `waterfall-calculate`: `POST /api/waterfall/calculate`.
- `waterfall-hypothetical`: `POST /api/waterfall/hypothetical`.
- `waterfall-preferred-return`: `POST /api/waterfall/preferred-return/calculate` (pure math, no fund data).
- `waterfall-carried-interest`: `POST /api/waterfall/carried-interest/calculate` (pure math, no fund data).
- `fee-carried-interest`: `POST /api/fees/funds/:id/carried-interest/calculate` (fund data).

## Driving it with api

Preconditions: launched, seeded, signed in, the seeded capital call approved and paid so `capitalCalled` is 10000000.

- **Approve and pay the seeded call.** `PUT /api/capital-activities/1/approve '{}'` then `PUT /api/capital-allocations/1/payment '{"paidAmount":"10000000.00","paidDate":"2026-02-15"}'`.
- **Calculate.** `POST /api/waterfall/calculate '{"fundId":1,"distributionAmount":"15000000.00","distributionDate":"2026-12-01","calculationType":"distribution"}'`. Expected `201` with the full cascade: Return of Capital `10000000.00`, Preferred Return `2303561.64` (10M x 0.08 x 1051/365), Catch-Up `575890.41` (preferred x 0.2/0.8), Carried Interest `2120547.95` split 20% GP. GP total `1000000.00`, exactly 20% of the 5M profit, and `summary lpTotal 14000000 gpTotal 1000000`.
- **Hypothetical.** Same body to `/api/waterfall/hypothetical` with `{"fundId":1,"scenarios":[{"distributionAmount":"15000000.00","date":"2026-12-01"}]}`. Same numbers.

## Gotchas

- Rates are fractions everywhere: `0.2` is 20% carry, `0.08` is an 8% hurdle. The services divided by 100 as if they were percentages until 2026-12-08.
- The GP catch-up is a full catch-up: the GP receives `preferred x carry / (1 - carry)`, not `cumulative x carry`.
- `WaterfallTier.lpAllocation`/`gpAllocation` and `DistributionEvent.percentageOfTotal`/`allocationPercentage` hold percentages 0-100; the columns were too narrow for exactly 100, and a sole investor is exactly 100.
- A fund with no paid capital sends the whole distribution to the carry tier (no return of capital to return); that is correct, not a bug.
- The carried interest fee calculation counts only approved or completed capital calls; drafts accrue nothing.
- Hand-checked unit tests: `stratcap/backend/tests/fundMath.test.ts` (pure, no database): `npx jest --config '{"preset":"ts-jest","testEnvironment":"node"}' tests/fundMath`.
