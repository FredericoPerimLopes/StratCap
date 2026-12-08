# Funds

A user lists funds, searches them, opens one, and creates a new one.

## Sub-features

- `funds-list` and `funds-search`.
- `fund-detail` shows size, vintage, fee and carry.
- `fund-create` from the form.
- `fund-edit` and `fund-delete` (not driven yet).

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

## Gotchas

- The rate fields take percentages. The form converts them to fractions before the POST, and the API stores fractions. A direct `$S/api "$RUN" POST /api/funds` must send `0.02`, not `2`.
- A blank **Hard Cap** is left out of the POST. The schema refuses `""`.
- When the API refuses, the form shows the server's reason in its red box, and the report reads `API ERROR`. A non-numeric **Target Size** gives `invalid input syntax for type numeric`.
- The list shows rates with one decimal, so `0.0175` reads `1.8%`.
- `POST /api/funds` answers `201` with the created fund in `data`, including its `fundFamily`.
- `Fund Family ID` is a number box that starts at 1, not a picker.
- `/funds/<id>/edit` mounts the form without the fund, so the page is empty and a submit would create a copy. Read from `routes/index.tsx`, not driven. Not fixed.
