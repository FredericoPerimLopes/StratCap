# General ledger

A manager keeps a fund's chart of accounts, writes journal entries, posts them, and reads the trial balance.

## Sub-features

- `chart-of-accounts`: empty in a new instance.
- `journal-entry`: created as `draft`, then posted.
- `trial-balance`.

## How to get to it (user POV)

- Sidebar: `General Ledger` (route `/general-ledger`, which opens `/general-ledger/journal-entries`), and `Trial Balance` (route `/general-ledger/trial-balance`).

## Driving it

Preconditions: launched and seeded.

- **Two accounts for fund 2.** `$S/api "$RUN" --as manager POST /api/general-ledger/accounts '{"accountNumber":"1000","accountName":"Cash","accountType":"asset","category":"current_assets","normalBalance":"debit","fundId":2}'` and the same with `"accountNumber":"3100","accountName":"Partners Capital - Distributions","accountType":"equity","category":"equity"`. Each answers `201`, with ids 1 and 2.
- **An entry.** `$S/api "$RUN" --as manager POST /api/general-ledger/journal-entries '{"entryDate":"2026-12-16","description":"Distribution paid","fundId":2,"lineItems":[{"glAccountId":2,"debitAmount":"90.00"},{"glAccountId":1,"creditAmount":"90.00"}]}'` answers `201` with `"status": "draft"`.
- **Post it.** `$S/api "$RUN" --as manager POST /api/general-ledger/journal-entries/1/post` answers `200` with `"status": "posted"`. Posting it again answers `400`.
- **Proof.** `$S/api "$RUN" GET "/api/general-ledger/trial-balance?fundId=2"` has `"isBalanced": true` and `90.00` on both sides. `$S/ui "$RUN" open /general-ledger/trial-balance text` has `Balanced`, `Total Debits $90.00` and `Difference $0.00`.

## Gotchas

- Approving or paying a distribution posts nothing here on this branch: the ledger stays empty until entries are written.
- An analyst and a viewer may read the ledger and get `403` on every write.
