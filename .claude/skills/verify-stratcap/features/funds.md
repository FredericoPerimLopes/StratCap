# Funds

A user lists funds, searches them, opens one, and creates a new one.

## Sub-features

- `funds-list` and `funds-search`.
- `fund-detail` shows size, vintage, fee and carry.
- `fund-create` from the form.
- `fund-edit` and `fund-delete` (not driven in the browser yet).

## How to get to it (user POV)

- Sidebar: `Fund Management` then `Funds` (route `/funds`).
- A row links to `/funds/<id>`.
- The `Create Fund` button opens `/funds/new`.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **List and search.** `$S/ui "$RUN" open /funds count "table tbody tr" fill 'input[placeholder="Search funds..."]' AGF2 wait 800 count "table tbody tr"`. The counts are 2, then 1.
- **Detail.** `$S/ui "$RUN" open /funds/1 text`. The text has `Aurora Growth Fund I`, `$250,000,000` and `2.0% Management Fee`.
- **Create.** `$S/ui "$RUN" open /funds/new set "#fundFamilyId" 1 fill "input[name=name]" "Aurora Growth Fund III" fill "input[name=code]" AGF3 fill "input[name=vintage]" 2027 fill "input[name=targetSize]" 300000000 click "button[type=submit]" wait 3000 report after-create`. Expected: `after-create -> /funds` and `writes: 201 POST /api/funds`.
- **Proof.** `$S/snapshot "$RUN" after-create`: `Funds` has one more row, with the code you entered.
- **Who may edit.** `$S/api "$RUN" --as manager PATCH /api/funds/1 '{"description":"x"}'` answers `200`. The same call `--as analyst` or `--as viewer` answers `403`.

## Gotchas

- The form picks the fund family itself only while one family exists. With more, a submit without `set "#fundFamilyId" <id>` sends nothing and the page still reads `ok`: look for the `writes:` line.
- The rate fields are percentages on the form (they start at `2`, `20`, `8`) and fractions in the API (`0.0200`, `0.2000`, `0.0800`).
- A viewer can open `/funds/new`. The refusal comes when the form is sent: `writes: 403 POST /api/funds (You do not have permission to perform this action)`.
