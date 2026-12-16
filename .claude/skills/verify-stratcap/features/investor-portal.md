# Investor portal

A limited partner signs in and sees only their own commitments, notices, statements and wire instructions.

## Sub-features

- `overview`: commitment, called, returned, unfunded.
- `capital-notices`, `documents`, `statements` (ILPA and K-1), `wire-instructions`.
- Scoping: an investor login sees one investor whatever it asks for.

## How to get to it (user POV)

- An investor login lands on `/lp-portal`. Staff open the same route from the sidebar (`LP Portal`) as a `GP preview` with an investor picker.

## Driving it

Preconditions: launched and seeded. The investor login belongs to Northwind Pension Plan.

- **Sign in and read.** `$S/ui "$RUN" --as investor login open /lp-portal text`. Expected: `login -> /lp-portal | signed in as investor`, and the text has `Signed in as Northwind Pension Plan`, `Total Commitment $60,000,000.00` and the `Aurora Growth Fund I` row.
- **Scoped.** `$S/api "$RUN" --as investor GET "/api/lp-portal/overview?investorId=2"` answers `200` with Northwind (`"id": 1`), not investor 2.
- **Own wire instructions.** `$S/api "$RUN" --as investor GET /api/banking/lp/accounts` answers `200` with only Northwind's accounts (none after seed).
- **Staff routes refused.** `$S/api "$RUN" --as investor GET /api/banking/accounts` answers `403`.

## Gotchas

- Staff routes in the browser send an investor back to `/lp-portal` (see [sign-in-and-dashboard.md](sign-in-and-dashboard.md)).
