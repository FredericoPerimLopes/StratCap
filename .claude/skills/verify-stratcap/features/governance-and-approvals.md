# Governance and approvals

A money-moving action that a policy covers waits for a second user. The maker cannot approve their own request.

## Sub-features

- `policies`: one per action, off by default except `wire_instruction_change` and `payment_batch_release`, which are mandatory.
- `inbox` and `request-detail` with approve, reject and cancel.
- `audit-log`.

## How to get to it (user POV)

- Sidebar: `Governance` (route `/governance`), tabs `Approvals`, `Policies` and `Audit log`. `Review` on a row opens the request.

## Driving it

Preconditions: launched, and `$S/distribution-to-payment "$RUN" --amount 90.00` run once (it turns on `distribution_approval`).

- **Make a request as the manager.** `$S/api "$RUN" --as manager POST /api/capital-activities/distributions '{"fundId":2,"eventNumber":"DIST-PENDING","eventDate":"2026-12-16","description":"Awaiting approval","totalDistributionAmount":"60.00","distributionBreakdown":{"returnOfCapital":"0.00","gain":"60.00","carriedInterest":"0.00","managementFees":"0.00","otherFees":"0.00","expenses":"0.00"}}'`, then `$S/api "$RUN" --as manager POST /api/capital-activities/3/approve` answers `202` with an `approvalRequestId`.
- **The maker is refused.** `$S/api "$RUN" --as manager POST /api/governance/approvals/6/approve '{}'` answers `403` `The requester cannot approve or reject their own request`.
- **Approve as the admin in the browser.** `$S/ui "$RUN" open /governance text click "::-p-text(Review)" wait 1500 click "button.MuiButton-containedSuccess" wait 2500 report approved`. The text first has `Awaiting my approval (1)`; then `writes: 200 POST /api/governance/approvals/6/approve`.
- **Proof.** `$S/api "$RUN" GET /api/governance/approvals/6` has `"status": "executed"`, and `GET /api/capital-activities/3` now has `"status": "approved"`.

## Gotchas

- The ids above (activity 3, request 6) are the ones after one journey run. Read yours from the `202` answer.
- An approval answers `200` even when the approved action then fails: look for `executed`, not `failed`, in `status`.
- `--as viewer` and `--as investor` get `403` on every `/api/governance` route.
