# Capital activities

A user lists capital calls and distributions and creates one.

## Sub-features

- `activities-list` with totals.
- `activity-create`.
- `activity-edit`.
- `activity-approve` and `activity-payments` (approve from the list or the API; payments through the API only, as no screen records them).

## How to get to it (user POV)

- Sidebar: `Capital Activities` (route `/capital-activities`).
- `New Activity` opens `/capital-activities/new`.

## Driving it with ui

Preconditions: launched, seeded, signed in.

- **List.** `$S/ui "$RUN" open /capital-activities text shot activities`. The summary line is `ok` and the text has `Total Calls`.
- **Create a capital call.** `$S/ui "$RUN" open /capital-activities/new set "#fundId" 1 fill "#description" "Initial capital call" set "#eventDate" 2026-03-01 set "#dueDate" 2026-03-15 fill "#baseAmount" 1000000 click "button[type=submit]" wait 1500 report after-create`. The form fills the event number itself. It posts to `/api/capital-activities/capital-calls`. Expected with commitments: `writes: 201 …`, a `Capital activity created` toast and the page on `/capital-activities`.
- **Create a distribution.** Same, with `set "#eventType" distribution` and no due date (the field hides). It posts to `/api/capital-activities/distributions`. Base, fee and expense become return of capital, management fees and expenses in the breakdown.
- **Edit.** `$S/ui "$RUN" open /capital-activities/2/edit wait 1500 fill "#description" "Q1 call, revised" click "button[type=submit]" wait 2000 report after-edit`. Expected: `writes: 200 PUT /api/capital-activities/2` and the page on `/capital-activities`.
- **Refusal.** `$S/api "$RUN" POST /api/capital-activities/capital-calls '{"fundId":2,"eventNumber":"CC-X-1","description":"x","eventDate":"2026-03-01","dueDate":"2026-03-15","baseAmount":"1000","totalAmount":"1000","includeClasses":[999],"allocationMethod":"pro_rata"}'`. Expected: `400 No eligible commitments found for this capital call`, and no new `CapitalActivities` row.
- **Proof.** `$S/snapshot "$RUN" after-create`: `CapitalActivities` gains one row per create (the seed adds `CC-2026-001`), and `CapitalAllocations` gains a row per eligible commitment for a capital call.
- **Approve.** `$S/ui "$RUN" open /capital-activities wait 2500 click 'button[title="Approve"]' wait 2500 report approve expect "notice not sent"`, or `$S/api "$RUN" PUT /api/capital-activities/1/approve '{}'`. Expected: `200`, the activity `approved`, its allocations `notified`, and a `warnings` list because a fresh instance has no notification template.
- **Complete.** `click 'button[title="Complete"]'` on an approved activity. While anything is unpaid: `400` and a banner saying how many allocations are not paid. Once all are paid: `200` and the activity `completed`. It records no payment itself.
- **Delete.** The red trash button, then `Delete` in the dialog. A draft, pending or cancelled activity with no money recorded and nothing linked: `200 DELETE` and the row and its allocations are gone. Otherwise `400` and a banner with the reason.
- **Bulk.** The `Change Status...` menu calls approve, complete or cancel for each selected row and lists the refusals. Cancelling a call marks its allocations `waived`; an activity with money recorded cannot be cancelled. `PUT /api/capital-activities/:id` refuses a status change.
- **Pay.** `$S/api "$RUN" PUT /api/capital-allocations/1/payment '{"paidAmount":"400.00","paidDate":"2026-03-15"}'`. Expected: `200` and the allocation `partial`. `paidAmount` is the total to date: the same total again answers `400`, and `capital_called` on the commitment equals the total, never the sum of the requests. A paid distribution allocation refuses a second payment.
- **Pay.** `$S/api "$RUN" PUT /api/capital-allocations/1/payment '{"paidAmount":"10000000.00","paidDate":"2026-02-15"}'`. Expected `200`, and the commitment's `capitalCalled` becomes the paid amount, which the waterfall and carry math then count as contributed capital.

## Gotchas

- The seed gives each fund one commitment, so a capital call on fund 1 allocates to Northwind Pension Plan. A call on a fund or class with no active commitment is refused with `400` and leaves no row.
- The form offers Equalization and Reallocation only when editing. The API has no create route for them.
- A distribution has no due date. The list shows `—` for it, and `Base` shows its return of capital.
- The two charts do not come from the data.
