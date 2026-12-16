# FX

A manager records exchange rates. Anyone on the staff side converts amounts with them.

## Sub-features

- `rates`: spot, closing or average, one per pair, type and date.
- `convert`.
- `rate-feed` and `revaluation` (not driven yet).

## How to get to it (user POV)

- Sidebar: `FX` is not in the sidebar on this branch. Open route `/fx`.

## Driving it

Preconditions: launched.

- **Record a rate.** `$S/api "$RUN" --as manager POST /api/fx/rates '{"baseCurrency":"EUR","quoteCurrency":"USD","rateType":"spot","rate":"1.0850","effectiveDate":"2026-12-16"}'` answers `201` with `"rate": "1.08500000"`.
- **Convert.** `$S/api "$RUN" --as analyst POST /api/fx/convert '{"amount":"1000.00","fromCurrency":"EUR","toCurrency":"USD","asOfDate":"2026-12-16"}'` answers `200` with `"convertedAmount": "1085.00"`.
- **Who may record.** The same rate call `--as analyst` answers `403`.
- **Proof in the browser.** `$S/ui "$RUN" open /fx text`. The text has `EUR/USD spot 1.08500000 2026-12-16 manual` under `Active FX Rate Table`.

## Gotchas

- With no rate for the pair, `convert` answers `404` `No FX rate found for GBP/USD`, not zero.
