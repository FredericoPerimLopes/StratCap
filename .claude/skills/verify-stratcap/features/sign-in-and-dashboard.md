# Sign-in and dashboard

A user signs in and lands on the executive dashboard.

## Sub-features

- `sign-in` from the login page.
- `dashboard-summary` shows value held, open funds, total commitments and investors committed, from `GET /api/dashboard/summary`.
- `dashboard-ytd` shows this year's capital calls and distributions.
- `dashboard-performance` shows IRR, TVPI and DPI across all funds.
- `forgot-password` and `reset-password` at `/auth/forgot-password` and `/auth/reset-password?token=`.

## How to get to it (user POV)

- Open `/auth/login` (any protected route redirects there).
- Choose `Dashboard` in the sidebar (route `/`).

## Driving it with ui

Preconditions: launched and seeded.

- **Sign in.** `$S/ui "$RUN" login` prints `login -> / | signed in`.
- **Read the dashboard.** `$S/ui "$RUN" open / text shot dashboard`. After `seed --paid` the text has `Open Funds 2 of 2`, `Total Commitments $140.0M`, `Investors Committed 2` and `Capital Calls $10.0M`; value held is `$10.0M` (all paid-in cash, nothing invested yet).
- **Proof.** `$S/api "$RUN" GET /api/dashboard/summary` gives each fund's paid-in, distributed, portfolio, cash, value held, TVPI, DPI and IRR.
- **Forgot password.** `$S/ui "$RUN" open /auth/forgot-password fill 'input[type=email]' someone@example.com click 'button[type=submit]' expect "If an account exists"`. Expected: `writes: 200 POST /api/auth/password/forgot`. The reply never holds the token; for a real account the reset link goes out through the mailer: with no SMTP server it is held as a `password_reset` row in `MailMessages` (admins see it on `/mail`), and outside production it is also in `$RUN/instance/backend.log`.

## Gotchas

- The login page signs in through `POST /api/auth/login`. Outside production the backend accepts any email and password as the development admin, so a successful sign-in proves nothing about authentication; `tests/passwordReset.test.ts` checks the real path by switching to production for one call.
- `login` waits for the email field, so it fails in a browser session that is already signed in: leave it out of later `ui` calls in the same run.
- Value held, TVPI and IRR are estimates: fees and expenses are not recorded, so cash is overstated by what they cost.
