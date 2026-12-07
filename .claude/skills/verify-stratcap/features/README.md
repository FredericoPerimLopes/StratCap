# StratCap feature map

| Feature | File |
|---|---|
| Sign-in and dashboard | [sign-in-and-dashboard.md](sign-in-and-dashboard.md) |
| Funds | [funds.md](funds.md) |
| Investors | [investors.md](investors.md) |
| Fund families | [fund-families.md](fund-families.md) |
| Capital activities | [capital-activities.md](capital-activities.md) |

Not mapped yet: commitments, waterfall, fee management, credit facilities, global entities, data analysis, general ledger, documents, reports, configuration.

## Known failures

Observed 2026-12-07 at commit `614f6d3`. A journey below failing **in the way described** is the known bug. Anything else is new.

| Journey | What happens |
|---|---|
| Create a fund | `400` for an empty Hard Cap, then `500 numeric field overflow` with the form's own rate defaults |
| Create an investor | nothing is sent and no message appears when Tax Residence is empty |
| Create a fund family | `400`: the API wants `MM-DD`, the date field sends `YYYY-MM-DD` |
| Create a capital activity | `404`: the form posts to a route that does not exist |
| View an investor | the page shows only the word `InvestorDetails` |

## Numbers on screen that are not data

Do not use these as proof of anything.

- Fund Families tiles: `$1.25B`, `28`, `1,247`, `14.2%` are literals in `FundFamilyList.tsx`.
- Capital Activities charts: the trend and type charts look the same with no activities at all.
- Dashboard: AUM, commitments, active counts, IRR and MOIC read fields the API does not send, so they stay at zero.
