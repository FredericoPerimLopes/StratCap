---
name: verify-credit-facility-balances
description: Model-check the rules that keep a credit facility's balances right (outstanding, available, commitment, terms history, termination) across every order of drawdown, paydown, commitment and status requests. Use before you finish any change to the credit facility services, controller, routes or models, or anything new that writes a credit facility, drawdown or paydown row.
---

# Verify credit facility balances

A TLA+ model of one credit facility checks every order of up to a few requests, not just the orders a test thought of. Each request in the model is one HTTP request in the code: the controller runs it in one transaction that first locks the facility row (`lockFacility`, `SELECT ... FOR UPDATE`), so two requests on one facility never interleave mid-step.

Paths below are from the repo root. `V` is `.claude/skills/verify-credit-facility-balances`.

## The rules

| Rule | Holds when | What a user sees if it breaks |
|---|---|---|
| `StoredBalanceMatchesHistory` | The stored `outstandingBalance` equals funded drawdowns minus principal repaid. | The facility page shows a balance that the facility's own history does not add up to, and interest is charged on a different balance from the one displayed. |
| `AvailableIsHeadroom` | `availableAmount` is `totalCommitment` minus `outstandingBalance`. | The fund is offered more, or less, to draw than its commitment allows. |
| `NeverOverdrawn` | `0 <= outstandingBalance <= totalCommitment`. | The fund borrows more than the lender committed, or the balance shows below zero. |
| `TermsMatchCommitment` | The newest `termsHistory` entry has the current commitment. | Commitment fees accrue on a commitment the facility no longer has. |
| `HistoryWithinCommitment` | On every past day, what was drawn by then fits the commitment in force that day. | The record says the fund borrowed above its commitment on some day. That day's commitment fee comes out as zero, and the lender's records disagree with StratCap's. |
| `TerminationIsFinal` | A terminated facility stays terminated. | A terminated facility can be reopened and drawn on again. Its commitment fee stays stopped at the termination date. |

## Known findings

None. Every rule holds.

Two rules failed until 2026-12-08, and both were replayed through the API before and after the fix:

- **`HistoryWithinCommitment`.** Raising the commitment today, then funding a drawdown dated before the raise, put more on a past day than was committed then. `fundDrawdown` now also refuses an amount above `creditAccrual.lowestCommitmentFrom(terms, fundingDay)`.
- **`TerminationIsFinal`.** `PUT` with `facilityStatus: 'suspended'` or `'active'` reopened a terminated facility. `updateFacility` now refuses every change to a terminated facility, and `terminateFacility` refuses to terminate one again.

If a rule fails and you decide not to fix it, record it here with a `known-finding: <Rule>` line so the run expects it.

## Does your change touch this?

Yes, if it changes any file listed under `covers:` below, or adds any code that writes a credit facility, drawdown or paydown row. The run lists changed covered files, and its anchor check fails when the code a model step describes has changed. When in doubt, run it.

## Run

From the repo root:

```sh
.claude/skills/verify-credit-facility-balances/scripts/verify
```

It takes one to two minutes. It needs Node 18 or later, `git`, `curl`, and `mise` for Java. Set `STRATCAP_FORMAL_JAVA` to a Java 11+ binary to skip mise. The first run downloads TLC (`tla2tools.jar` 1.7.4, checked against its SHA-256) into `~/.cache/stratcap-formal/`. It also installs Java `temurin-21.0.13+9.0.LTS` through mise. The run prints its results folder, a fresh temp folder unless you pass `--out DIR`.

What it does, in order:

1. It lists the covered files that differ from the sync commit, including uncommitted changes.
2. It checks the anchors in `V/model/anchors.json`. These are the exact code lines that each model step describes, and the allowed list of every line that writes a facility, drawdown or paydown row. Any `DRIFT` stops the run with exit 3.
3. It runs TLC over `V/model/CreditFacilityBalances.tla` with the bounds in `V/model/CreditFacilityBalances.cfg`. A broken rule is set aside and the rest are checked again. Each broken rule gets its shortest counterexample, printed as steps that show which variables each step changed.

| Exit | Meaning |
|---|---|
| 0 | The anchors match, and exactly the known findings fail. |
| 1 | A rule outside the known findings fails, or a known finding now passes. |
| 2 | A tool or the model did not run. |
| 3 | The code no longer reads the way the model says. TLC was not run. |

## Reading a result

Read every TLC result with the pstack `/statechart` skill, whether it fails or passes. Run it on `V/model/CreditFacilityBalances.tla` with view `V/model/view.mjs`, and send its output to a scratch folder outside the repo. Pick the config by the result:

- **A rule fails:** use `V/model/chart.cfg`. It is small enough to read and still reaches every break in `variants.json`, and `/statechart` gives each broken rule's shortest path in plain words. It is too big for a diagram.
- **Everything holds:** use `V/model/picture.cfg`. It draws how a facility moves between open, suspended and terminated, drawn and undrawn. Its bounds are too small to prove anything or to find every bug.

To tell a real bug from a modeling error, map each step of the path back to the code using the table below:

- **Real bug:** every step is a request the API accepts, in that order, with those values, and the code does what the step says. Report it with the steps in the code's words. Do not weaken a rule or narrow the model to make it pass.
- **Modeling error:** some step does something the code refuses, or the model leaves out a check the code makes. Fix the model to match the code, and cite the code line. `TypeOK` failing always means the model is wrong.

## When you change the covered code on purpose

