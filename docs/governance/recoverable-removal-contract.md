# Recoverable removal — implementation conformance record (Creator OS)

> **This is NOT the policy.** The authoritative policy is the **GNUVERSE Asset Preservation Policy (GAPP)**, proposed as
> **Contract 46** in `rmg-piaar-system` ([PR #105](https://github.com/RMoor-Industries-Ltd-Co/rmg-piaar-system/pull/105),
> `contracts/46-gnuverse-asset-preservation-policy.md`, status *Proposed — pending Founder ratification*). Where this
> file and Contract 46 differ, **Contract 46 governs**. This file only records how RMG Creator OS (issue #91, PR #92)
> implements it, so the policy has exactly one source of authority.

## Conformance map

| GAPP requirement | Where it is implemented / proven |
|---|---|
| Invariant 1 — no destructive operation expressible | `packages/integrations/src/drive.ts` has no delete; `RemovalDrive` is a `Pick` of read/move/list/update; `apps/gateway/test/removal/noDestructive.test.ts` |
| Invariants 2–3 — originals never moved; positive proof of ownership | `apps/gateway/src/removal/classify.ts`; `test/removal/classify.test.ts`, `service.test.ts` |
| Invariants 4–7 — write-ahead, one active removal, CAS + event in one tx, verified before success | `packages/db/src/removal.ts`, migration `0025_recoverable_removal.sql`; `packages/db/test/removal*.integration.test.ts` (real PostgreSQL) |
| Invariant 8 — tombstones, never deletions | DB triggers on `removal_ledger`, `removal_events`, `removal_purge_acks` (UPDATE/DELETE/TRUNCATE) |
| Invariant 9 — no automatic expiry/purge | no timer/TTL anywhere in the removal modules (asserted) |
| Invariants 10–11 — manual purge; no agent route | `routes.ts` has no purge/delete route (404s asserted); human session only |
| Manual purge acknowledgement | `RemovalService.acknowledgePurge`, `POST /admin/trash/:id/acknowledge-purge`, `GET /admin/trash/reclaimed`; `test/removal/purge.test.ts`, route/authz tests, PostgreSQL tests |
| Authorization (Founder + step-up) | `apps/gateway/src/removal/authz.ts` (`approve_purge`, `revoke_purge`, `acknowledge_purge`) |
| Legacy assets: detach-only, no bulk backfill | `assets.origin IS NULL` ⇒ `ownership_unverified`; runbook §7 |
| Managed-trash layout | configuration only (`GDRIVE_TRASH_*` env names); runbook §3 |

## Implementation-specific details (not policy)

* Ledger tables: `removal_ledger`, `removal_events`, `removal_purge_acks`; tombstone pointers `assets.removal_id`, `videos.removal_id`;
  `assets.origin` ∈ `uploaded | generated | attached | NULL (legacy)`.
* States: `requested, moving, pending_review, approved_for_purge, recovery_hold, restoring, restored, detached, blocked, failed,
  purge_acknowledged`. There is no `purged` / `deleted` / `expired` state; the database CHECK rejects one.
* Operator procedures: [`recoverable-removal-runbook.md`](recoverable-removal-runbook.md). API and proposed dashboard:
  [`recoverable-removal-admin-interface.md`](recoverable-removal-admin-interface.md). Release plan:
  [`recoverable-removal-release-plan.md`](recoverable-removal-release-plan.md).

## Open governance items (owned elsewhere)

1. Founder ratification of GAPP (Contract 46) — RPS PR #105.
2. Provisioning of `13_MANAGED_TRASH` — a Founder-authorized manual step (runbook §3); nothing is created.
3. Legacy-asset provenance reconciliation — GNUVERSE Control, under a separately governed initiative.
