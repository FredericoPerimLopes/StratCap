# Investors

A user lists investors, searches them, creates one, and opens one.

## Sub-features

- `investors-list` and `investors-search`.
- `investor-create` from the form.
- `investor-detail`.
- `investor-edit`, `investor-delete` and `investor-transfer` (not driven yet).

## How to get to it (user POV)

- Sidebar: `Investors` (route `/investors`).
- `Add Investor` opens `/investors/new`.
- A row's eye icon opens `/investors/<id>`.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **List and search.** `$S/ui "$RUN" open /investors count "table tbody tr" fill 'input[placeholder="Search investors..."]' Helios wait 800 count "table tbody tr"`. The counts are 4, then 1.
- **Create.** `$S/ui "$RUN" open /investors/new fill "input[name=name]" "Orion Insurance Group" fill "input[name=legalName]" "Orion Insurance Group" fill "input[name=domicile]" GB click "button[type=submit]" wait 3000 report after-create`. Expected: `writes: 201 POST /api/investors`.
- **Detail.** `$S/ui "$RUN" open /investors/1 text`. Expected: the investor's name and domicile.
- **Proof.** `$S/snapshot "$RUN" after-create`: `InvestorEntities` has one more row.

## Gotchas

- **Create fails silently today.** `writes: none` and the page still reads `ok`: the form's rules require Tax Residence to be 2 characters even though the field is optional and starts empty.
- With Tax Residence filled, the API refuses the other empty optional fields (`400 … is not allowed to be empty`). A record is saved only when every text field is filled. Use that only to get a record, and say that you did.
- After a successful save the page stays on `/investors/new` with no message.
- **Detail is a placeholder:** it shows the word `InvestorDetails`.
- The API wraps this list as `data.investors`; funds use `data` directly.
