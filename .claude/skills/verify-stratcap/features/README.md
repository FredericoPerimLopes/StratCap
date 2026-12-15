# StratCap feature map

| Feature | File |
|---|---|
| Sign-in and dashboard | [sign-in-and-dashboard.md](sign-in-and-dashboard.md) |
| Funds | [funds.md](funds.md) |
| Investors | [investors.md](investors.md) |
| Fund families | [fund-families.md](fund-families.md) |
| Capital activities | [capital-activities.md](capital-activities.md) |

Every other entry in the sidebar is not mapped yet. Add a file here when you first drive one.

Each recipe states what it prints when the feature works. A recipe that prints something else has found a bug: report it, and do not record it here as expected.

## List answers differ by endpoint

- `GET /api/funds`, `GET /api/fund-families` and `GET /api/capital-activities` put the list in `data`.
- `GET /api/investors` puts it in `data.investors`, and `GET /api/commitments` in `data.commitments`, each next to `data.pagination`.
