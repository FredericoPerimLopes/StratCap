# Fee Management

A user opens the fee dashboard and records a management fee or carried interest calculation for a fund. The calculation form does not reach the API today.

## Sub-features

- `fee-dashboard` at `/fee-management` (not driven).
- `fee-calculation-create` from the form.
- `fee-calculation-edit` (not driven; it loads hardcoded values).

## How to get to it (user POV)

- Sidebar: `Fee Management` (route `/fee-management`).
- The form is at `/fee-management/calculations/new`. `/fee-management/calculation` renders the same form.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **Create.** `$S/ui "$RUN" open /fee-management/calculations/new set "form select" 1 set "form input[type=date]" 2026-07-01 set 'form div:has(> label) input[type=date]:not([value="2026-07-01"])' 2026-09-30 fill 'input[step="0.01"]' 250000000 click "button[type=submit]" wait 2500 report fee-create text`. Expected today: `writes: none`, and the route is then `/fee-management`. Nothing was saved.
- **Proof.** `$S/api "$RUN" POST /api/fees/funds/1/management-fees/calculate '{"periodStartDate":"2026-07-01","periodEndDate":"2026-09-30","basisType":"commitments"}'` answers `200` with `basisAmount 60000000.00` and `grossFeeAmount 302465.75`: the commitment dated 2024-01-15 counts, the 92 days are inclusive of both period dates, and the fee is `basis x rate x days/365` with the rate a fraction. The `nav` basis still needs fee-basis data the seed does not create, and answers `400`/`500` as before.

## Gotchas

- The form never calls the API. Its submit waits one second, logs the payload to the console and navigates to `/fee-management`, so the user sees a success that did not happen.
- The fund list is hardcoded (`Growth Fund III`, `Venture Fund IV`, and two more). It does not show the seeded funds.
- Nothing in the UI or the seed creates fee basis data, so a `nav`-basis calculation is refused even through the API. The `commitments` basis needs no snapshot and is the one the seed can prove.
- The API computes the fee from the fund's own rate and its basis. It takes `customBasisAmount` but no fee rate, so the form's `Fee Rate` field has no counterpart. Wiring the form needs a redesign against the API once the route answers.
- The basis counts commitments by `commitmentDate`, not by when the row was entered: a commitment created today but dated last year counts for last year's fee. Before 2026-12-08 it used `createdAt` and returned a plausible `$0`.
