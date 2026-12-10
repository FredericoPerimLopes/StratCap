# Funds

A user lists funds, searches them, opens one, and creates a new one.

## Sub-features

- `funds-list` and `funds-search`.
- `fund-detail` shows size, vintage, fee and carry.
- `fund-create` from the form.
- `fund-edit` at `/funds/<id>/edit` (driven for the fee terms: see fee-management.md, **Step-down**). `fund-delete` is not driven yet.
- `fund-commitments`: the fund page's **Commitments** tab lists, adds and edits commitments (including side-letter fee overrides and carry/hurdle overrides) (`/api/commitments`), and supports safe recalculation (`POST /api/commitments/:id/recalculate`).
- `fund-classes`: the fund page's **Classes** tab creates, edits, and deletes investor classes with class-level fee, carry, preferred return, catch-up, and min/max commitment rules (`/api/funds/:fundId/investor-classes`, `/api/investor-classes/:id`).
- `fund-closings`: the fund page's **Closings** tab records the initial close and later closes, assigns new or increased commitments to a draft later close, previews equalization (catch-up and simple interest) and finalizes into draft equalization activities (`/api/closings`).
- `fund-portfolio`: the fund page's **Portfolio** tab records investments, valuations, realizations and write-offs (`/api/investments`), and shows the portfolio on any date (`GET /api/investments/portfolio?fundId=&asOf=`).

## How to get to it (user POV)

- Sidebar: `Fund Management` then `Funds` (route `/funds`).
- A row's eye icon opens `/funds/<id>`.
- The `Create Fund` button opens `/funds/new`.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **List and search.** `$S/ui "$RUN" open /funds count "table tbody tr" fill 'input[placeholder="Search funds..."]' AGF2 wait 800 count "table tbody tr"`. The counts are 2, then 1.
- **Detail.** `$S/ui "$RUN" open /funds/1 text`. The text has `Aurora Growth Fund I`, `$250,000,000` and `2.0% Management Fee`.
- **Create.** `$S/ui "$RUN" open /funds/new fill "input[name=name]" "Aurora Growth Fund III" fill "input[name=code]" AGF3 fill "input[name=targetSize]" 300000000 click "button[type=submit]" wait 1500 report after-create`. Expected: `writes: 201 POST /api/funds`. The report's route is then `/funds`, and the page shows a **Fund created** snackbar and the new row at the top of the list.
- **Proof.** `$S/snapshot "$RUN" after-create`: `Funds` has one more row, with the code you entered. `$S/api "$RUN" GET /api/funds/<id>` shows `managementFeeRate` `0.0200`, `carriedInterestRate` `0.2000`, and `preferredReturnRate` `0.0800` for the form's defaults.

- **Closings.** On `/funds/<id>`, click the **Closings** tab (`::-p-xpath(//button[@role="tab"][contains(., "Closings")])`). First record the initial close (`Record initial close`, `#new-closing-date`), which assigns existing commitments to Close 1. Then create a later close (`New later close`, `#new-closing-date`, `#new-closing-rate` defaulting to the fund's preferred return, `0` allowed), add a new investor commitment or increase an existing one, read the equalization preview (per-call catch-up, simple interest at `rate × days/365`, investor true-up and post-close called ratios), and click **Finalize** (`POST /api/closings/<id>/finalize`, manager/admin only). Expected: a draft equalization capital call (catch-up and interest kept separate per allocation) and a draft equalization distribution; finalizing while an open capital call or distribution exists is blocked and refused (`409`); finalizing again or editing a finalized close is refused (`409`).
- **Portfolio.** The tab is a button with `role="tab"`; `::-p-text(Portfolio)` hits the sidebar text instead. `$S/ui "$RUN" open /funds/1 wait 1500 click '::-p-xpath(//button[@role="tab"][contains(., "Portfolio")])' wait 800 click '::-p-xpath(//button[contains(., "Add investment")])'`, then fill the dialog's fields by label (`::-p-xpath(//div[@role="dialog"]//label[contains(., "Cost")]/following-sibling::div//input)`) and click its **Add investment**. Expected: `writes: 201 POST /api/investments`. Each row then offers **Valuation**, **Realization** (cash received, and the value still held, 0 for a full exit) and **Write off**: `201 POST /api/investments/<id>/valuations`, `/realizations`, `/write-off`.
- **Portfolio proof.** `$S/api "$RUN" GET "/api/investments/portfolio?fundId=1&asOf=<date>"` replays the entries up to that date: cost, unrealized, realized and total value. Entries must be in date order; nothing more can be recorded after a full exit or write-off (`409`).

## Gotchas

- The rate fields take percentages. The form converts them to fractions before the POST, and the API stores fractions. A direct `$S/api "$RUN" POST /api/funds` must send `0.02`, not `2`.
- A blank **Hard Cap** is left out of the POST. The schema refuses `""`.
- When the API refuses, the form shows the server's reason in its red box, and the report reads `API ERROR`. A non-numeric **Target Size** gives `invalid input syntax for type numeric`.
- The list shows rates with one decimal, so `0.0175` reads `1.8%`.
- `POST /api/funds` answers `201` with the created fund in `data`, including its `fundFamily`.
- `Fund Family ID` is a number box that starts at 1, not a picker.
