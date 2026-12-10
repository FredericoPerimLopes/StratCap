# Reports and capital account statements

Live reports and investor Capital Account Statements computed directly from commitments, paid capital calls, paid distributions, fee charges, and recorded portfolio valuations, with CSV and PDF downloads.

## Sub-features

- `reports-hub` at `/reports`: five live tabs (**Fund Performance**, **Capital Account Statements**, **Capital Activities**, **Commitments**, **Fee Schedule**) with fund/date/investor filters and streaming **Download CSV**.
- `capital-account-statement` at `/reports/capital-account` (and the Capital Account Statements tab): opening balances, period contributions/fees/distributions, ending paid-in, unfunded commitment, actual ownership %, unrealized & cash NAV share, DPI/RVPI/TVPI, plus **Download PDF** and **Download CSV**.
- `streaming-export`: `GET /api/reports/export/:reportType` (`fund-performance`, `capital-activities`, `commitments`, `fees`, `capital-accounts`) streams `text/csv` directly with `Content-Disposition: attachment`.

## How to get to it (user POV)

- Sidebar: `Reports` (route `/reports`).
- Direct Capital Account Statement view: `/reports/capital-account`.

## Driving it with ui

Preconditions: launched, `seed --paid`, signed in.

- **Reports hub.** `$S/ui "$RUN" open /reports wait 2000 expect "Fund Performance" expect "Capital Account"`. All five tabs load live API data from `/api/reports/*`.
- **Capital Account Statement (API + PDF + CSV).**
  - `$S/api "$RUN" GET /api/reports/capital-account/1/1`: returns exact `ownershipPercentage`, opening balances, period activity, ending NAV, and DPI/RVPI/TVPI.
  - `GET /api/reports/capital-account/1/1/pdf`: `200 application/pdf`, `%PDF-1.3`.
  - `GET /api/reports/capital-account/1/1/csv`: `200 text/csv`.
  - `GET /api/reports/export/commitments?fundId=1`: `200 text/csv`, `attachment; filename="commitments.csv"`.
