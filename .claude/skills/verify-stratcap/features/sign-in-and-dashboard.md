# Sign-in and dashboard

A user signs in and lands on the executive dashboard.

## Sub-features

- `sign-in` from the login page.
- `dashboard-counts` shows how many funds and investors exist.
- `dashboard-ytd` shows this year's capital calls and distributions.

## How to get to it (user POV)

- Open `/auth/login` (any protected route redirects there).
- Choose `Dashboard` in the sidebar (route `/`).

## Driving it with ui

Preconditions: launched and seeded.

- **Sign in.** `$S/ui "$RUN" login` prints `login -> / | signed in as admin`. A second `login` in the same run prints `already signed in as admin`.
- **Sign in as an investor.** `$S/ui "$RUN" --as investor login text` prints `login -> /lp-portal | signed in as investor`, and the text has `Signed in as Northwind Pension Plan`.
- **Read the dashboard.** `$S/ui "$RUN" open / text shot dashboard`. The text has `Active Funds 2 of 2`, `Active Investors 4 of 4`, `Total Commitments $60.0M` and `Capital Calls $25.0M`: the totals must match the records.
- **Proof.** `$S/snapshot "$RUN" dashboard` and compare the totals with the `Funds`, `InvestorEntities`, `Commitments` and `CapitalActivities` rows.

## Gotchas

- The API answers `401` to a wrong password and to an unknown email. Only the accounts in SKILL.md exist.
- Every `/api` route but sign-in needs a token: `GET /api/funds` without one answers `401`.
- An investor is sent to `/lp-portal` from staff routes (`/funds`, `/investors`, `/capital-activities`), and the API answers `403` to its staff calls.
