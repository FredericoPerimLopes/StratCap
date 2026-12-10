# StratCap feature map

| Feature | File |
|---|---|
| Sign-in and dashboard | [sign-in-and-dashboard.md](sign-in-and-dashboard.md) |
| Funds | [funds.md](funds.md) |
| Investors | [investors.md](investors.md) |
| Fund families | [fund-families.md](fund-families.md) |
| Capital activities | [capital-activities.md](capital-activities.md) |
| Notices and mail | [notices.md](notices.md) |
| Credit facilities | [credit-facilities.md](credit-facilities.md) |
| Fee management | [fee-management.md](fee-management.md) |
| General ledger | [general-ledger.md](general-ledger.md) |
| Waterfall | [waterfall.md](waterfall.md) |
| Scenarios | [scenarios.md](scenarios.md) |
| Reports and capital accounts | [reports.md](reports.md) |
| Documents | [documents.md](documents.md) |
| Administration and configuration | [administration.md](administration.md) |

Commitments and investor classes are driven from the fund page (see [funds.md](funds.md)); the commitments API is in `stratcap/backend/tests/commitments.test.ts` and class/side-letter tests in `tests/classSideLetters.test.ts`.

Not mapped yet: global entities, data analysis.

## Known failures

None known as of 2026-12-09 on branch `feat/calculation-trails`. A journey that fails is new.

The journeys were not all run on this branch; each feature file says what it expects.

## Numbers on screen that are not data

Do not use these as proof of anything.

- Fund Families tiles: `$1.25B`, `28`, `1,247`, `14.2%` are literals in `FundFamilyList.tsx`.
- Capital Activities charts: the trend and type charts look the same with no activities at all.
- Dashboard: value held is an estimate (portfolio at value plus paid-in cash not yet invested or distributed; fees and expenses are not recorded), and so are TVPI and IRR, which count it as value still to come.
