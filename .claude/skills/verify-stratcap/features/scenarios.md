# Scenarios

A manager asks what LPs and the GP would get if the waterfall terms or the exits changed, and compares the answers with the fund as it stands. Nothing here changes the fund's records.

## Sub-features

- `scenario-compare` at `/scenarios`: the base case and every saved scenario, one row each.
- `scenario-create` at `/scenarios/new?fundId=<id>`: starts from the base case, reruns as you type.
- `scenario-edit` at `/scenarios/<id>`, `scenario-copy`, `scenario-delete` (a confirm box).
- Terms: European or American, simple or compounding hurdle, up to six hurdle tiers, catch-up.
- `scenario-spread-exits`: adds N equal yearly distributions in one step.
- `scenario-adopt`: **Adopt on fund** on a saved scenario row (manager/admin only, `POST /api/scenarios/:id/adopt`) writes the scenario's waterfall structure (`waterfall_terms`) onto the fund and syncs hurdle 1 onto the fund's preferred return and carry rates.

## How to get to it (user POV)

- Sidebar: `Scenarios`. Without `?fundId=`, the page opens on the first fund in the list.
- **New scenario** on that page. The row icons edit, copy and delete.

## Driving it with ui

Preconditions: launched, `seed "$RUN" --paid`, signed in. `S` and `RUN` set. AGF1 then has one 10M capital call dated 2026-02-01, paid in, and no distributions.

**Create.** Add a 15M exit on 2026-12-01 to the base case. Investors get 14,000,000 and the GP 1,000,000: capital 10M, preferred 664,109.59, catch-up 166,027.40, the rest 80/20.

```sh
$S/ui "$RUN" login open "/scenarios?fundId=1" expect "Fund as it stands" click '::-p-text(New scenario)' wait 2000 fill 'input[name="name"]' "Base plus exit" fill 'input[name="exitsTotal"]' 15000000 fill 'input[name="exitsYears"]' 1 set 'input[name="exitsFirst"]' 2026-12-01 click '::-p-text(Add exits)' wait 1500 expect '$14,000,000' expect '$1,000,000' shot scenario-editor click '::-p-text(Save scenario)' wait 2000 report scenario-save expect "Base plus exit"
```

Expected: `writes:` ends in `201 POST /api/scenarios`, and every `expect` is `ok`.

**Copy with different terms.** At 15% carry the GP gets 750,000.

```sh
$S/ui "$RUN" open "/scenarios?fundId=1" click '::-p-aria(Copy Base plus exit)' wait 2000 fill 'input[name="name"]' "Carry 15" fill 'input[aria-label="Hurdle 1 carry"]' 15 wait 1500 click '::-p-text(Save scenario)' wait 2000 report scenario-copy expect '$750,000' shot scenario-compare
$S/sql "$RUN" 'select id, name, terms from "WaterfallScenarios" order by id'
```

Expected: both rows on screen and in the database, with carry `0.2` and `0.15`.

**Delete.** The helper accepts the confirm box and prints it.

```sh
$S/ui "$RUN" open "/scenarios?fundId=1" click '::-p-aria(Delete Carry 15)' wait 2000 report scenario-delete absent '$750,000' expect "Base plus exit"
$S/sql "$RUN" 'select count(*)::int as scenarios from "WaterfallScenarios"'
```

Expected: `200 DELETE /api/scenarios/<id>` and `{"scenarios":1}`.

**Other handles.**

- Hurdle fields: `input[aria-label="Hurdle <n> rate"]`, `… carry`, `… catch-up`. Percentages as typed.
- Cash flow rows: `input[aria-label="Cash flow <n> amount"]`, `… date`, `… deal` (American only).
- Buttons: `::-p-text(Add hurdle)`, `::-p-text(Add capital call)`, `::-p-text(Add distribution)`.
- The waterfall style and hurdle accrual are MUI selects with no id. Open one by its label, then click `li[data-value="american"]` or `li[data-value="compound"]`. Not driven yet.

**Every waterfall type, by number.** `$S/prove-waterfall "$RUN"` covers the engine behind this page (see [waterfall.md](waterfall.md)).

## Gotchas

- Without `--paid` the base case is empty: a capital call counts only for what has been paid on it.
- The editor reruns 400 ms after the last edit. Give it a `wait` before you `expect` a figure.
- **Save scenario** stays disabled until there is a name and every field is valid.
- `expect` matches anywhere on the page. Choose a figure that only the row under test can show.
