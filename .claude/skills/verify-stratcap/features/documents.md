# Documents

Upload, search, filter, approve/reject, download, and delete documents linked to funds, investors, commitments, closings, transfers, or transactions.

## Sub-features

- `documents-list` at `/documents`: summary tiles, search by filename, category/entity/status filters, **Upload Document** dialog, download, approve/reject, and delete actions.
- `document-approvals` at `/documents/approvals`: queue of documents waiting for manager/admin approval.
- `document-upload` at `/documents/upload` (and the dialog on `/documents`).

## How to get to it (user POV)

- Sidebar: `Documents` (route `/documents`).
- **Pending Approvals** button opens `/documents/approvals`.

## Driving it with api & ui

Preconditions: launched, seeded, signed in.

- **Upload.** `POST /api/documents/upload` (`multipart/form-data`, field `document` plus `category`, `entityType`, `entityId`, `accessLevel`, `requiresApproval=true`) → `201` with SHA-256 checksum and `status: "pending"`.
- **List & Approvals.** `$S/ui "$RUN" open /documents wait 2000 expect "<filename>"` and `open /documents/approvals wait 2000 expect "<filename>"`.
- **Approve & Download.** `POST /api/documents/<id>/approve '{"decision":"approve","comments":"..."}'` (manager/admin only; analyst receives `403`) → `200`, `status: "approved"`. `GET /api/documents/<id>/download` streams the exact uploaded bytes with `Content-Disposition: attachment`.
- **Delete.** `DELETE /api/documents/<id>` (manager/admin only) removes both the database record and stored file.
