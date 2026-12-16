# Banking and payments

GP staff put verified bank accounts on file for investors, and turn an approved distribution into a NACHA or pain.001 payment file.

## Sub-features

- `wire-change`: a new account is requested, verified by a callback to a phone on file, and approved by someone else.
- `fund-bank-profile`: the fund's originator details, one per fund.
- `payment-batch`: built from an approved distribution, submitted, released by a second user, then downloaded.

## How to get to it (user POV)

- Sidebar: `Banking & Payments` (route `/banking`), tabs `Wire instructions`, `Payment batches` and `Fund bank profiles`.

## Driving it

Preconditions: launched, and `$S/distribution-to-payment "$RUN" --amount 90.00` run once. It drives every step of this feature and leaves a released batch. Sign in as the admin.

- **Accounts.** `$S/ui "$RUN" open /banking text`. The text has three `First Test Bank ****000<n> (ACH USD)` requests marked `activated`, and three accounts marked `active` and payable `Now`.
- **Batches.** `$S/ui "$RUN" open /banking click "::-p-text(Payment batches)" wait 1500 text`. The text has one row `Aurora Growth Fund II NACHA $90.00 3 0 … released`.
- **The file.** `$S/api "$RUN" --as manager GET /api/banking/payment-batches/1/file` answers `200` with the NACHA records: one `6…` entry per investor, `0000003000INV<id>` for 30.00.
- **Who may download.** The same call `--as analyst` answers `403`.

## Gotchas

- A new account is kept out of batches for `WIRE_CHANGE_COOLING_OFF_HOURS` (48 by default). `launch` sets it to 0; with `--cooling-off-hours 48` the batch preview lists every investor under `exceptions` with `reason: cooling_off`.
- `POST /api/banking/wire-changes` answers `422` when the investor has no phone on file. The callback must be recorded by someone other than the requester, with `contactId` `investor:phone`.
- `POST /api/banking/payment-batches/{id}/submit` answers `202`: nothing is generated until a second user approves the release in `/governance`.
