# Recoverable removal — release plan (issue #91, PR #92)

Policy: GAPP (RPS Contract 46, proposed — RPS PR #105). This plan changes nothing by itself: **no merge, production migration, folder
provisioning, live file movement or deployment happens without the applicable Founder / Main Office authorization.**

## 1. What a merge to `main` triggers (verified from `.github/workflows/`)

| Stage | Trigger | Effect |
|---|---|---|
| **Merge** | the merge itself | a commit on `main`. `main` has **no branch protection** (API 404), so merge gating is discipline (PIAAR Rule 4), not a platform control |
| **CI** (`ci.yml`) | push to `main` | typecheck → test (real PostgreSQL 16 service) → build |
| **Publish Images** (`publish-images.yml`) | `workflow_run` of CI, only when it succeeded on `main` | builds and pushes `ghcr.io/…/rmg-creator-os/*` tagged with the 7-char SHA |
| **Deploy** (`deploy.yml`, environment `control`) | `workflow_run` of Publish Images (success, branch `main`); also manual `workflow_dispatch` (`image_tag`) | copies compose/Caddyfile/`deploy.sh` to the production control server, runs `deploy.sh`, which pulls the image, recreates containers and runs the **post-deploy health gate** (`/api/health` incl. postgres) |
| **Preview** | **none** | Creator OS has no Preview stage (Preview Gateway is a separate repository). **Merge ⇒ production deploy is automatic** |
| **Production promotion** | = the Deploy stage above | there is no separate manual promotion step; the `control` environment's protection rules (required reviewers, if any) could not be read with the available token — confirm in repo settings |
| **Migration** | gateway start | `runMigrations` applies `0025` automatically in production when the new container starts |

**Consequence:** authorizing the merge authorizes a production deployment and the production migration. The merge authorization
request therefore asks for exactly that, once, explicitly.

## 2. Migration `0025_recoverable_removal` (additive)

* Adds nullable `assets.origin`, `assets.removal_id`, `videos.removal_id`; tables `removal_ledger`, `removal_events`, `removal_purge_acks`;
  the one-active-removal partial unique index; immutability triggers (UPDATE/DELETE/TRUNCATE guards).
* No existing column or row is altered or dropped; existing assets get `origin = NULL` (legacy ⇒ detach-only). Empty new tables ⇒ fast.
* Idempotent (`IF NOT EXISTS`, journaled by Drizzle). No other open PR touches migrations (no `0025` collision at the time of writing; re-check at merge).
* Verified on a real PostgreSQL 16.15 from an empty database and by CI (postgres:16 service).

## 3. Behaviour change on deploy (operators should expect)

1. **`DELETE /assets/:id` and `DELETE /videos/:id` no longer delete files.** Until managed trash is provisioned they only *detach* the reference
   (bytes untouched); the response says `outcome: "detach"`. Storage is therefore **not reclaimed** until provisioning + manual purge.
2. Attaching authoritative library originals is allowed **only** when removal protection verifies (client has no delete + ledger reachable); otherwise 503 `removal_protection_unverified`.
3. Removed rows disappear from lists (tombstoned), they are not deleted; restore via `POST /admin/trash/:id/restore`.
4. New env names (empty defaults) are passed through by `infra/control-server/docker-compose.yml` — the trash/owned/protected folder ids, the previously unforwarded `GDRIVE_LIBRARY_FOLDER_ID` / `GDRIVE_SCRIPTS_FOLDER_ID` / `GDRIVE_YOUTUBE_FOLDER_ID` (so the protected set is no longer silently empty in production), and `REMOVAL_ALLOWED_ORIGINS`. **No new secret is required** and no Doppler change is needed to deploy.
5. The shared B-roll **library** folder (`GDRIVE_BROLL_FOLDER_ID`) is no longer treated as production-owned: library clips are referenced from other productions, so they are detach-only unless an operator opts the folder in via `GDRIVE_OWNED_FOLDER_IDS`.
6. State-changing removal requests carrying a foreign `Origin` (or `Sec-Fetch-Site: cross-site|same-site`) are refused with `origin_not_allowed`. The dashboard and API share one origin in production, so nothing changes for operators.

## 4. Rollback plan

| Situation | Action |
|---|---|
| Prefer | **Roll forward** with a fix. The change is additive and the new behaviour is the safe one |
| Application fault, schema fine | redeploy a fixed image (`workflow_dispatch` with `image_tag`) |
| Image rollback to the pre-#92 image | **Do not do this casually: the old image still contains `DELETE /assets/:id` / `DELETE /videos/:id` handlers that permanently delete Drive files.** If it is unavoidable, first block those two routes at the reverse proxy (Caddy) for the duration, with Main Office authorization, then roll back |
| Schema | **Never drop `removal_*` tables or triggers once any row exists** — they are evidence. The new tables/columns are inert for the old image, so no schema rollback is needed. Pre-data only (no rows yet): `DROP TABLE removal_purge_acks, removal_events, removal_ledger CASCADE; ALTER TABLE assets DROP COLUMN origin, DROP COLUMN removal_id; ALTER TABLE videos DROP COLUMN removal_id;` and delete the `0025` journal row — only with explicit authorization |
| Data safety | no file is moved or deleted by the deploy itself; the worst failure mode is "removal detaches instead of trashing" |

## 5. Recommended merge method

**Squash merge** (the repo allows squash/merge/rebase; recent history on `main` is linear). One commit on `main` gives a single, atomic
revert point (`git revert <sha>`) for a change that spans schema + gateway + docs, and keeps the PR description as the commit body.
Merge only after the Founder authorizes **this PR at its final head SHA**; use `gh api` with `sha=<head>` so GitHub refuses if the head moved.

## 6. Post-merge verification (PIAAR Rule 7 — on the exact merge commit)

1. Fetch `main` fresh; confirm the merge commit and that `main`'s tree equals the authorized head's tree.
2. Re-run on that exact commit: `pnpm typecheck`, `pnpm test` (with `TEST_DATABASE_URL`), `pnpm build`, `pnpm lint`.
3. Watch **CI → Publish Images → Deploy** to completion for that SHA; the deploy's health gate must pass.
4. `GET /api/health` is healthy incl. postgres; confirm migration `0025` applied (journal row; tables exist).
5. `GET /admin/trash/storage-check` — expected `ok:false / not configured` until provisioning (that is the safe default); `GET /admin/trash/usage` responds.
6. Non-destructive behavioural check with a **throwaway test asset created for the purpose** (never a real one): remove it ⇒ response `outcome:"detach"`, bytes untouched; restore ⇒ reattached. Skip any step that would move a real file before provisioning is authorized.
7. Confirm no remaining delete path: `grep deleteFile` in the deployed commit is empty except the protection self-check guard string.
8. Only after 1–7: reconcile **Issue #91** (comment + close), update the GNUVERSE Control security finding #1, and — **only then** — Main Office may lift the original-asset handoff restriction (`attach_hazard`). Until then the restriction stays in force.
9. Provisioning (`13_MANAGED_TRASH`) is a separate authorization, then re-run storage-check and a single supervised removal.

## 7. Not part of this release

Dashboard page · folder provisioning · legacy-asset provenance reconciliation (GNUVERSE Control) · metadata-only deletions (B-roll scene/take JSON, memory/feeds).
