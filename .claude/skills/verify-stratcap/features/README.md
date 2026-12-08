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
| Waterfall | [waterfall.md](waterfall.md) |
| Scenarios | [scenarios.md](scenarios.md) |

Not mapped yet: commitments, global entities, data analysis, documents, reports, configuration.

## Known failures

Seen 2026-12-08 on branch `feat/calculation-trails`. A journey below failing **in the way described** is the known bug. Anything else is new.

| Journey | What happens |
|---|---|
| **Complete** an approved activity on `/capital-activities` | The button posts to `/complete`, which is an alias for approve, so it answers 400 "must be in draft status". The page shows nothing |

The other journeys were last run on earlier branches; each feature file says what it expects.

## Numbers on screen that are not data

Do not use these as proof of anything.

- Fund Families tiles: `$1.25B`, `28`, `1,247`, `14.2%` are literals in `FundFamilyList.tsx`.
- Capital Activities charts: the trend and type charts look the same with no activities at all.
- Dashboard: AUM, commitments, active counts, IRR and MOIC read fields the API does not send, so they stay at zero.
