# Administration and configuration

Administrators approve new user accounts, assign roles, disable or re-enable accounts, and manage system-wide rules such as requiring a second approver. Managers and administrators review the audit log; every user can view record history on individual records and manage their own display preferences and two-step sign-in.

## Sub-features

- `user-admin` at `/admin/users`: pending registrations, role changes (`admin`, `manager`, `analyst`, `viewer`), disable/enable, password reset and two-step reset (`/api/admin/users`).
- `role-enforcement`: `viewer` is read-only; `analyst` drafts and calculates but cannot approve, post, complete, cancel, delete, mark paid, finalize closes, complete transfers or change statuses; `manager` can do those; `admin` manages users and system settings.
- `four-eyes` (`approvals.requireSecondApprover`) at `/configuration/system`: when enabled, the creator of a capital call, distribution, waterfall calculation or journal entry cannot approve or post it (including administrators).
- `audit-log` at `/admin/audit-log`: searchable log of API writes (`/api/audit-log`), plus per-record history (`/api/audit-log/history/:entityType/:entityId`) with secrets stripped.
- `user-preferences` at `/configuration/preferences`: date format, rows per page (`/api/configuration/preferences`) and two-step sign-in (TOTP).

## How to get to it (user POV)

- Sidebar: `Administration` > `Users` (`/admin/users`) and `Audit Log` (`/admin/audit-log`).
- Sidebar: `Configuration` > `System Settings` (`/configuration/system`) and `User Preferences` (`/configuration/preferences`).

## Driving it with ui

Preconditions: launched, seeded, signed in as an administrator.

- **Pending registration and approval.** Register an account (`POST /api/auth/register` or `/auth/register`): it starts `pending` (`is_active = false`, role `viewer`) and cannot sign in (`403`). On `/admin/users`, click **Approve** on the row, choose a role in the dialog and click **Approve** (`200 POST /api/admin/users/<id>/approve`). Role changes (`PATCH /api/admin/users/<id>`), **Disable** (`POST …/disable`) and **Enable** (`POST …/enable`) take effect immediately.
- **Require a second approver.** On `/configuration/system`, toggle `[data-testid="system-setting-approvals.requireSecondApprover"] input[type=checkbox]` (`200 PUT /api/configuration/system/approvals.requireSecondApprover`). While enabled, attempting to approve a capital call, distribution, waterfall calculation or journal entry you created is refused (`403`).
- **Audit log.** `$S/ui "$RUN" open /admin/audit-log wait 2500 count "table tbody tr"`. Every write accepted by the API appears with actor, action, entity type/id and status code; passwords, tokens and MFA secrets are stored as `[removed]`.
- **User preferences.** `$S/ui "$RUN" open /configuration/preferences wait 2000 expect "Date format"`. Changes save to `PUT /api/configuration/preferences`.

## Gotchas

- Only administrators can access `/api/admin/users` and `PUT /api/configuration/system/:key` (`403` for managers/analysts/viewers).
- Only managers and administrators can search `/api/audit-log` or view history for `user`, `account` or `system_setting`.
- Outside production, `/api/auth/login` signs in as the development administrator; real sign-in, pending-account refusal, disabled-account refusal and TOTP checks run in `tests/accessUsers.test.ts` and `tests/accessRoles.test.ts`.
