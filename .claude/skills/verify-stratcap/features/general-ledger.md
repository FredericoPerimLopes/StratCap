# General Ledger

Each fund has its own books. The ledger writes a journal entry by itself when a capital call or distribution is approved, paid or cancelled, a management fee is posted or reversed, an investment is made, valued or realized, and a credit facility is drawn, repaid or accrues interest. A user can also write entries by hand, reverse an entry, read the trial balance and close a month.

## Sub-features

- `journal-list` at `/general-ledger/journal-entries`: every entry, newest first, with fund, date, source and status filters and `Export CSV`.
- `journal-entry-detail` at `/general-ledger/journal-entries/<id>`: lines, a link to the record the entry came from, `Edit`, `Delete` and `Post` on a draft, `Reverse` on a posted entry.
- `journal-entry-create` and `journal-entry-edit` from the form (`/general-ledger/journal-entries/new`, `/<id>/edit`).
- `chart-of-accounts` at `/general-ledger/accounts`: list, `Set up accounts`, `Add account`, `Deactivate` / `Activate`.
- `trial-balance` at `/general-ledger/trial-balance`.
- `period-close` at `/general-ledger/periods`: close a month, reopen the latest closed month.

## How to get to it (user POV)

- Sidebar: `General Ledger` opens the journal. The four pages are tabs: `Journal`, `Chart of accounts`, `Trial balance`, `Period close`.

## Driving it with ui

Preconditions: launched, seeded (without `--paid` to watch the postings arrive), signed in. A fresh seed has no journal entries and no `Transactions` rows.

