# StratCap

Fund administration: fund families, funds, investors, commitments, capital calls, distributions, waterfalls, fees, general ledger, credit facilities and an investor portal.

All code is in `stratcap/`, one npm workspace with two packages:

- `stratcap/backend`: Express, TypeScript and Sequelize on Postgres. Routes are in `stratcap/backend/src/routes`, business logic in `stratcap/backend/src/services`, migrations in `stratcap/backend/src/db/migrations`.
- `stratcap/frontend`: React, Vite and MUI. Pages are in `stratcap/frontend/src/pages`, API calls in `stratcap/frontend/src/services`.

## Check your work

Run these from `stratcap/`, after `npm ci`:

- `npm run check` runs lint, types, the dead-file check, this file's own references, the build and every test that needs no database. CI runs the same command, so a change that passes here passes there.
- `npm run check:db` runs what needs Postgres: every migration on an empty database, a comparison of the result with the models, then the database suites. It starts its own database in Docker and removes it, and CI runs the same command. To run one suite, name it: `npm run check:db -- generalLedger`.

A failing check says what to fix. Fix the code, not the check. To run one suite that needs no database, name it: `npm test -w backend -- routePolicy`.

To prove a change works in the running app, use the `verify-stratcap` skill: `.claude/skills/verify-stratcap/SKILL.md`. It starts a private instance and can sign in as each role.

## Who can do what

Users have one role: `admin`, `manager`, `analyst` or `viewer`. An investor login is a `viewer` tied to one investor and sees only the investor portal. Every route declares who may call it (`authorize`, `callerScoped` or `publicRoute` in `stratcap/backend/src/middleware`), and the reviewed table of all routes is `stratcap/backend/tests/__snapshots__/routePolicy.test.ts.snap`. When you change who may call a route on purpose, that test fails until you update the table with `npm test -w backend -- routePolicy -u`. The diff of the table is what a reviewer reads.
