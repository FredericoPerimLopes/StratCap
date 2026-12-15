# Capital activities

A user lists capital calls and distributions and creates one.

## Sub-features

- `activities-list` with totals.
- `activity-create`.
- `activity-approve` and `activity-payments` (not driven yet).

## How to get to it (user POV)

- Sidebar: `Capital Activities` (route `/capital-activities`).
- `New Activity` opens `/capital-activities/new`.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **List.** `$S/ui "$RUN" open /capital-activities text shot activities`. The summary line is `ok` and the text has `Total Calls $25,000,000` and `Capital Calls: 1`.
- **Create.** `$S/ui "$RUN" open /capital-activities/new set "#fundId" 1 fill "#eventNumber" CC-2026-002 fill "#description" "Second capital call" set "#eventDate" 2026-03-01 set "#dueDate" 2026-03-15 fill "#baseAmount" 1000000 click "button[type=submit]" wait 3000 report after-create`. Expected: `after-create -> /capital-activities` and `writes: 201 POST /api/capital-activities/capital-calls`.
- **Proof.** `$S/snapshot "$RUN" after-create`: `CapitalActivities` has one more row and `CapitalAllocations` has one more row per commitment.

## Gotchas

- An event number can be used once per fund: a second call with the same number answers `409`. The seed uses `CC-<this year>-001`.
- New activities start as `draft`.
- The trend chart covers the last six months, so it is empty when the seeded call (2 January) is older than that.
