---
name: verify-stratcap
description: Drive a real, isolated StratCap (fund administration web app and its REST API) in a headless browser, as an admin, manager, analyst, viewer or investor, and capture proof. Use when you must show that a change to sign-in, the dashboard, funds, fund families, investors, capital activities, their API or who may do what works in the running app, not only that it builds, or that a distribution reaches a payment file with the right amount per investor.
---

# Verify StratCap

This skill starts a private copy of StratCap (its own Postgres, backend and frontend), drives it the way a user does, and keeps the evidence.

Run every command from the repo root. `S` below stands for `.claude/skills/verify-stratcap/scripts`.

Read [features/README.md](features/README.md) and the matching feature file before you drive. They hold the recipes and what each one prints when it works.

## Launch

```sh
S=.claude/skills/verify-stratcap/scripts
$S/launch --name <label>      # last line: "run folder: <absolute path>"
RUN=<that path>
$S/seed "$RUN"                # baseline data through the API
```

- A private instance pays a bank account as soon as it is verified: `launch` sets the app's cooling-off period to 0 hours. `--cooling-off-hours 48` restores the app's default.
- Needs Node 18 or later, `npm ci` done in `stratcap/`, and Docker (or `--pg-url postgresql://user:password@host:5432/postgres`).
- The database, API and frontend all listen on 127.0.0.1, on ports the OS picks. Every launch starts with empty tables.
- Ready means `launch` ran `doctor` and every line was `ok`.
- `seed` creates one fund family, two funds, four investors, one commitment and one capital call dated this year. A `blocked` line and exit code 1 mean the API refused part of the baseline: report that as a failure.
- Shell variables do not survive between separate tool calls. Set `S` and `RUN` again in each one.
- Never drive ports 3000, 5000, 8000 or 5432. Those belong to the user's own instance.

## Doctor

```sh
$S/doctor "$RUN"
```

Read-only. One `ok` or `FAIL` line per check, exit 1 on any `FAIL`: the API process is the one `launch` started, the API and sign-in answer, the frontend serves, the ports are the run's own, the schema exists, and no backend source changed since launch. `ts-node` does not reload, so after a backend edit run `cleanup` and `launch` again.

Run it first whenever something fails in a way you did not expect.

## Drive

### The browser

```sh
$S/ui "$RUN" login
$S/ui "$RUN" open /funds count "table tbody tr" fill 'input[placeholder="Search funds..."]' AGF2 wait 800 count "table tbody tr"
$S/ui "$RUN" open /fund-families/new fill "#name" "Boreal Capital" click "button[type=submit]" wait 3000 report after-submit
```

Steps run in order in one browser session. The sign-in is kept between calls, separately for each role.

| Step | Does |
|---|---|
| `login` | signs in through the login page, as the admin or as the role after `--as` |
| `open <route>` | loads a route and prints one summary line |
| `click <css>` / `press <key>` | clicks an element (`"::-p-text(Add Investor)"` finds it by its text), presses a key |
| `fill <css> <text>` | replaces a field's value by typing. Use this, since forms pre-fill fields |
| `type <css> <text>` | appends to what the field holds |
| `set <css> <value>` | sets a date input or `<select>` |
| `count <css>` / `text` | counts matches, prints the page text (first 1500 characters) |
| `shot <name>` | screenshot to `$RUN/shots/<name>.png` |
| `report <label>` | state of the page now, plus every write sent since the last `open` |
| `wait <ms>` | pause |

A summary line reads `ok`, `SHOWS ERROR`, `API ERROR` or `NOT SIGNED IN`, and the exit code is 1 for the last three.

**`ok` does not mean the action worked.** A form can swallow a submit and still read `ok`. After a submit, look for `writes: 201 …` in the `report`, then confirm the record through `api` or `snapshot`.