1. Read the diff against each model step it touches, using the table below.
2. Change the model so that it describes the new code, and update that step's anchors in `V/model/anchors.json` to the new lines. If the change adds a path that writes a facility, drawdown or paydown row, add the path to the model and to `writers.allowed`.
3. Run `V/scripts/verify --self-test`. Every break must be `caught`. If you changed a line that an edit in `V/model/variants.json` replaces, update that edit first.
4. Run `V/scripts/verify` and read the result with `/statechart`.
5. If a known finding was fixed, delete its `known-finding:` line. If you confirmed a new one, add a line and explain it under Known findings.
6. Move `sync-commit:` forward only after you have confirmed that the model describes every covered file at the new commit. The run must also come back as expected.

## Coverage

```text
sync-commit: d3ef4542fbba8eab6ffcfe9e1f0ce55b19d668f0
covers: stratcap/backend/src/services/DrawdownService.ts
covers: stratcap/backend/src/services/PaydownService.ts
covers: stratcap/backend/src/services/CreditFacilityService.ts
covers: stratcap/backend/src/services/creditLedger.ts
covers: stratcap/backend/src/services/creditAccrual.ts
covers: stratcap/backend/src/controllers/creditFacilityController.ts
covers: stratcap/backend/src/routes/creditFacilityRoutes.ts
covers: stratcap/backend/src/models/CreditFacility.ts
covers: stratcap/backend/src/models/CreditDrawdown.ts
covers: stratcap/backend/src/models/CreditPaydown.ts
```

| Model step | Code |
|---|---|
| One step is one locked request | `creditLedger.ts` `lockFacility` takes `transaction.LOCK.UPDATE`. `creditFacilityController.ts` runs drawdown and paydown requests through `inTransaction`, and passes a transaction to `updateFacility` and `terminateFacility`. |
| `Init` | `CreditFacilityService.ts` `createFacility`: outstanding `0.00`, available equals the commitment, one terms entry, `active`. |
| `CanDraw` | `DrawdownService.ts` `assertCanDraw`: active, not past maturity, amount within `availableAmount`. |
| `RequestDrawdown` | `DrawdownService.ts` `requestDrawdown` |
| `ApproveDrawdown`, `RejectDrawdown`, `CancelDrawdown` | `DrawdownService.ts` `approveDrawdown`, `rejectDrawdown`, `cancelDrawdown`. `lock` reads the drawdown's status again after it takes the facility lock. |
| `FundDrawdown` | `DrawdownService.ts` `fundDrawdown`, with `assertNotFuture` and `assertActivityDay` from `creditLedger.ts` |
| `InitiatePaydown` | `PaydownService.ts` `initiatePaydown`. It checks neither status nor future dates. |
| `ProcessPaydown` | `PaydownService.ts` `processPaydown`. The split is worked out again on the payment day. |
| `CancelPaydown` | `PaydownService.ts` `cancelPaydown` |
| `Payable`, `Principal` | `creditAccrual.ts` `allocatePayment`: refuses more than is owed, and pays fees, then interest, then principal. |
| `LedgerOutstandingOn`, `CommitmentOn` | `creditAccrual.ts` `computePosition` (`outstandingOn`, `termsOn`), over the rows that `creditLedger.ts` `loadLedger` reads |
| `AmendTerms` | `creditAccrual.ts` `amendTerms` |
| `ChangeCommitment` | `CreditFacilityService.ts` `updateFacility` with `totalCommitment` |
| `Suspend`, `Reactivate` | `CreditFacilityService.ts` `updateFacility` with `facilityStatus`. `creditFacilityRoutes.ts` `updateFacilitySchema` allows `active` and `suspended`. |
| `Terminate` | `CreditFacilityService.ts` `terminateFacility` |
| `NextDay` | The server clock, `toDay(new Date())` |

## Scope

**Verified.** All six rules, over every order of these requests on one facility: two drawdowns, two paydowns, amounts of 1 to 3, a starting commitment of 2 that can change to 1 or 3, three server days, maturity on day 1, and up to 1 of interest plus fees due. All six rules hold for all of them, 3,323,024 distinct states. Symmetry treats the two drawdowns as interchangeable, and the two paydowns too. That is sound for these rules, which only check states.

**Assumed, as abstractions that cover more than the code allows:**
- Interest and fees due on a day can be any amount from 0 to 1. A payment's split is therefore checked for every possible amount due, not for the accrual arithmetic in `computePosition`.
- Money is whole units, and the effective date is day 0 and never moves. `updateFacility` refuses to move it once money has moved.

**Not covered:**
- The accrual arithmetic: rates, day counts and rounding to cents. `stratcap/backend/tests/creditAccrual.test.ts` covers those.
- The borrowing base. The model has `borrowingBaseRequired` false.
- Upfront fees, rate changes, and the termination date's effect on fees.
- More than one facility, and any code path that skips the row lock. The anchors fail if a known path stops locking, and the writer list fails if new code writes a facility, drawdown or paydown row.
- A write the writer list cannot see: it matches by name, so a row held in a variable not named for what it is (`record.update(...)`), an association helper, or SQL assembled from pieces gets through.
- Whether the database actually serializes `SELECT ... FOR UPDATE` as assumed.
- Bigger bounds than those above. A bug that needs three drawdowns, or four days, is not ruled out.

## Files

- `V/model/CreditFacilityBalances.tla`: the model, with each step commented with the code it describes.
- `V/model/CreditFacilityBalances.cfg`: the bounds for `verify`.
- `V/model/chart.cfg`: smaller bounds for a broken rule's path.
- `V/model/picture.cfg`: tiny bounds for the diagram of the passing system.
- `V/model/view.mjs`: plain-English state and step labels for `/statechart`.
- `V/model/anchors.json`: the code lines each step depends on, and the allowed facility writers.
- `V/model/variants.json`: the self-test's breaks.
- `V/scripts/verify`, `V/scripts/verify.mjs`, `V/scripts/check-anchors.mjs`: the runner.
