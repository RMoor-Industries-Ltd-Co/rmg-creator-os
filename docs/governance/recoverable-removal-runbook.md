# Recoverable removal — operator runbook (issue #91)

Applies to RMG Creator OS. Contract: [`recoverable-removal-contract.md`](recoverable-removal-contract.md).
**Nothing in this runbook deletes anything.** Permanent deletion is a manual Founder decision made outside the system (§6).

## 1. What "remove" does now

| You remove… | What happens | Bytes |
|---|---|---|
| a file this app generated/uploaded into its own folder | moved to **01 — Pending Review** (managed trash) | safe, restorable |
| a library original / attached reference | the reference is detached from the production | **never touched** |
| a file also used elsewhere | the reference is detached | **never touched** |
| a character's portrait/reference, or an approved render | **refused** (409) with the list of dependents | untouched |
| anything, while managed trash is **not provisioned** | detach-only | **never touched** |

Every case is recorded in the ledger (who, why, when, where it was, its size/hash/permissions) and is reversible.

## 2. Verified storage root (read-only discovery, 2026-12-11)

Checked through the Founder's Drive connector. **Nothing was created or changed.**

* Root `RMG_CREATOR_OS` exists; owner is the Founder's business account; private.
* Children follow `NN_UPPER_SNAKE`: `00_EXECUTIVE_CONTROL_CENTER` … `12_ARCHIVE`, plus `99_SANDBOX_LAB`, plus a few documents.
* **No managed-trash folder exists anywhere** (title search for *TRASH / Trash / Pending Review / Recovery Hold* found nothing).
* **Naming conflict:** the proposed `99 — TRASH` shares its number with `99_SANDBOX_LAB` and uses a different separator style
  (`—` as used in the Dropbox convention) than this root. Folder names are *configuration*, not code — choose before provisioning.
  A convention-matching option: `13_MANAGED_TRASH` / `01_PENDING_REVIEW` / `02_APPROVED_FOR_PURGE` / `03_RECOVERY_HOLD`.
* **Permissions:** the connector used for discovery reported limited capabilities, which says nothing about the application's own
  credentials. The application's real ability to move files and write to the trash folders is verified by the read-only
  endpoint `GET /admin/trash/storage-check` once ids are configured (it checks existence, not-in-provider-trash, writability,
  and that the three folders sit under the root). It creates and moves nothing.

## 3. Provisioning plan (NOT done — needs Main Office approval)

1. Founder (or an authorized operator) creates the four folders **in ordinary Drive storage** under the root. Do **not** use Drive's
   own Trash (it expires files automatically after 30 days — exactly what the policy forbids).
2. Record the four folder ids in Doppler (`master-atelier` / `prd`): `GDRIVE_TRASH_FOLDER_ID`, `GDRIVE_TRASH_PENDING_FOLDER_ID`,
   `GDRIVE_TRASH_APPROVED_FOLDER_ID`, `GDRIVE_TRASH_HOLD_FOLDER_ID`. Optionally `GDRIVE_OWNED_FOLDER_IDS` /
   `GDRIVE_PROTECTED_FOLDER_IDS` (comma lists). Never put values in Git.
3. Restrict sharing on the trash tree to the Founder and the application's account (it is a holding area, not a collaboration space).
4. Deploy (separate authorization), then `GET /admin/trash/storage-check` must report `ok: true`.
5. Until step 4 passes, removal is detach-only — safe by default.

## 4. Recovery procedures

All routes need an allow-listed human session. Replace `$ID` with the removal id from `GET /admin/trash`.

| Situation | What you see | Do this |
|---|---|---|
| **Removed the wrong thing** | item in `pending_review` | `POST /admin/trash/$ID/restore` |
| **Restore refused: `restore_collision`** | another file with the same name is at the original location | resolve it, or `restore` with `{"onCollision":"rename"}` (restores as `name (restored xxxxxxxx).ext`; never overwrites) |
| **`original_location_missing`** | the original folder is gone | recreate/restore that folder in Drive, then retry. The file is still safe in trash |
| **`file_missing`** | trash no longer holds the file | stop; do not retry. Someone moved/removed it by hand. Check `GET /admin/trash/$ID` events, then Drive's version/activity history |
| **`commit_failed` (500) on removal** | file is in trash, record is `moving` | `POST /admin/trash/reconcile` (safe to repeat). It completes the record from the provider's truth |
| **`move_unverified` (502)** | provider acknowledged, state unclear | `POST /admin/trash/reconcile`; it reports what it found. Nothing is lost either way |
| **`move_failed` / `move_not_permitted` / `trash_unavailable`** | removal refused; nothing changed | fix permissions / trash folder, then remove again |
| **Reference detached by mistake** | state `detached` | `POST /admin/trash/$ID/restore` reattaches it (no file movement) |
| **Item sits in Recovery Hold** | held | `POST …/release` (→ Pending Review) or `restore` directly |
| **Unsure what happened** | — | `GET /admin/trash/$ID` shows the record **and the full event history** |