- **Automatic postings.** Approve the seed's call and record payments on its page (recipes in [capital-activities.md](capital-activities.md)), create a distribution, approve it and record its payout. Then `$S/ui "$RUN" open /general-ledger/journal-entries wait 2000 count "table tbody tr" text`. Expected: one row per event, the newest first: `Capital call CC-2026-001 approved`, one `Payment received on capital call CC-2026-001` per payment, `Distribution … approved`, `Distribution … paid`.
- **Detail.** `$S/ui "$RUN" open /general-ledger/journal-entries/<id> wait 2000 text count 'a[href="/capital-activities/<activity id>"]'`. Expected: `Posted automatically`, the lines with the investor's name, equal totals, and the source link (count 1).
- **Trial balance.** `$S/ui "$RUN" open /general-ledger/trial-balance wait 2500 text`. Expected: a `Balanced` chip and equal totals. After a $10,000,000 call paid in full and a $1,500,000 distribution paid out: `1000 Cash` debit `$8,500,000.00`, `3000 Partners' capital – contributions` credit `$10,000,000.00`, `3100 Partners' capital – distributions` debit `$1,500,000.00`.
- **Hand-written draft.** `$S/ui "$RUN" open /general-ledger/journal-entries/new wait 1500 click '::-p-xpath((//div[@role="combobox"])[1])' wait 500 click 'li[data-value="1"]' wait 1000 set '[name=entryDate]' 2026-08-15 fill "[name=description]" "Legal fees for August" click "tbody tr:nth-child(1) td:nth-child(1) [role=combobox]" wait 600 click 'li[data-value="<debit account id>"]' wait 800 click "tbody tr:nth-child(2) td:nth-child(1) [role=combobox]" wait 600 click 'li[data-value="<credit account id>"]' wait 800 fill "tbody tr:nth-child(1) td:nth-child(2) input" 2500 fill "tbody tr:nth-child(2) td:nth-child(3) input" 2500 click '::-p-xpath(//button[normalize-space()="Save as draft"])' wait 2500 report je-draft`. Expected: `writes: 201 POST /api/general-ledger/journal-entries` and the page on the new entry. Account ids: `$S/sql "$RUN" 'select id, fund_id, account_number from "GLAccounts" order by fund_id, account_number'`.
- **Edit, post, reverse.** On `/general-ledger/journal-entries/<id>/edit` change the amounts and click `Save draft` (`200 PATCH`). On the detail page `Post` (`200 POST …/post`), then `Reverse`, `fill "[name=reason]" …`, `set "[name=reversalDate]" …` and the dialog's contained button (`200 POST …/reverse`). Expected: the page moves to the mirror entry, the original reads `reversed` and links to it, and the mirror has the same lines with debits and credits swapped.
- **Chart of accounts.** `$S/ui "$RUN" open /general-ledger/accounts wait 2000 count "table tbody tr" click '::-p-xpath(//button[normalize-space()="Set up accounts"])' wait 2000 count "table tbody tr"`. Expected for a fund with no entries yet: 2 rows (the seed's shared accounts), then 20. A second click leaves 20. `Add account` opens a dialog (`[name=accountNumber]`, `[name=accountName]`): `201 POST /api/general-ledger/accounts`. `Deactivate` on that row: `200 POST …/deactivate`, and the row leaves the list unless `Show inactive` is on.
- **Close a month.** `$S/ui "$RUN" open /general-ledger/periods wait 1500 click '::-p-xpath((//div[@role="combobox"])[1])' wait 500 click 'li[data-value="1"]' wait 1000 set '[name=month]' 2026-02 click '::-p-xpath(//button[normalize-space()="Close month"])' wait 2500 report close text`. Expected: `200 POST /api/general-ledger/periods/close` and `Books closed through 2/28/2026`.
- **Refusals.** With February closed, `$S/api "$RUN" POST /api/general-ledger/journal-entries '{"fundId":1,"entryDate":"2026-02-20","description":"x","post":true,"lineItems":[{"glAccountId":<id>,"debitAmount":"100.00"},{"glAccountId":<id>,"creditAmount":"100.00"}]}'` answers `409` (`The fund's books are closed through 2026-02-28 …`). Approving a call dated in February answers the same `409` and the call stays `draft`. Lines that do not balance answer `400`. Deactivating a starter account, or one with a balance, answers `409`.
- **CSV.** `$S/api "$RUN" GET '/api/general-ledger/journal-entries/export?fundId=1&source=capital' --full`: a header row, then one row per line.
- **Proof.** `$S/sql "$RUN" 'select e.entry_number, e.source_type, e.source_id, e.source_event, a.account_number, l.debit_amount, l.credit_amount from "JournalEntries" e join "JournalEntryLineItems" l on l.journal_entry_id=e.id join "GLAccounts" a on a.id=l.gl_account_id order by e.id, l.line_number'`, and `select transaction_type, direction, amount, reference_number from "Transactions"`: one `capital_call` row per payment received and one `distribution` row per payout, each carrying its entry number.

## What each event posts

| Event | Debit | Credit |
|---|---|---|
| Call approved | 1100 Capital call receivable | 3000 Partners' capital – contributions |
| Call payment received | 1000 Cash | 1100 Capital call receivable |
| Distribution approved | 3100 Partners' capital – distributions | 2000 Distributions payable |
| Distribution paid out | 2000 Distributions payable | 1000 Cash (net), 2010 Withholding and deductions payable (the rest) |
| Management fee posted | 6000 Management fee expense | 2200 Management fee payable |
| Management fee paid | 2200 Management fee payable | 1000 Cash |
| Investment made | 1200 Investments at cost | 1000 Cash |
| Valuation | 1210 Unrealized appreciation | 4100 Unrealized gain (loss), or the reverse for a fall |
| Realization | 1000 Cash | 1200 at the cost relieved, 4000 Realized gain (loss), and 1210 reset |
| Drawdown funded | 1000 Cash | 2500 Credit facility payable |
| Interest accrued | 6200 Interest expense | 2300 Interest payable |
| Facility payment processed | 6300 Credit facility fees, 2300 Interest payable, 2500 Credit facility payable | 1000 Cash |

Cancelling an approved call or distribution, reversing a fee, and correcting or deleting an investment mirror the earlier entry instead of removing it.

## Gotchas

- The fund pickers remember the last fund for the browser session. The journal and trial balance start on `All funds`; chart of accounts and period close start on the first fund the API lists (the newest).
- A fund gets its starter accounts with its first posting, so the chart is empty for a fund nothing has happened in until `Set up accounts`.
- MUI selects have no id. Reach an account through the row: `tbody tr:nth-child(N) td:nth-child(1) [role=combobox]`, then `li[data-value=<account id>]`. Leave 600 ms or more between closing one menu and opening the next.
- A reversal of an automatic entry is dated today, or the entry's own date if that is later. A hand reversal takes the date typed in the dialog.
- A processed facility payment writes two entries: interest accrued up to the payment day, then the payment.
- Draft entries count for nothing on the trial balance.
