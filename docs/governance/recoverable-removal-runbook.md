# Recoverable removal — operator runbook (issue #91)

Applies to RMG Creator OS. Policy: **GAPP (RPS Contract 46)** — see [`recoverable-removal-contract.md`](recoverable-removal-contract.md) for the conformance map.
**Nothing in this runbook deletes anything.** Permanent deletion is a manual Founder decision made outside the system (§6).

## 1. What "remove" does now

| You remove… | What happens | Bytes |
|---|---|---|
| a file this app generated/uploaded into its own folder | moved to **01_PENDING_REVIEW** (managed trash) | safe, restorable |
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
* **Decided layout (GAPP, Founder directive):** `RMG_CREATOR_OS/13_MANAGED_TRASH/{01_PENDING_REVIEW, 02_APPROVED_FOR_PURGE, 03_RECOVERY_HOLD}`.
  Numeric slot **`13` is free** (re-verified 2026-12-11: the root holds `00_`…`12_`, `99_SANDBOX_LAB` and documents; a title search for
  `13`, `TRASH` and `MANAGED` under the root returned nothing). The earlier `99 — TRASH` proposal is withdrawn (it collided with `99_SANDBOX_LAB`).
* **Ownership / permissions:** the root is owned by the Founder's business account with one writer collaborator (the Founder's second account). The connector used for discovery reported limited capabilities, which says nothing about the application's own
  credentials. The application's real ability to move files and write to the trash folders is verified by the read-only
  endpoint `GET /admin/trash/storage-check` once ids are configured (it checks existence, not-in-provider-trash, writability,
  and that the three folders sit under the root). It creates and moves nothing.

## 3. Provisioning instructions (NOT done — requires Founder authorization; nothing has been created)

Exact, manual steps. Perform them only after the Founder authorizes provisioning.

1. **Account.** Sign in to Google Drive as the account whose OAuth refresh token the application uses (the one in Doppler as the
   Drive credential), *or* as the Founder's business account (owner of `RMG_CREATOR_OS`) and then share to that account with **Editor** in step 4.
   The application's effective account is not visible from the discovery connector; step 6 proves it.
