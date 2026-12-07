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
- **Create.** `$S/ui "$RUN" open /funds/new fill "input[name=name]" "Aurora Growth Fund III" fill "input[name=code]" AGF3 fill "input[name=vintage]" 2027 fill "input[name=targetSize]" 300000000 click "button[type=submit]" wait 3000 report after-create`. Expected: `writes: 201 POST /api/funds`.
- **Proof.** `$S/snapshot "$RUN" after-create`: `Funds` has one more row, with the code you entered.

## Gotchas

- **Create fails today.** Left as they are, the form's defaults cannot be saved:
  - an empty Hard Cap is sent as `""` and refused (`400`);
  - the rate fields are labelled `%` and start at `2.0`, `20.0`, `8.0`, but the API stores fractions, so they overflow (`500`).
- It does save if you also `fill` `input[name=hardCap]`, and `0.02`, `0.2`, `0.08` into `managementFeeRate`, `carriedInterestRate`, `preferredReturnRate`. Use this only to get a record for another journey, and say that you did. It is not proof that creating a fund works.
- After a successful save the page stays on `/funds/new` with no message.
- `POST /api/funds` answers `201` with `data: null`. Find the new fund in the list.
- `Fund Family ID` is a number box that starts at 1, not a picker.
