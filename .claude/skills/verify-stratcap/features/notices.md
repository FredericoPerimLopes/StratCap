# Notices and mail

Investors get an email with a PDF notice when a capital call or distribution is approved, and a payment reminder on request. Every message is kept and shown on the Outbox & Sent Mail screen.

## Sub-features

- `notice-on-approval`: one notice per allocation, written after the approval is saved.
- `notice-pdf`: per investor, from the capital activity page.
- `payment-reminders`: only to investors who still owe money on an approved call.
- `mail-outbox`: list, view, resend (admins and managers).
- `notice-templates` and `wire-instructions`, with a preview against a real activity.
- `password-reset-mail`.

## How to get to it (user POV)

- Sidebar: `Notices` > `Outbox & Sent Mail` (`/mail`) and `Notice Templates` (`/notice-templates`).
- The `Notice` column, the `Notice PDF` row button and `Send reminders` are on `/capital-activities/:id`.

## Driving it with ui

Preconditions: launched, seeded without `--paid` (the seed call `CC-2026-001`, activity 1, is a draft), signed in. The instance has no SMTP server, so every message with an address ends `outboxed` and nothing is emailed.

- **Give an investor an email.** `$S/api "$RUN" PATCH /api/investors/1 '{"primaryEmail":"treasury@northwind.example.com"}'`. The validator refuses addresses ending in `.example`; use `example.com`.
- **Approve and see the notice.** `$S/ui "$RUN" open /capital-activities/1 wait 2000 click '::-p-xpath(//button[normalize-space()="Approve"])' wait 3500 report approve text`. Expected: `writes: 200 POST /api/capital-activities/1/approve`, a banner `Mail is not set up (no SMTP server is configured), so 1 investor notice is held in the outbox and was not emailed`, and `In outbox` in the row's Notice column. Without the email the banner is `… not sent because the investor has no contact email: Northwind Pension Plan` and the column reads `No email`.
- **Proof.** `$S/sql "$RUN" 'select id, kind, status, to_address, allocation_id from "MailMessages" order by id'`: one `capital_call` row per allocation, `outboxed` (or `no_address` with a null address), each with one row in `MailAttachments`.
- **Outbox.** `$S/ui "$RUN" open /mail wait 2500 text click '::-p-xpath((//button[normalize-space()="View"])[1])' wait 2000 shot message`. The page says mail is not set up, the filter chips carry counts, and the dialog shows the rendered message and its PDF attachment.
- **Resend.** `click '::-p-xpath((//button[normalize-space()="Resend"])[1])'`. Expected: `writes: 200 POST /api/notices/mail/<id>/resend`. A `no_address` message is sent to the address now on the investor; while there is still none it answers `400 … still has no contact email. Add one on the investor page, then resend.`
- **Notice PDF.** `click '::-p-xpath((//button[normalize-space()="Notice PDF"])[1])'` on the activity page downloads it (`absent "could not be downloaded"`). The same file: `GET /api/notices/activities/<activity id>/allocations/<allocation id>/pdf` answers `200 application/pdf`. A draft activity's PDF is stamped `DRAFT - NOT ISSUED`.
- **Reminders.** On an approved call with something unpaid: `click '::-p-xpath(//button[normalize-space()="Send reminders"])' wait 4000 report reminders text`. A confirm box is accepted. Expected: `writes: 200 POST /api/notices/activities/<id>/reminders` and a toast such as `1 reminder held in the outbox because mail is not set up, 1 investor skipped for having no contact email, 1 investor skipped as already paid or waived.` Paid and waived allocations get no `reminder` row. On a call that is not `approved`: `400`.
- **Templates.** `$S/ui "$RUN" open /notice-templates wait 2500 click '[data-template-type="reminder"] button' wait 2500 fill "#templateSubject" 'Overdue: {{investor.name}} owes {{amount.outstanding}}' wait 2500 click "#saveTemplate" wait 2500 report save`. The right-hand pane previews against a real call (`#previewSubject`). Expected: `201 POST /api/notices/templates`. An unknown merge field answers `400 Unknown merge field: {{…}}`. `Templates for` switches between the default and one fund; a fund's wire instructions are edited under the cards (`#wire-bankName`, `#saveWire`).
- **Password reset.** `$S/api "$RUN" POST /api/auth/password/forgot '{"email":"test@example.com"}'` (the development admin exists once anyone has signed in). Expected: `200` with no token, and a `password_reset` row, `sensitive`, whose text holds the link.

## Gotchas

- Mail goes out after the approval is saved, in the background. A row can read `queued` for a moment; the activity page polls until it settles.
- With `SMTP_HOST` unset the transport is the outbox. Never set it in a run: the harness must not send email.
- Only admins see `password_reset` messages. Once SMTP has sent one, its body is replaced, so it cannot be resent.
- Resending a `sent` message makes a copy (`resend_of_id`); resending a held, failed or no-address one reuses the row.
- The preview needs a capital call (or distribution) to exist; with none it answers `400 There is no capital call … to preview with yet`.
- Notices skip `waived` and `cancelled` allocations.
