# Capital activities

A user lists capital calls and distributions and creates one.

## Sub-features

- `activities-list` with totals.
- `activity-create`.
- `activity-approve` and `activity-payments` (not reachable yet: nothing can be created).

## How to get to it (user POV)

- Sidebar: `Capital Activities` (route `/capital-activities`).
- `New Activity` opens `/capital-activities/new`.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **List.** `$S/ui "$RUN" open /capital-activities text shot activities`. The summary line is `ok` and the text has `Total Calls`.
- **Create.** `$S/ui "$RUN" open /capital-activities/new set "#fundId" 1 fill "#eventNumber" CC-2026-001 fill "#description" "Initial capital call" set "#eventDate" 2026-03-01 set "#dueDate" 2026-03-15 fill "#baseAmount" 1000000 click "button[type=submit]" wait 3000 report after-create`. Expected: `writes: 201 …`.
- **Proof.** `$S/snapshot "$RUN" after-create`: `CapitalActivities` has one row and `CapitalAllocations` has a row per commitment.

## Gotchas

- **Create fails today** with `404`: the form posts to `/api/capital-activities`, which only serves `GET`.
- The API's own create routes (`/api/capital-activities/capital-calls`, `…/distributions`) answer `401 User not authenticated` even with a token, because no login step runs on those routes. Approve does the same.
- Commitments cannot be created on a fresh instance: they need an investor class and no endpoint makes one.
- So a seeded instance has no activities, and the list, totals, approve and payment journeys cannot be proven with data. Do not insert rows with SQL to get around it.
- The two charts do not come from the data.