The browser must load the app from `localhost` (the backend's CORS rule). The helpers do this.

### The API

```sh
$S/api "$RUN" GET /api/funds                 # exit 0 for 2xx, 1 otherwise
$S/api "$RUN" POST /api/investors '{"name":"A","legalName":"A","type":"institution","domicile":"US"}'
$S/wait-for "$RUN" GET /api/funds '"code":"AGF3"' 20
```

Use the API to check what the UI did. Do not use it in place of a UI journey you are asked to prove.

### As another role

`ui`, `api` and `wait-for` act as the admin unless `--as <role>` follows `"$RUN"`:

```sh
$S/api "$RUN" --as viewer PATCH /api/funds/1 '{"description":"x"}'    # HTTP 403, exit 1
$S/ui "$RUN" --as investor login text                                 # login -> /lp-portal | signed in as investor
$S/ui "$RUN" --as investor open /funds                                # sent back to /lp-portal
```

| Role | Is |
|---|---|
| `admin` | the account the backend creates when it starts in development mode |
| `manager`, `analyst`, `viewer` | staff accounts, created by the admin the first time the role is used |
| `investor` | a `viewer` tied to the first seeded investor, the way a limited partner signs in. Needs `seed` first |

Each role keeps its own browser profile, so `--as viewer login` does not sign the admin out. A change to who may do something is proven by the same call made as a role that may (2xx) and a role that may not (`403`).

## Journey: distribution to payment

```sh
$S/distribution-to-payment "$RUN"                 # 100.00 over three equal investors
$S/distribution-to-payment "$RUN" --amount 90.00
```

One command on a launched run. It seeds, gives three investors of AGF2 equal commitments and verified bank accounts, turns on maker-checker for distributions, then: the manager creates the distribution (the app calculates the waterfall per investor) and asks for approval, approves it themself and is refused (`403`), and the admin approves it; the manager builds and submits a NACHA payment batch, releases it themself and is refused, and the admin releases it; the manager downloads the file.

It prints one line per step with its status code, and exits 1 naming the step whose answer was not the expected one, or the check that did not add up: the allocations against the distribution total, and each investor's amount in the file against their allocation. Evidence goes to `$RUN/journey-<n>/`:

- `steps.txt`: every step with its status code, the parts-and-total line, and the result.
- `allocation.json`: the waterfall share and the stored amount per investor, and the parts-and-total line.
- `self-approval-refused.txt`: both refused self-approvals, with their status and answer.
- the payment file (`PB….ach`), as downloaded.

Each call is also in `transcript.txt`. Running it again on the same run reuses the setup and creates a new distribution.

## Evidence

Everything stays in `$RUN` (under `/tmp/stratcap-verify/`, or `$STRATCAP_VERIFY_ROOT`):

- `transcript.txt`: every `seed`, `doctor`, `ui`, `api`, `wait-for` and `snapshot` call with its time, output and exit code, failed calls included.
- `shots/*.png` from `ui … shot`.
- `<label>.json` from `$S/snapshot "$RUN" <label>`: what each list endpoint returns, and the rows of the tables behind them.

What a proof must show:

- The real user path through the browser.
- The state before and after the step: a `snapshot` or `api` read on both sides.
- The side effect from a second view. A created record is proven by `writes: 201` and the row in a snapshot.
- Refusals too: the `writes:` line carries the server's message.
- If a journey in the feature map fails, report it as a bug with the transcript lines. Do not change the journey to make it pass.

`/tmp` does not survive a reboot. Copy the run folder somewhere else if the proof must last.

## Cleanup

```sh
$S/cleanup "$RUN"
```

Stops the two processes this run started, removes its database container and deletes `$RUN/instance/`. It never kills by name and keeps the evidence. Run it after every run, including a failed one. Safe to run twice.

## Helpers

| Helper | Invocation | Does |
|---|---|---|
| `launch` | `$S/launch [--name <label>] [--pg-url <url>] [--pg-image <image>] [--cooling-off-hours <n>]` | starts an instance |
| `doctor` | `$S/doctor "$RUN"` | read-only health check |
| `seed` | `$S/seed "$RUN"` | baseline data through the API, safe to repeat |
| `ui` | `$S/ui "$RUN" [--as <role>] <steps…> [--chrome <path>]` | drives the browser |
| `api` | `$S/api "$RUN" [--as <role>] <method> </api/…> [json \| --body @file]` | one signed-in API call |
| `wait-for` | `$S/wait-for "$RUN" [--as <role>] <method> </api/…> <text> [seconds]` | polls until the answer contains the text |
| `snapshot` | `$S/snapshot "$RUN" <label>` | saves API and database state |
| `distribution-to-payment` | `$S/distribution-to-payment "$RUN" [--amount 100.00]` | the journey above |
| `cleanup` | `$S/cleanup "$RUN"` | stops the instance, keeps the evidence |

`ui` needs a Chrome. It looks at `--chrome`, `$STRATCAP_VERIFY_CHROME`, system Chrome, then `~/.t3/tools`. If the host blocks Chrome's sandbox it runs without it and says so in the transcript. `lib.js`, `serve-frontend.cjs` and `bind-loopback.cjs` are internal.
