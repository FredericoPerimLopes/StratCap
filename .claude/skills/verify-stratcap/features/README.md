# StratCap feature map

| Feature | File |
|---|---|
| Sign-in and dashboard | [sign-in-and-dashboard.md](sign-in-and-dashboard.md) |
| Funds | [funds.md](funds.md) |
| Investors | [investors.md](investors.md) |
| Fund families | [fund-families.md](fund-families.md) |
| Capital activities | [capital-activities.md](capital-activities.md) |
| Waterfall and distributions | [waterfall-and-distributions.md](waterfall-and-distributions.md) |
| Banking and payments | [banking-and-payments.md](banking-and-payments.md) |
| Governance and approvals | [governance-and-approvals.md](governance-and-approvals.md) |
| General ledger | [general-ledger.md](general-ledger.md) |
| FX | [fx.md](fx.md) |
| Investor portal | [investor-portal.md](investor-portal.md) |

Every other entry in the sidebar is not mapped yet. Add a file here when you first drive one.

Each recipe states what it prints when the feature works. A recipe that prints something else has found a bug: report it, and do not record it here as expected.

## Every answer has one shape

A success is `{ success: true, data }`, with `message` and `pagination` beside `data` when there are any. A list endpoint puts the rows in `data` itself. A failure is `{ success: false, error }`, with `details` when there are any.