2. **Create** in *ordinary* My Drive storage (never Drive's own Trash — it expires items after 30 days, which the policy forbids):
   ```
   RMG_CREATOR_OS/13_MANAGED_TRASH
   RMG_CREATOR_OS/13_MANAGED_TRASH/01_PENDING_REVIEW
   RMG_CREATOR_OS/13_MANAGED_TRASH/02_APPROVED_FOR_PURGE
   RMG_CREATOR_OS/13_MANAGED_TRASH/03_RECOVERY_HOLD
   ```
   Use exactly these names; do not put anything else inside.
3. **Ownership.** The folders are owned by the Founder's business account (inherit from the root). Do not transfer ownership.
4. **Permissions.** Share `13_MANAGED_TRASH` only with the Founder and the application's account (Editor). Do not add "anyone with the link",
   domain sharing or agents. Folders are a holding area, not a collaboration space.
5. **Record the four folder ids** in Doppler `master-atelier` / `prd` (values stay out of Git; names are already passed through by
   `infra/control-server/docker-compose.yml`): `GDRIVE_TRASH_FOLDER_ID` (= `13_MANAGED_TRASH`), `GDRIVE_TRASH_PENDING_FOLDER_ID`,
   `GDRIVE_TRASH_APPROVED_FOLDER_ID`, `GDRIVE_TRASH_HOLD_FOLDER_ID`. Optionally `GDRIVE_OWNED_FOLDER_IDS` (folders the app writes generated
   files into) and `GDRIVE_PROTECTED_FOLDER_IDS` (library/masters — never moved). Redeploy so the gateway picks them up (separate authorization).
6. **Verify (read-only).** `GET /admin/trash/storage-check` must report `ok: true`: each folder exists, is not in provider trash, is writable
   by the application's account, and the three label folders sit under the root. Any `false` means the application's account lacks rights — fix
   the sharing, not the code. It creates and moves nothing.
7. Until step 6 passes, removal is **detach-only** — safe by default. Nothing is ever moved to an unverified folder.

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
(items, bytes, items with unknown size), the **approved-for-purge** subtotal and **reclaimed** storage acknowledged so far.
Marking an item *approved for purge* (`POST …/approve-for-purge`) requires the Founder principal **and** a fresh step-up. It only moves
the file to **02_APPROVED_FOR_PURGE**; nothing is deleted. `…/revoke-approval` undoes it. Automatic expiration is disabled and there is
no purge endpoint.

## 6. Manual permanent deletion and its acknowledgement

The system never deletes. A human does, and the system then *records that fact*.

1. Founder reviews `approved_for_purge` items and the usage report.
2. Founder confirms each file is not needed (open it; check the dependents in `GET /admin/trash/$ID`).
3. Founder deletes the file **personally in the storage console**, permanently (empty it from Drive's Trash too if it passed through it).
4. Founder acknowledges it: `POST /admin/trash/$ID/acknowledge-purge` with `{"reason":"…","reclaimedBytes":N?,"reference":"…"?}` — Founder principal **and** a fresh step-up.
   The server re-reads Drive and records the acknowledgement **only if** the item was approved for purge **and** the file is verifiably gone.

   | Answer | Meaning / action |
   |---|---|
   | `200 ok, systemDeleted:false` | recorded; state is `purge_acknowledged` (immutable, terminal) |
   | `200 idempotent:true` | already recorded; the original acknowledgement is returned unchanged |
   | `409 file_still_present` / `file_in_provider_trash` | not purged yet (Drive's own Trash is *not* a purge) — finish the deletion first |
   | `409 purge_not_approved` | the item was never approved for purge; **it cannot be acknowledged**. If its file vanished, it is an *unexpected disappearance* (below) |
   | `502 absence_not_verified` / `503 storage_unavailable` | Drive could not be read; **an error is never treated as "gone"**. Retry later |
   | `400 reason_required` / `invalid_reclaimed_bytes` | fix the request |
5. Reconcile (`POST /admin/trash/reconcile`) classifies anything it cannot explain under `unresolved`:
   * `awaiting_purge_acknowledgement` — approved item whose file is gone: acknowledge it (step 4).
   * `inconsistent` — the file is not where the ledger says: in two folders at once, outside managed trash, in the storage provider's own (auto-expiring) trash, in the approved-for-purge folder **without** a Founder approval, or the provider could not be read. Reconcile **never** promotes anything to *approved for purge* from a folder position — only a Founder action does — and never acts on a provider read error. Fix the cause (move the file back, restore it from the provider's trash) and re-run.
   * `unexpected_missing` — a file missing from any *other* trashed state: **not a purge**. Investigate (`GET /admin/trash/$ID`, Drive activity/versions). It stays unresolved until a human resolves it; it cannot be acknowledged.
6. **Reclamation reporting.** `GET /admin/trash/usage` → `reclaimed {items, bytes, itemsWithUnknownSize}`; `GET /admin/trash/reclaimed?limit=` lists every acknowledgement
   (who, when, why, reported bytes, size snapshot, reference). Reported bytes win over the recorded size snapshot.

**Reading the acknowledgement's evidence.** Drive answers "not found" both when a file was deleted and when this application's credential can no longer see it. The record therefore states *"not visible to the application credential"* and rests on the Founder's console deletion; put the console reference in `reference`.

**Authoritative list of what is approved for purge** is the API (`GET /admin/trash?state=approved_for_purge`), not the contents of the Drive folder: a file dragged into that folder by hand is flagged `inconsistent` and is not approved.

## 7. Legacy rows

Assets created before this change have no recorded origin (`assets.origin IS NULL`) and stay **unverified: detach-only** — their files are never moved.
There is **no bulk ownership backfill**, by decision. A human may, for specific ids and after checking the file's folder, set
`origin = 'generated' | 'uploaded'` to make one eligible. Reconciling legacy provenance at scale is a **separate initiative owned by GNUVERSE Control** and needs its own governance.

## 8. Error codes

`not_found` 404 · `active_dependency` / `approved_video` 409 · `move_not_permitted` / `trash_unavailable` 409 ·
`move_failed` / `move_unverified` / `restore_move_failed` / `restore_unverified` 502 · `commit_failed` 500 (recoverable) ·
`restore_collision` / `original_location_missing` / `file_missing` / `restore_metadata_missing` / `not_restorable` /
`restore_in_progress` / `transition_not_allowed` / `not_in_trash` 409 · `trash_not_configured` 503 ·
`purge_not_approved` / `file_still_present` / `file_in_provider_trash` 409 · `absence_not_verified` 502 · `storage_unavailable` 503 · `reason_required` / `invalid_reclaimed_bytes` 400 ·
`provider_unavailable` 502 (a storage read failed — nothing was changed; retry) · `concurrent_change` 409 · `origin_not_allowed` 403 (browser request from a foreign origin; allow extra origins with `REMOVAL_ALLOWED_ORIGINS`) ·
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
