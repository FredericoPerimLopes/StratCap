---
name: verify-stratcap
description: Drive a real, isolated StratCap (fund administration web app and its REST API) in a headless browser and capture proof. Use when you must show that a change to sign-in, the dashboard, funds, fund families, investors, capital activities or their API works in the running app, not only that it builds.
---

# Verify StratCap

This skill starts a private copy of StratCap (its own Postgres, backend and frontend), drives it the way a user does, and keeps the evidence.

Run every command from the repo root. `S` below stands for `.claude/skills/verify-stratcap/scripts`.

Read [features/README.md](features/README.md) and the matching feature file before you drive. They hold the recipes and the list of journeys that fail today.

## Launch

```sh
S=.claude/skills/verify-stratcap/scripts
$S/launch --name <label>      # last line: "run folder: <absolute path>"
RUN=<that path>
$S/seed "$RUN"                # baseline data through the API
```

- Needs Node 18 or later, `npm ci` done in `stratcap/`, and Docker (or `--pg-url postgresql://user:password@host:5432/postgres`).
- The database, API and frontend all listen on 127.0.0.1, on ports the OS picks. Every launch starts with empty tables.
- Ready means `launch` ran `doctor` and every line was `ok`.
- `seed` creates one fund family, two funds, four investors, an investor class and a commitment per fund, one capital call, two GL accounts (`6100` Audit Fees, `2100` Accrued Expenses) and a credit facility on AGF1 (`Aurora Sub Line`). It exits 0 and is safe to repeat. Any `blocked` line is a new failure.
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

Steps run in order in one browser session. The sign-in is kept between calls.

| Step | Does |
|---|---|
| `login` | signs in through the login page (any credentials work outside production) |
| `open <route>` | loads a route and prints one summary line |
| `click <css>` / `press <key>` | clicks an element, presses a key |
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

## Evidence

Everything stays in `$RUN` (under `/tmp/stratcap-verify/`, or `$STRATCAP_VERIFY_ROOT`):

- `transcript.txt`: every helper call with its time, output and exit code.
- `shots/*.png` from `ui … shot`.
- `<label>.json` from `$S/snapshot "$RUN" <label>`: what each list endpoint returns, and the rows of the tables behind them.

What a proof must show:

- The real user path through the browser.
- The state before and after the step: a `snapshot` or `api` read on both sides.
- The side effect from a second view. A created record is proven by `writes: 201` and the row in a snapshot.
- Refusals too: the `writes:` line carries the server's message.
- If a journey in the feature map fails, report it with the transcript lines. Do not change the journey to make it pass.

`/tmp` does not survive a reboot. Copy the run folder somewhere else if the proof must last.

## Cleanup

```sh
$S/cleanup "$RUN"
```

Stops the two processes this run started, removes its database container and deletes `$RUN/instance/`. It never kills by name and keeps the evidence. Run it after every run, including a failed one. Safe to run twice.

## Helpers

| Helper | Invocation | Does |
|---|---|---|
| `launch` | `$S/launch [--name <label>] [--pg-url <url>] [--pg-image <image>]` | starts an instance |
| `doctor` | `$S/doctor "$RUN"` | read-only health check |
| `seed` | `$S/seed "$RUN"` | baseline data through the API, safe to repeat |
| `ui` | `$S/ui "$RUN" <steps…> [--chrome <path>]` | drives the browser |
| `api` | `$S/api "$RUN" <method> </api/…> [json \| --body @file]` | one signed-in API call |
| `wait-for` | `$S/wait-for "$RUN" <method> </api/…> <text> [seconds]` | polls until the answer contains the text |
| `snapshot` | `$S/snapshot "$RUN" <label>` | saves API and database state |
| `cleanup` | `$S/cleanup "$RUN"` | stops the instance, keeps the evidence |

`ui` needs a Chrome. It looks at `--chrome`, `$STRATCAP_VERIFY_CHROME`, system Chrome, then `~/.t3/tools`. If the host blocks Chrome's sandbox it runs without it and says so in the transcript. `lib.js`, `serve-frontend.cjs` and `bind-loopback.cjs` are internal.