`POST /admin/trash/reconcile` only *reads* Drive and corrects the database; it never moves or deletes. Run it after any
incident and after anyone moves files in trash by hand (the **folder is the truth** for an item's label).

**Permission drift:** if sharing changed while a file was in trash, restore succeeds and the event records
`permissionDrift`. The system never changes sharing; review it in Drive.

## 5. Founder review of trash

`GET /admin/trash?state=pending_review` lists what is waiting. `GET /admin/trash/usage` shows recoverable storage by state
(items, bytes, items with unknown size) and the **approved-for-purge** subtotal. Marking an item *approved for purge*
(`POST …/approve-for-purge`) requires the Founder principal **and** a fresh step-up. It only moves the file to
**02 — Approved for Purge**; nothing is deleted. `…/revoke-approval` undoes it. Automatic expiration is disabled and there is
no purge endpoint.

## 6. Manual permanent deletion (outside the system)

1. Founder reviews `approved_for_purge` items and the usage report.
2. Founder confirms each file is not needed (open it; check the dependents in `GET /admin/trash/$ID`).
3. Founder deletes in the storage console, personally.
4. Founder records the reclamation (date, items, bytes) in their own log. The ledger will show those items as *unresolved
   — file missing from managed trash* on the next reconcile. **A post-purge acknowledgement is an open proposal** (contract §13).

## 7. Legacy rows

Assets created before this change have no recorded origin (`assets.origin IS NULL`) and are treated as **unverified: detach-only**
(their files are never moved). To make an old production-owned file eligible for trash, a human decides and sets
`origin = 'generated' | 'uploaded'` for specific ids after checking the file's folder. No bulk backfill is provided on purpose.

## 8. Error codes

`not_found` 404 · `active_dependency` / `approved_video` 409 · `move_not_permitted` / `trash_unavailable` 409 ·
`move_failed` / `move_unverified` / `restore_move_failed` / `restore_unverified` 502 · `commit_failed` 500 (recoverable) ·
`restore_collision` / `original_location_missing` / `file_missing` / `restore_metadata_missing` / `not_restorable` /
`restore_in_progress` / `transition_not_allowed` / `not_in_trash` 409 · `trash_not_configured` 503 ·
`founder_required` / `step_up_required` 403 · `session_required` 401 · `removal_protection_unverified` 503 (attach).

## 9. Other destructive paths inspected (issue #91)

Searched all `DELETE` routes, `db.delete(...)` and Drive writes in the gateway (2026-12-11). **Only two paths could destroy a file,
and both are replaced** (`DELETE /assets/:id`, `DELETE /videos/:id` — each called `drive.deleteFile`, which no longer exists).

| Path | What it does | Verdict |
|---|---|---|
| `DELETE /productions/:id/broll/scenes/:sid`, `…/takes/:tid` | edits the `broll_scenes` JSON on the production row; Drive files are untouched | **Metadata loss, not file loss.** The scene/take record is dropped irreversibly. Out of scope here; candidate for the same ledger pattern |
| `DELETE /queue/:id` | cancels a queued job (state change) | not destructive |
| `DELETE /allen/memory/:id`, `/allen/transcripts/:id`, `/feeds/:id` | hard-delete non-asset rows | out of scope (not assets); noted for the policy owner |
| `POST /videos/:id/save-to-drive`, `…/tags`, B-roll library save | `updateFile` rename / re-parent / description | moves and metadata only; no deletion |
| `POST /productions/:id/assets/attach` | creates an asset row pointing at a library file | now records `origin='attached'` and is **blocked unless removal protection is verified** |
