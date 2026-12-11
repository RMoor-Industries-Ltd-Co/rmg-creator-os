# Recoverable removal — proposed administrative interface

**Status: the HTTP API below is implemented and tested; the dashboard page is a SUBSEQUENT ENHANCEMENT and is NOT built** (the security correction does not wait on it; inventory, recovery, review and reclamation reporting are all available through the API and the runbook). Everything sits behind the existing human session guard; none of it is a worker/agent route.

## API (implemented)

| Method & path | Purpose | Who |
|---|---|---|
| `DELETE /assets/:id`, `DELETE /videos/:id` | Recoverable removal (replaces the old destructive handlers). Optional `reason` (body or `?reason=`) | allow-listed human |
| `GET /admin/trash?state=&subject=&limit=&cursor=` | Inventory (keyset-paged) | allow-listed human |
| `GET /admin/trash/:id` | One record + full event history | allow-listed human |
| `GET /admin/trash/usage` | Recoverable storage by state; approved-for-purge subtotal | allow-listed human |
| `GET /admin/trash/storage-check` | Read-only verification of the configured folders | allow-listed human |
| `POST /admin/trash/:id/restore` `{onCollision?: "rename"}` | Restore / reattach | allow-listed human |
| `POST /admin/trash/:id/hold` · `…/release` | Pending Review ⇄ Recovery Hold | allow-listed human |
| `POST /admin/trash/:id/approve-for-purge` · `…/revoke-approval` | Label + move to *02_APPROVED_FOR_PURGE* (no deletion) | **Founder + step-up** |
| `POST /admin/trash/:id/acknowledge-purge` `{reason, reclaimedBytes?, reference?}` | Record that a human already purged an approved file; verifies absence; never deletes | **Founder + step-up** |
| `GET /admin/trash/reclaimed?limit=` | Immutable list of purge acknowledgements (storage reclamation report) | allow-listed human |
| `POST /admin/trash/reconcile` | Converge DB to the provider; reads only | allow-listed human |

There is deliberately **no** `DELETE /admin/trash/*`, no purge, no empty-trash, no expiry endpoint (asserted by tests: each
returns 404). `acknowledge-purge` *records* a human action: it only reads Drive.

## Proposed dashboard: "Managed Trash" (Admin)

```
┌ Managed Trash ────────────────────────────────────────────────────────────────────────┐
│ Recoverable: 14 items · 2.3 GB   (1 item unknown size)    Automatic expiry: OFF         │
│ Approved for purge: 3 items · 410 MB     Permanent deletion: manual, Founder only      │
│ [Pending Review 9] [Approved for Purge 3] [Recovery Hold 2] [Detached 41] [Blocked 5]  │
├───────────────────────────────────────────────────────────────────────────────────────┤
│ voice.mp3   audio  4 MB   removed by editor@… 2026-12-11  “duplicate take”             │
│   from: COM / Prod 8f3a…  original folder: audio                                        │
│   [Restore] [Hold] [Details ▸]            (Founder: [Approve for purge…] needs step-up) │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

* **Details** = the event timeline (who/what/when), dependents found, permissions snapshot, and any restore drift.
* **Restore** shows the collision/location result inline and offers "restore with a new name" only after a refusal.
* **Approve for purge** is visible to everyone as disabled-with-reason; enabled only for a Founder principal with a fresh step-up,
  and its confirmation text says it only *moves* the file for manual review.
* **Storage check** banner when trash is unprovisioned: "Removal is detach-only: nothing will be moved or deleted."

## Wording change for existing screens

The current "Delete" buttons (assets, discarded renders) should read **"Remove"**, with the toast: *"Removed — recoverable from Managed
Trash"* (outcome `trash`), *"Detached from this production — the original file was not touched"* (`detach`), or the server's
refusal text (`blocked`). The dashboard already surfaces the server's `error` string, so refusals display today.

## Not in this phase
The dashboard page (it should add an *Acknowledge purge…* action, Founder + step-up, shown only for approved items, plus a *Reclaimed* tab), provisioning of the folders, and any live file movement.
