# StratCap feature map

| Feature | File |
|---|---|
| Sign-in and dashboard | [sign-in-and-dashboard.md](sign-in-and-dashboard.md) |
| Funds | [funds.md](funds.md) |
| Investors | [investors.md](investors.md) |
| Fund families | [fund-families.md](fund-families.md) |
| Capital activities | [capital-activities.md](capital-activities.md) |
| Credit facilities | [credit-facilities.md](credit-facilities.md) |
| Fee management | [fee-management.md](fee-management.md) |
| General ledger | [general-ledger.md](general-ledger.md) |

Not mapped yet: commitments, waterfall, global entities, data analysis, documents, reports, configuration.

## Known failures

Observed 2026-12-08 on branch `fix/forms`. A journey below failing **in the way described** is the known bug. Anything else is new.

| Journey | What happens |
|---|---|
| Create a credit facility | `400 [DecimalError] Invalid argument: undefined`: the form's fields do not match the API, and the database has no credit facility tables |
| Credit facility list, drawdown, paydown | `404` on the list, `Loading...` forever on drawdown and paydown |
| Create a fee calculation | `writes: none`: the form never calls the API, then navigates as if it saved |

Every other create and edit journey in this map passes.

## Numbers on screen that are not data

Do not use these as proof of anything.

- Fund Families tiles: `$1.25B`, `28`, `1,247`, `14.2%` are literals in `FundFamilyList.tsx`.
- Capital Activities charts: the trend and type charts look the same with no activities at all.
- Dashboard: AUM, commitments, active counts, IRR and MOIC read fields the API does not send, so they stay at zero.
