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

- **Sign in.** `$S/ui "$RUN" login` prints `login -> / | signed in`.
- **Read the dashboard.** `$S/ui "$RUN" open / text shot dashboard`. The text has `Active Funds 0 of 2` and `Active Investors 0 of 4`: the totals must match the number of records.
- **Proof.** `$S/snapshot "$RUN" dashboard` and compare the totals with the `Funds` and `InvestorEntities` row counts.

## Gotchas

- Outside production the backend accepts any email and password, so a successful sign-in proves nothing about authentication.
- Most API routes do not check the token at all.
- "Active" counts stay at 0: seeded funds are `fundraising`, and investors have no `status` field.
- YTD totals are 0 on a seeded instance, because no capital activity can be created (see [capital-activities.md](capital-activities.md)).
