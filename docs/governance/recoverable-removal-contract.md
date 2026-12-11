# Recoverable Removal Contract — v1 (PROPOSED, reusable across GNUVERSE)

> **Status: proposed draft, written to be lifted into `rmg-piaar-system/contracts/` unchanged.** The RPS contract
> number is provisional (the next free number must be confirmed at merge). Reference implementation: RMG Creator OS
> (this repo, issue #91). Nothing here is ratified until Main Office approves it in RPS.

## 1. Policy (Founder operating policy)

Permanent file deletion is a deliberate storage-management decision reserved for authorized human review. No editorial
action, automated reconciliation, agent decision or programming error may result in irreversible destruction of an asset.

## 2. Vocabulary

| Term | Meaning |
|---|---|
| **subject** | The record a user asks to "remove" (an asset row, a render row, …). |
| **bytes** | The file behind a subject, held by a storage provider. |
| **production-owned** | The system itself created the bytes, in a folder it owns, for this subject. |
| **authoritative original / external reference** | Bytes the system did NOT create (a library master, an uploaded-elsewhere original). The subject is only a *pointer*. |
| **shared** | More than one live record, or a delivery, depends on the same bytes. |
| **managed trash** | An application-managed folder tree in ORDINARY storage. Not the provider's expiring trash. |
| **ledger** | The write-ahead record of every removal. **tombstone** = a removed subject keeps its row, marked with the removal id. |

## 3. Invariants (a conforming system MUST uphold all of these)

1. **No destructive operation is expressible.** The provider adapter used by removal has no delete, no permanent-delete,
   no empty-trash and no provider-native-trash operation. (Creator OS removed `deleteFile` from its client entirely.)
2. **Originals are never moved or deleted by removal.** Removing a reference detaches it; the bytes stay where they are.
3. **Bytes move only on positive proof of ownership**: system-created, in an owned folder, unshared, not depended on,
   not in a protected folder, and managed trash is configured. Every doubt resolves to *detach* or *block*, never *move*.
4. **Write-ahead.** The ledger row exists before any provider call.
5. **One active removal per subject**, enforced by the data store (not by application code alone), so concurrent requests
   and retries converge on a single record and a single move.
6. **Every state change is compare-and-set** and writes its audit event in the same transaction.
7. **Never report success unless the effect is verified.** A move is re-read from the provider before it is committed.
8. **Tombstones, not deletions.** Ledger rows, events and subject rows are never deleted; the store forbids it (triggers).
9. **No automatic expiry or purge.** No timer, TTL, retention rule or job may remove anything from managed trash.
10. **Permanent deletion is manual and outside the system**, authorized by the Founder (§11).

## 4. Outcomes

`trash` (bytes moved to managed trash) · `detach` (reference removed, bytes untouched) · `blocked` (refused, audited).

| Condition (first match wins) | Outcome | Code |
|---|---|---|
| approved / delivered editorial artifact | blocked | `approved_video` |
| another entity depends on the subject (e.g. a character portrait) | blocked | `active_dependency` |
| origin is *attached* (external reference) | detach | `external_reference` |
| origin unknown (legacy) | detach | `ownership_unverified` |
| no file | detach | `no_file` |
| bytes also referenced elsewhere | detach | `shared_file` |
| managed trash not configured | detach | `trash_not_configured` |
| file already gone | detach | `file_missing` |
| any parent outside the owned set / provider-trashed / no parent | detach | `ownership_unverified` |
| any parent in a protected folder | detach | `protected_location` |
| otherwise | **trash** | `production_owned` |

## 5. State machine

```
requested ─▶ moving ─▶ pending_review ◀─▶ recovery_hold
    │           │            │  ▲               ▲
    ▼           ▼            ▼  │               │
  failed      failed   approved_for_purge ──────┘   (label only — nothing is purged)
                             │
 any trashed state ─▶ restoring ─▶ restored            detached ─▶ restored (reattach)
 blocked (terminal, audit only)
```

There is **no** `purged`, `deleted` or `expired` state; the database constraint rejects one. `approved_for_purge` is a
*label and a folder* that tells the Founder what is queued for manual review; it performs no deletion.

Allowed label moves: `pending_review ⇄ approved_for_purge` (**Founder + step-up**), `pending_review ⇄ recovery_hold`,
`approved_for_purge → recovery_hold`. `recovery_hold → approved_for_purge` is not an edge: it must pass through review.

## 6. Ledger record (minimum fields)

stable id · subject type/id · production · outcome · state · **reason** (required, non-blank) · reason code ·
**actor** (+ mapped principal) · provider file id · name · mime · **size** · **provider content hash where available** ·
provider owner · **original parent folder(s)** · trash folder · **permissions snapshot** · dependents found ·
subject snapshot · last error · requested / state-changed / restored timestamps · restored-by. Plus an append-only event
trail (actor, from→to, detail) for every transition. Hash is evidence, never identity (GNUVERSE identity is SHA-256 over bytes).

## 7. Protocol and failure semantics

`claim (write-ahead) → preflight → snapshot → moving → provider move → VERIFY → commit (state + tombstone, one transaction)`

| Failure point | Ledger | Subject | Bytes | Recovery |
|---|---|---|---|---|
| preflight (cannot move / trash unwritable) | `failed` | untouched | untouched | fix cause, retry |
| provider move fails | `failed` | untouched | untouched | retry |
| move "succeeds" but cannot be verified | `moving` | untouched | unknown | **reconcile** reads the provider |
| **database fails after the move** | `moving` | untouched | **safe in trash** | **reconcile** completes the commit |
| crash before the provider call | `requested` | untouched | untouched | reconcile marks `failed` |
| crash between ledger and tombstone (detach) | `detached` | not tombstoned | untouched | reconcile finishes the tombstone |

The caller receives an error (never `ok`) in every row above except full success; the response carries the removal id.

## 8. Restore

Allowed from any trashed state and from `detached`. Preflights: the file is still in managed trash; the original folder
exists and is not in provider trash; **no different file with the same name is at the original location** (refuse; or, only
when the caller asks, restore under a distinct name — never overwrite); the move is verified. **Permissions** are
snapshotted at removal and compared at restore: re-parenting never rewrites a file's own permissions, drift is *reported*
in the audit event and **never changed** (changing sharing is a permission expansion). Restore is idempotent and CAS-guarded
(concurrent restores: one performs the move).

## 9. Provider adapter requirements

Allowed: read metadata (parents, size, hash, owner, capabilities), list permissions, list a folder, move (re-parent), and
rename (only for the collision option). Forbidden: delete, permanent delete, provider trash, empty trash, change sharing,
anything that expires. The preflight MUST check the move capability on the file and write capability on the destination.

## 10. Authorization

| Action | Who |
|---|---|
| remove, restore, hold, release, inventory, usage, reconcile, storage check | any authenticated, allow-listed **human** (all reversible) |
| mark / un-mark **approved for purge** | **Founder principal + fresh step-up** (contract 36 boundary) |
| purge | **nobody, through the system.** No agent, worker or service principal has any removal route. |

## 11. Reconciliation

Reads the provider and converges the database to what the provider shows (the **folder is the truth** for a trashed item's
label). It NEVER moves or deletes anything. Anything it cannot explain is reported as *unresolved*, not guessed.

## 12. Reporting

Inventory (filter by state/subject, keyset-paged, full event history per record). **Recoverable storage consumption**:
count and bytes per state, items with unknown size, the approved-for-purge subtotal (for the Founder's manual reclamation
review), and the constants `automaticExpiration: disabled`, `permanentPurge: manual-founder-only`.

## 13. Manual purge (out of band) — and an open proposal

Founder reviews `approved_for_purge`, deletes in the storage console **outside the system**, and keeps their own record.
Because the ledger then points at a vanished file, reconciliation will list it as *unresolved*. **Proposal (not built):**
a future Founder + step-up *acknowledgement* that records "bytes were manually purged on <date> by <principal>" as a
final state. It would record a fact; it would still never perform a deletion. **Decision needed.**

## 14. Adoption

| System | Status |
|---|---|
| **RMG Creator OS** | Reference implementation (issue #91). |
| **GNUVERSE Control** | Already deletion-free by contract (read-only providers, `deleteAllowed: false`). Its handoff `attach_hazard` note can be cleared once this ships *and is deployed*. |
| **Master Atelier** | Inherits via Creator OS; editorial approval (contract 36) is a *block* condition for removal. |
| **Future systems** | Implement §3 invariants; pass the conformance checklist below. |

**Conformance checklist** (each is a test in the reference implementation): originals detached not moved · shared file
preserved · production-owned moved · failed move → no success · DB failure after move → recoverable · retry idempotent ·
concurrent removal single move · restore collision refused · permissions never modified · no delete method in the adapter ·
no purge route / state / timer · ledger undeletable · authorization matrix · audit trail complete.

## 15. Decisions requested of Main Office

1. Confirm the managed-trash **folder names** (see the runbook: the proposed `99 — TRASH` collides with `99_SANDBOX_LAB` and breaks the `NN_UPPER_SNAKE` convention).
2. Decide the post-manual-purge acknowledgement (§13).
3. Approve provisioning of the three folders (nothing was created).
4. Confirm RPS contract number and adoption order.
