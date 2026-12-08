# General Ledger

A user writes a balanced journal entry against GL accounts and checks the trial balance.

## Sub-features

- `journal-entry-create` from the form.
- `journal-entry-validate` and `journal-entry-post` (not driven).
- `trial-balance` at `/general-ledger/trial-balance` (not driven).

## How to get to it (user POV)

- Sidebar: `General Ledger`.
- The form is at `/general-ledger/journal-entries/new`. `/general-ledger/journal-entries` renders the same form, since there is no list page.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **Create.** `$S/ui "$RUN" open /general-ledger/journal-entries/new wait 1200 fill "[name=description]" "Accrue Q4 audit fees" click "tbody tr:nth-child(1) td:nth-child(1) [role=combobox]" wait 300 click 'li[data-value="1"]' wait 300 click "tbody tr:nth-child(2) td:nth-child(1) [role=combobox]" wait 300 click 'li[data-value="2"]' wait 300 fill "tbody tr:nth-child(1) td:nth-child(2) input" 12500 fill "tbody tr:nth-child(2) td:nth-child(3) input" 12500 click "button[type=submit]" wait 2000 report je-create text`. Expected: `writes: 201 POST /api/general-ledger/journal-entries` and a `Journal entry created successfully` snackbar. Accounts 1 and 2 are the seed's `6100` and `2100`.
- **Refusal.** The same steps without the two account clicks. Expected: `writes: none` and the text `Every line needs a GL account`.
- **Proof.** `$S/api "$RUN" GET /api/general-ledger/journal-entries/1` answers `200` with `totalDebitAmount` and `totalCreditAmount` both `12500.0000`.

## Gotchas

- GL accounts come only from the seed or `POST /api/general-ledger/accounts`. There is no page to create one.
- After a save the form navigates to `/general-ledger/journal-entries`, which is the form again, not a list, and it keeps the values.
- MUI selects have no id. Reach one through the row: `tbody tr:nth-child(N) td:nth-child(1) [role=combobox]`, then `li[data-value=<account id>]`.
