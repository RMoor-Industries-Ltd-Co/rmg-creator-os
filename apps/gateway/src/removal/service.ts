import { randomUUID } from 'node:crypto';
import type {
  Dependent,
  LedgerRecord,
  ListFilter,
  PurgeAckRecord,
  RemovalState,
  RemovalStore,
  RemovalSubjectType,
  TransitionPatch,
  UsageRow
} from '@rmg-creator-os/db';
import type { DriveClient, DriveFileMeta, DrivePermission } from '@rmg-creator-os/integrations';
import type { RemovalConfig, TrashFolders } from './config.js';
import { planRemoval } from './classify.js';

/** The ONLY Drive capabilities removal may use. No upload, no download, and — by construction — no delete. */
export type RemovalDrive = Pick<DriveClient, 'getFileMetadata' | 'listPermissions' | 'moveFile' | 'listFolder' | 'updateFile'>;

export class RemovalError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'RemovalError';
  }
}

export interface RemovalResult {
  removal: LedgerRecord;
  outcome: 'trash' | 'detach';
  /** True while the removal can still be undone. False once a human-performed purge has been acknowledged. */
  recoverable: boolean;
  /** True when this call found the work already done / in flight instead of doing it. */
  idempotent: boolean;
}

export type TrashLabel = 'pending_review' | 'approved_for_purge' | 'recovery_hold';
const TRASH_LABELS: readonly TrashLabel[] = ['pending_review', 'approved_for_purge', 'recovery_hold'];

/** Allowed label moves inside managed trash. `founder` edges need Founder + step-up (enforced by the caller). */
export const REVIEW_EDGES: ReadonlyArray<{ from: TrashLabel; to: TrashLabel; founder: boolean }> = [
  { from: 'pending_review', to: 'approved_for_purge', founder: true },
  { from: 'approved_for_purge', to: 'pending_review', founder: true },
  { from: 'pending_review', to: 'recovery_hold', founder: false },
  { from: 'approved_for_purge', to: 'recovery_hold', founder: false },
  { from: 'recovery_hold', to: 'pending_review', founder: false }
];

export interface ServiceDeps {
  store: RemovalStore;
  drive: RemovalDrive;
  config: RemovalConfig;
  newId?: () => string;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

export interface ReconcileReport {
  examined: number;
  repaired: Array<{ removalId: string; from: RemovalState; to: RemovalState; why: string }>;
  /** `awaiting_purge_acknowledgement`: an APPROVED-for-purge file is gone — probably the Founder's manual purge; acknowledge it
   *  (or investigate). `unexpected_missing`: anything else that vanished — never assume it was intentional. */
  unresolved: Array<{ removalId: string; state: RemovalState; kind: 'awaiting_purge_acknowledgement' | 'unexpected_missing' | 'inconsistent'; why: string }>;
}

const folderOf = (t: TrashFolders, s: TrashLabel) => (s === 'pending_review' ? t.pendingId : s === 'approved_for_purge' ? t.approvedId : t.holdId);
const labelOfFolder = (t: TrashFolders, parents: string[]): TrashLabel | null => {
  if (parents.length !== 1) return null;
  const p = parents[0]!;
  return p === t.pendingId ? 'pending_review' : p === t.approvedId ? 'approved_for_purge' : p === t.holdId ? 'recovery_hold' : null;
};
const isLabel = (s: string): s is TrashLabel => (TRASH_LABELS as readonly string[]).includes(s);
const asPerms = (p: DrivePermission[]): Record<string, unknown>[] => p.map((x) => ({ ...x }));
const permKey = (p: Record<string, unknown>) => `${p.type}|${p.role}|${p.emailAddress ?? p.domain ?? p.id}`;

export class RemovalService {
  private readonly store: RemovalStore;
  private readonly drive: RemovalDrive;
  private readonly cfg: RemovalConfig;
  private readonly newId: () => string;
  private readonly log: (msg: string, extra?: Record<string, unknown>) => void;

  constructor(deps: ServiceDeps) {
    this.store = deps.store;
    this.drive = deps.drive;
    this.cfg = deps.config;
    this.newId = deps.newId ?? randomUUID;
    this.log = deps.log ?? (() => undefined);
  }

  // ── remove ────────────────────────────────────────────────────────────────────────────────────────────────────
  async remove(type: RemovalSubjectType, id: string, actor: { email: string; principal?: string | null }, reason?: string): Promise<RemovalResult> {
    const why = reason?.trim() || 'removed from production by operator';
    const subject = await this.store.loadSubject(type, id);
    if (!subject) throw new RemovalError(404, 'not_found', `${type} not found`);

    // Already removed (tombstoned) -> idempotent: return the existing record, touch nothing.
    if (subject.removalId) {
      const existing = await this.store.get(subject.removalId);
      if (existing) return this.asResult(existing, true);
    }

    const deps = await this.store.findDependents(subject);
    const plan = await planRemoval(subject, deps, this.cfg, (fid) => this.drive.getFileMetadata(fid));

    if (plan.kind === 'blocked') {
      const rec = await this.store.recordBlocked({ id: this.newId(), subject, reason: why, reasonCode: plan.reasonCode, code: plan.reasonCode, actor: actor.email, actorPrincipal: actor.principal, dependents: plan.dependents });
      throw new RemovalError(409, plan.reasonCode, blockedMessage(plan.reasonCode), { removalId: rec.id, dependents: plan.dependents });
    }

    if (plan.kind === 'detach') {
      const claim = await this.store.claim({ id: this.newId(), subject, outcome: 'detach', state: 'detached', reason: why, reasonCode: plan.reasonCode, actor: actor.email, actorPrincipal: actor.principal, dependents: plan.dependents });
      if (!claim.created) {
        // A retry that finds an unfinished detach (crash between the ledger write and the tombstone) completes it now.
        if (claim.record.state === 'detached' && subject.removalId !== claim.record.id) {
          const fin = await this.commit(() => this.store.commitRemoved(claim.record.id, ['detached'], { to: 'detached' }, { actor: actor.email, detail: { tombstoneCompleted: true } }), claim.record.id);
          return this.asResult(fin ?? claim.record, !fin);
        }
        return this.asResult(claim.record, true);
      }
      const done = await this.commit(() => this.store.commitRemoved(claim.record.id, ['detached'], { to: 'detached' }, { actor: actor.email, detail: { reasonCode: plan.reasonCode, bytesTouched: false } }), claim.record.id);
      return this.asResult(done ?? claim.record, !done);
    }

    // ── trash: the layout must be verified BEFORE anything is recorded or moved ──
    const problems = await this.trashProblems();
    if (problems.length) throw new RemovalError(409, 'trash_unavailable', 'managed trash is not ready; nothing was moved. ' + problems.join('; '), { problems });
    // ── write-ahead claim FIRST, then provider, then commit ──
    const trash = this.cfg.trash!;
    const claim = await this.store.claim({ id: this.newId(), subject, outcome: 'trash', state: 'requested', reason: why, reasonCode: plan.reasonCode, actor: actor.email, actorPrincipal: actor.principal, dependents: plan.dependents });
    if (!claim.created) return this.asResult(claim.record, true); // concurrent/retried removal: same record, no second move
    const rid = claim.record.id;
    const meta = plan.meta;

    // Preflight. A failure here changes nothing at the provider; the subject keeps its reference.
    try {
      if (!meta.capabilities.canMoveItemWithinDrive) throw new RemovalError(409, 'move_not_permitted', 'the file cannot be moved with the current credentials');
      const dest = await this.drive.getFileMetadata(trash.pendingId);
      if (!dest || dest.providerTrashed || !dest.capabilities.canAddChildren) throw new RemovalError(409, 'trash_unavailable', 'managed trash folder is missing or not writable');
    } catch (err) {
      await this.fail(rid, actor.email, err);
      throw err instanceof RemovalError ? withId(err, rid) : new RemovalError(502, 'move_preflight_failed', 'could not verify the file before removal', { removalId: rid });
    }

    let perms: Record<string, unknown>[] | null = null;
    try {
      perms = asPerms(await this.drive.listPermissions(meta.id));
    } catch {
      perms = null; // a missing snapshot is recorded as null; restore will report it rather than guess
    }

    const moving = await this.store.transition(
      rid,
      ['requested'],
      { to: 'moving', fileName: meta.name, mimeType: meta.mimeType, sizeBytes: meta.sizeBytes, contentMd5: meta.md5Checksum, driveOwner: meta.ownerEmail, originalParentIds: meta.parents, trashFolderId: trash.pendingId, permissionsSnapshot: perms },
      { actor: actor.email, detail: { from: meta.parents, to: trash.pendingId } }
    );
    if (!moving) return this.asResult((await this.store.get(rid))!, true);

    // The outcome is ALWAYS re-read: a move call that throws may still have moved the file (timeout, 5xx after the effect).
    const outcome = await this.moveAndVerify(meta.id, trash.pendingId, meta.parents);
    if (outcome === 'not_moved') {
      await this.store.transition(rid, ['moving'], { to: 'failed', lastError: 'provider move failed; file verified unchanged' }, { actor: actor.email, detail: { step: 'provider_move' } });
      throw new RemovalError(502, 'move_failed', 'the file could not be moved; nothing was removed', { removalId: rid });
    }
    if (outcome === 'unknown') {
      // Ambiguous: leave the record in 'moving' so reconciliation resolves it from the provider's truth. Never report success.
      throw new RemovalError(502, 'move_unverified', 'the move could not be verified; it will be reconciled', { removalId: rid, recoverable: true });
    }

    const committed = await this.commit(() => this.store.commitRemoved(rid, ['moving'], { to: 'pending_review' }, { actor: actor.email, detail: { verified: true } }), rid);
    return this.asResult(committed ?? (await this.store.get(rid))!, !committed);
  }

  // ── restore ───────────────────────────────────────────────────────────────────────────────────────────────────
  async restore(removalId: string, actor: { email: string }, opts: { onCollision?: 'refuse' | 'rename' } = {}): Promise<LedgerRecord> {
    const rec = await this.store.get(removalId);
    if (!rec) throw new RemovalError(404, 'not_found', 'removal record not found');
    if (rec.state === 'restored') return rec; // idempotent

    if (rec.state === 'detached') {
      const r = await this.commit(() => this.store.commitRestored(rec.id, ['detached'], { to: 'restored', restoredAt: new Date(), restoredBy: actor.email }, { actor: actor.email, detail: { reattached: true, bytesTouched: false } }), rec.id);
      return r ?? (await this.store.get(rec.id))!;
    }

    if (!isLabel(rec.state)) throw new RemovalError(409, 'not_restorable', `a removal in state "${rec.state}" cannot be restored`);
    const prev = rec.state;
    const claimed = await this.store.transition(rec.id, [prev], { to: 'restoring' }, { actor: actor.email, detail: { from: prev } });
    if (!claimed) throw new RemovalError(409, 'restore_in_progress', 'this item changed state concurrently; reload and retry', { removalId: rec.id });

    const revert = async (err: RemovalError) => {
      await this.store.transition(rec.id, ['restoring'], { to: prev, lastError: err.message }, { actor: actor.email, detail: { reverted: true, code: err.code } });
      return withId(err, rec.id);
    };

    const fileId = rec.driveFileId;
    const originals = rec.originalParentIds ?? [];
    if (!fileId || originals.length === 0) throw await revert(new RemovalError(409, 'restore_metadata_missing', 'no original location was recorded for this item'));

    const fp = await this.probe(fileId);
    if (fp.kind === 'unknown') throw await revert(new RemovalError(502, 'provider_unavailable', 'the storage provider could not be read; nothing was changed — retry'));
    if (fp.kind === 'absent') throw await revert(new RemovalError(409, 'file_missing', 'the file is no longer present in managed trash'));
    const meta = fp.meta;
    // In the provider's OWN trash the file auto-expires; a re-parent would not rescue it and "restored" would hide the risk.
    if (meta.providerTrashed) throw await revert(new RemovalError(409, 'file_in_provider_trash', 'the file is in the storage provider\'s own (auto-expiring) trash; restore it from there first, then retry', { removalId: rec.id }));
    const origin = originals[0]!;
    const alreadyBack = meta.parents.includes(origin) && meta.parents.length === 1;
    // Only a file that is still in managed trash is restored by moving; anything else is not where the ledger says.
    // Without trash configuration that cannot be verified, so a move is refused (reattaching an already-returned file needs none).
    if (!alreadyBack && !this.cfg.trash) {
      throw await revert(new RemovalError(503, 'trash_not_configured', 'managed trash is not configured, so the file\'s current location cannot be verified; nothing was moved'));
    }
    if (!alreadyBack && this.cfg.trash && !labelOfFolder(this.cfg.trash, meta.parents)) {
      throw await revert(new RemovalError(409, 'not_in_trash', 'the file is no longer in managed trash (it was moved by hand); reconcile and investigate before restoring', { parents: meta.parents }));
    }

    if (!alreadyBack) {
      const pp = await this.probe(origin);
      if (pp.kind === 'unknown') throw await revert(new RemovalError(502, 'provider_unavailable', 'the storage provider could not be read; nothing was changed — retry'));
      if (pp.kind === 'absent' || pp.meta.providerTrashed) throw await revert(new RemovalError(409, 'original_location_missing', 'the original folder no longer exists; restore it (or choose a new location) first'));
      let siblings: Awaited<ReturnType<RemovalDrive['listFolder']>>;
      try {
        siblings = await this.drive.listFolder(origin);
      } catch {
        throw await revert(new RemovalError(502, 'provider_unavailable', 'the original folder could not be listed; nothing was changed — retry'));
      }
      const clash = siblings.filter((s) => s.name === meta.name && s.id !== fileId);
      if (clash.length > 0) {
        if (opts.onCollision !== 'rename') throw await revert(new RemovalError(409, 'restore_collision', 'a different file with the same name already exists at the original location', { collidingIds: clash.map((c) => c.id) }));
        await this.drive.updateFile(fileId, { name: renamed(meta.name, rec.id) });
      }
      const moved = await this.moveAndVerify(fileId, origin, meta.parents);
      if (moved === 'not_moved') throw await revert(new RemovalError(502, 'restore_move_failed', 'the file could not be moved back; it is still in managed trash'));
      if (moved === 'unknown') throw new RemovalError(502, 'restore_unverified', 'the restore could not be verified; it will be reconciled', { removalId: rec.id, recoverable: true });
    }

    // Permissions: re-parenting never rewrites a file's own permissions, but inherited ones follow the parent. Compare, report, never change.
    let drift: { added: string[]; removed: string[] } | null = null;
    try {
      const now = asPerms(await this.drive.listPermissions(fileId));
      if (rec.permissionsSnapshot) {
        const a = new Set(rec.permissionsSnapshot.map(permKey));
        const b = new Set(now.map(permKey));
        const added = [...b].filter((k) => !a.has(k));
        const removed = [...a].filter((k) => !b.has(k));
        drift = added.length || removed.length ? { added, removed } : null;
      }
    } catch {
      drift = null;
    }
    const done = await this.commit(() => this.store.commitRestored(rec.id, ['restoring'], { to: 'restored', restoredAt: new Date(), restoredBy: actor.email }, { actor: actor.email, detail: { restoredTo: origin, permissionDrift: drift, renamed: false } }), rec.id);
    return done ?? (await this.store.get(rec.id))!;
  }

  // ── review: move between Pending Review / Approved for Purge / Recovery Hold (labels only — nothing is purged) ──
  async review(removalId: string, to: TrashLabel, actor: { email: string }, opts: { founderAuthorized?: boolean } = {}): Promise<LedgerRecord> {
    const trash = this.cfg.trash;
    if (!trash) throw new RemovalError(503, 'trash_not_configured', 'managed trash is not configured');
    const rec = await this.store.get(removalId);
    if (!rec) throw new RemovalError(404, 'not_found', 'removal record not found');
    if (rec.state === to) return rec; // idempotent
    if (!isLabel(rec.state)) throw new RemovalError(409, 'not_in_trash', `an item in state "${rec.state}" is not in managed trash`);
    const edge = REVIEW_EDGES.find((e) => e.from === rec.state && e.to === to);
    if (!edge) throw new RemovalError(409, 'transition_not_allowed', `cannot move from ${rec.state} to ${to}`);
    // The Founder edges are enforced HERE, not only at the route: approving — or withdrawing an approval — is a Founder decision.
    if (edge.founder && !opts.founderAuthorized) throw new RemovalError(403, 'founder_required', 'this label change is a Founder decision');
    if (!rec.driveFileId) throw new RemovalError(409, 'restore_metadata_missing', 'no file recorded');

    const fp = await this.probe(rec.driveFileId);
    if (fp.kind === 'unknown') throw new RemovalError(502, 'provider_unavailable', 'the storage provider could not be read; nothing was changed — retry');
    if (fp.kind === 'absent') throw new RemovalError(409, 'file_missing', 'the file is no longer present');
    const meta = fp.meta;
    // A review only moves a file BETWEEN managed-trash folders. A file that has been put anywhere else (a library folder, a
    // production folder) is not ours to touch on a label change: refuse and leave it alone for a human.
    if (meta.providerTrashed) throw new RemovalError(409, 'file_in_provider_trash', 'the file is in the storage provider\'s own (auto-expiring) trash; restore it from there first', { removalId });
    const managed = new Set([trash.pendingId, trash.approvedId, trash.holdId]);
    if (to === 'approved_for_purge') {
      // Approving moves a file into the folder a human will later purge from: that folder must really be where it should be.
      const problems = await this.trashProblems();
      if (problems.length) throw new RemovalError(409, 'trash_unavailable', 'managed trash is not ready; nothing was moved. ' + problems.join('; '), { problems });
    }
    if (meta.parents.length === 0 || !meta.parents.every((x) => managed.has(x))) {
      throw new RemovalError(409, 'not_in_trash', 'the file is no longer in managed trash (it was moved by hand); nothing was changed — reconcile and investigate', { removalId, parents: meta.parents });
    }
    const dest = folderOf(trash, to);
    if (!(meta.parents.length === 1 && meta.parents[0] === dest)) {
      const moved = await this.moveAndVerify(rec.driveFileId, dest, meta.parents);
      if (moved === 'not_moved') throw new RemovalError(502, 'move_failed', 'the file could not be moved between trash folders');
      if (moved === 'unknown') {
        await this.realign(rec.id); // a racing reviewer may have left the file in two folders: put it where the ledger says
        throw new RemovalError(502, 'move_unverified', 'the move could not be verified; it will be reconciled', { removalId });
      }
    }
    const r = await this.commit(() => this.store.transition(rec.id, [rec.state as RemovalState], { to }, { actor: actor.email, detail: { label: to, founderDecision: edge.founder } }), rec.id);
    if (r) return r;
    // Lost the compare-and-set: someone else changed this item first. Never report a label change that did not happen,
    // and put the file back where the ledger (the winner) says it belongs.
    await this.realign(rec.id);
    const now = await this.store.get(rec.id);
    if (now && now.state === to) return now;
    throw new RemovalError(409, 'concurrent_change', `this item changed state concurrently (now "${now?.state ?? 'unknown'}"); reload and retry`, { removalId: rec.id });
  }

  // ── manual purge acknowledgement (Founder + step-up) ───────────────────────────────────────────────────────────────
  /**
   * RECORD that a human already purged an approved file. This method NEVER deletes anything and never asks the provider to:
   * it only reads. It refuses unless (1) the Founder had approved the item for purge, (2) the file's absence is positively
   * verified, and (3) the storage was reachable when it looked (so lost access cannot masquerade as absence).
   * Unexpected disappearances stay `unresolved`: there is no way to acknowledge an item that was not approved.
   */
  async acknowledgePurge(
    removalId: string,
    actor: { email: string; principal?: string | null },
    input: { reason?: string; reclaimedBytes?: number | null; reference?: string | null }
  ): Promise<{ record: LedgerRecord; acknowledgement: PurgeAckRecord; idempotent: boolean }> {
    const rec = await this.store.get(removalId);
    if (!rec) throw new RemovalError(404, 'not_found', 'removal record not found');

    // Idempotent: a repeat (retry, double-click, lost response) returns the original acknowledgement.
    if (rec.state === 'purge_acknowledged') {
      const ack = await this.store.getPurgeAck(removalId);
      if (ack) return { record: rec, acknowledgement: ack, idempotent: true };
    }
    if (rec.state !== 'approved_for_purge') {
      throw new RemovalError(409, 'purge_not_approved', `only an item the Founder approved for purge can be acknowledged (this one is "${rec.state}")`);
    }
    const reason = input.reason?.trim();
    if (!reason) throw new RemovalError(400, 'reason_required', 'a reason is required to acknowledge a purge');
    const reclaimed = input.reclaimedBytes ?? null;
    if (reclaimed !== null && (!Number.isSafeInteger(reclaimed) || reclaimed < 0)) throw new RemovalError(400, 'invalid_reclaimed_bytes', 'reclaimedBytes must be a non-negative integer');
    const trash = this.cfg.trash;
    if (!trash) throw new RemovalError(503, 'trash_not_configured', 'managed trash is not configured');
    if (!rec.driveFileId) throw new RemovalError(409, 'restore_metadata_missing', 'no file was recorded for this item');

    // Verify absence from the provider. A lookup that ERRORS proves nothing and must never count as absence.
    let file: DriveFileMeta | null;
    let folder: DriveFileMeta | null;
    let listing: Array<{ id: string }>;
    try {
      file = await this.drive.getFileMetadata(rec.driveFileId);
      folder = await this.drive.getFileMetadata(trash.approvedId);
      listing = await this.drive.listFolder(trash.approvedId);
    } catch {
      throw new RemovalError(502, 'absence_not_verified', 'could not verify the file is gone; nothing was recorded', { removalId });
    }
    if (file) {
      throw new RemovalError(409, file.providerTrashed ? 'file_in_provider_trash' : 'file_still_present', file.providerTrashed ? 'the file is in the provider\'s own trash, not purged' : 'the file still exists; it has not been purged', { removalId, parents: file.parents });
    }
    // Absence only counts if we can still see the storage (a lost credential also answers "not found").
    if (!folder || folder.providerTrashed) throw new RemovalError(503, 'storage_unavailable', 'the approved-for-purge folder is not reachable, so absence cannot be verified', { removalId });
    if (listing.some((e) => e.id === rec.driveFileId)) throw new RemovalError(409, 'file_still_present', 'the file is still listed in the approved-for-purge folder', { removalId });

    const evidence = { verifiedAt: new Date().toISOString(), fileLookup: 'not_found', meaning: 'not visible to the application credential (a human deleted it, or it is no longer visible to this credential — the Founder confirms the console deletion)', storageFolderReachable: true, folderId: trash.approvedId, listedInFolder: false };
    const done = await this.commit(
      () => this.store.acknowledgePurge(removalId, { actor: actor.email, actorPrincipal: actor.principal ?? null, reason, reclaimedBytesReported: reclaimed, reference: input.reference?.slice(0, 200) ?? null, absenceEvidence: evidence }),
      removalId
    );
    if (done) return { record: done.record, acknowledgement: done.ack, idempotent: false };

    // Lost the compare-and-set: someone else acknowledged first (concurrent request), or the state changed under us.
    const now = await this.store.get(removalId);
    const ack = now?.state === 'purge_acknowledged' ? await this.store.getPurgeAck(removalId) : null;
    if (now && ack) return { record: now, acknowledgement: ack, idempotent: true };
    throw new RemovalError(409, 'purge_not_approved', 'the item changed state while acknowledging; reload and retry', { removalId });
  }

  async reclaimedList(limit?: number) {
    return this.store.listPurgeAcks(limit);
  }

  // ── reports ───────────────────────────────────────────────────────────────────────────────────────────────────
  inventory(filter: ListFilter) {
    if (filter.cursor) {
      const [ts, id] = filter.cursor.split('|');
      if (!ts || !id || Number.isNaN(Date.parse(ts))) throw new RemovalError(400, 'invalid_cursor', 'the cursor is not valid; restart from the first page');
    }
    return this.store.list(filter);
  }

  async detail(removalId: string) {
    const record = await this.store.get(removalId);
    if (!record) throw new RemovalError(404, 'not_found', 'removal record not found');
    return { record, events: await this.store.events(removalId), purgeAcknowledgement: await this.store.getPurgeAck(removalId) };
  }

  /** Recoverable storage consumption. Sizes come from the ledger snapshot taken at removal time. */
  async usage() {
    const rows: UsageRow[] = await this.store.usage();
    const reclaimed = await this.store.reclaimed();
    const by = Object.fromEntries(rows.map((r) => [r.state, r]));
    const sum = (k: 'count' | 'totalBytes' | 'unknownSizeCount') => rows.reduce((n, r) => n + r[k], 0);
    return {
      byState: by,
      recoverable: { items: sum('count'), bytes: sum('totalBytes'), itemsWithUnknownSize: sum('unknownSizeCount') },
      // For the Founder's MANUAL storage-reclamation review. Nothing here is, or can be, purged by this system.
      approvedForPurge: { items: by.approved_for_purge?.count ?? 0, bytes: by.approved_for_purge?.totalBytes ?? 0 },
      /** Storage the Founder has reclaimed MANUALLY and acknowledged. The system reclaims nothing itself. */
      reclaimed,
      automaticExpiration: 'disabled' as const,
      permanentPurge: 'manual-founder-only' as const
    };
  }

  /** Read-only verification of the configured storage (the directive: verify before provisioning). Creates nothing. */
  async storageCheck() {
    const t = this.cfg.trash;
    const plan = ['13_MANAGED_TRASH (under RMG_CREATOR_OS; names are configuration — see the runbook)', '  01_PENDING_REVIEW', '  02_APPROVED_FOR_PURGE', '  03_RECOVERY_HOLD'];
    if (!t) return { configured: false as const, ok: false, checks: [] as Array<Record<string, unknown>>, wouldProvision: plan, note: 'No trash folders are configured: removal is DETACH-ONLY and nothing is moved.' };
    const checks: Array<Record<string, unknown>> = [];
    const probe = async (label: string, id: string) => {
      const pr = await this.probe(id);
      const m = pr.kind === 'found' ? pr.meta : null;
      checks.push({ label, id, exists: !!m, ...(pr.kind === 'unknown' ? { error: 'provider_unavailable' } : {}), providerTrashed: m?.providerTrashed ?? null, writable: m?.capabilities.canAddChildren ?? false, parents: m?.parents ?? [] });
      return m;
    };
    if (t.rootId) await probe('root', t.rootId);
    const p = await probe('pending_review', t.pendingId);
    const a = await probe('approved_for_purge', t.approvedId);
    const h = await probe('recovery_hold', t.holdId);
    const siblingsOk = t.rootId ? [p, a, h].every((m) => m?.parents.includes(t.rootId!)) : true;
    const ok = checks.every((c) => c.exists === true && c.providerTrashed === false && (c.label === 'root' || c.writable === true)) && siblingsOk;
    return { configured: true as const, ok, checks, siblingsUnderRoot: siblingsOk };
  }

  /** Self-check used to gate attaching authoritative originals to production workflows. */
  async protectionStatus(drive: unknown): Promise<{ verified: boolean; checks: Record<string, boolean> }> {
    const noDelete = typeof (drive as { deleteFile?: unknown } | null)?.deleteFile !== 'function';
    let ledger = false;
    try {
      await this.store.usage();
      ledger = true;
    } catch {
      ledger = false;
    }
    return { verified: noDelete && ledger, checks: { providerHasNoDelete: noDelete, ledgerReachable: ledger } };
  }

  // ── reconcile: converge the database to the provider's truth. Reads the provider; NEVER moves or deletes anything. ──
  async reconcile(): Promise<ReconcileReport> {
    const report: ReconcileReport = { examined: 0, repaired: [], unresolved: [] };
    const trash = this.cfg.trash;
    const stuck = await this.store.stuck(this.cfg.stuckAfterSeconds);
    for (const rec of stuck) {
      report.examined++;
      const state = rec.state as RemovalState;
      // `requested`: the write-ahead row exists but NO provider call has happened yet (the move comes after `moving`). A crash
      // here leaves the subject claimed forever unless we close it. Safe: nothing was touched.
      if (state === 'requested') {
        try {
          const r = await this.store.transition(rec.id, ['requested'], { to: 'failed', lastError: 'interrupted before any provider call' }, { actor: 'reconciler', detail: { reconciled: true } });
          if (r) report.repaired.push({ removalId: rec.id, from: state, to: 'failed', why: 'interrupted before the move began; nothing was touched, the subject can be removed again' });
        } catch (err) {
          report.unresolved.push({ removalId: rec.id, state, kind: 'inconsistent', why: errText(err) });
        }
        continue;
      }
      const fp = rec.driveFileId ? await this.probe(rec.driveFileId) : ({ kind: 'absent' } as const);
      if (fp.kind === 'unknown') {
        // A provider error is not evidence about the file. Touch nothing; report.
        report.unresolved.push({ removalId: rec.id, state, kind: 'inconsistent', why: 'the storage provider could not be read; left unchanged' });
        continue;
      }
      const meta = fp.kind === 'found' ? fp.meta : null;
      const label = trash && meta ? labelOfFolder(trash, meta.parents) : null;
      const origin = rec.originalParentIds?.[0];
      try {
        if (state === 'moving') {
          if (label === 'approved_for_purge') {
            // Reconciliation must never create an approval: only a Founder action does.
            report.unresolved.push({ removalId: rec.id, state, kind: 'inconsistent', why: 'file is in the approved-for-purge folder without a Founder approval; not relabelled' });
          } else if (label) {
            const r = await this.store.commitRemoved(rec.id, [state], { to: label }, { actor: 'reconciler', detail: { reconciled: true, from: state } });
            if (r) report.repaired.push({ removalId: rec.id, from: state, to: label, why: 'file found in managed trash; commit completed' });
          } else if (meta && origin && meta.parents.includes(origin) && meta.parents.length === 1) {
            const r = await this.store.transition(rec.id, [state], { to: 'failed', lastError: 'move was never performed (file still at original location)' }, { actor: 'reconciler', detail: { reconciled: true } });
            if (r) report.repaired.push({ removalId: rec.id, from: state, to: 'failed', why: 'file never left its original location' });
          } else if (!meta) {
            // The move may well have happened (the commit failed AFTER it) and the file has since vanished: an absent file does
            // NOT show the removal had no effect. Leave the record open and report the loss; a human investigates.
            report.unresolved.push({ removalId: rec.id, state, kind: 'unexpected_missing', why: 'file not found at the provider while its removal was unfinished; not closed — investigate (it may have been moved to trash and then lost)' });
          } else report.unresolved.push({ removalId: rec.id, state, kind: 'inconsistent', why: 'file is in an unexpected location' });
        } else if (state === 'restoring') {
          if (origin && meta?.parents.includes(origin)) {
            const r = await this.store.commitRestored(rec.id, ['restoring'], { to: 'restored', restoredAt: new Date(), restoredBy: 'reconciler' }, { actor: 'reconciler', detail: { reconciled: true } });
            if (r) report.repaired.push({ removalId: rec.id, from: state, to: 'restored', why: 'file found at its original location' });
          } else if (label) {
            // Revert ONLY to the state the item was in before the restore began (recorded on the `restoring` event) — never
            // to whatever label the file's folder suggests, which could otherwise forge an approval.
            const evs = await this.store.events(rec.id);
            const began = [...evs].reverse().find((e) => e.toState === 'restoring');
            const prior = (began?.detail as { from?: string } | undefined)?.from;
            if (prior && isLabel(prior)) {
              const r = await this.store.transition(rec.id, ['restoring'], { to: prior }, { actor: 'reconciler', detail: { reconciled: true } });
              if (r) report.repaired.push({ removalId: rec.id, from: state, to: prior, why: 'restore never moved the file; reverted to its pre-restore state' });
            } else report.unresolved.push({ removalId: rec.id, state, kind: 'inconsistent', why: 'restore interrupted and its prior state is unknown' });
          } else report.unresolved.push({ removalId: rec.id, state, kind: 'inconsistent', why: 'file is in an unexpected location' });
        }
      } catch (err) {
        report.unresolved.push({ removalId: rec.id, state, kind: 'inconsistent', why: errText(err) });
      }
    }

    // Trashed items whose label disagrees with the folder they are actually in: the folder is the truth.
    if (trash) {
      const all = await this.listAll({ states: [...TRASH_LABELS] });
      if (all.truncated) report.unresolved.push({ removalId: '*', state: 'pending_review', kind: 'inconsistent', why: 'more trashed records than one reconcile pass can examine; the oldest were not checked' });
      for (const rec of all.items) {
        if (!rec.driveFileId) continue;
        const fp = await this.probe(rec.driveFileId);
        if (fp.kind === 'unknown') {
          report.unresolved.push({ removalId: rec.id, state: rec.state as RemovalState, kind: 'inconsistent', why: 'the storage provider could not be read; left unchanged' });
          continue;
        }
        const meta = fp.kind === 'found' ? fp.meta : null;
        const actual = meta ? labelOfFolder(trash, meta.parents) : null;
        if (meta?.providerTrashed) {
          // Sitting in the provider's OWN trash would let the provider expire it automatically — the thing this policy forbids.
          report.unresolved.push({ removalId: rec.id, state: rec.state as RemovalState, kind: 'inconsistent', why: 'file is in the storage provider\'s own trash (auto-expires); restore it from there at once' });
        } else if (meta && !actual) {
          // Two parents, or a parent that is not a trash label: the file is not where the ledger says. Report; do not guess.
          report.unresolved.push({ removalId: rec.id, state: rec.state as RemovalState, kind: 'inconsistent', why: `file is not in exactly one managed-trash folder (parents: ${meta.parents.join(', ') || 'none'})` });
        } else if (meta && actual && actual !== rec.state) {
          if (actual === 'approved_for_purge') {
            // Never PROMOTE to approved_for_purge from a folder position: that would forge a Founder decision.
            report.unresolved.push({ removalId: rec.id, state: rec.state as RemovalState, kind: 'inconsistent', why: 'file is in the approved-for-purge folder but the item was not approved by the Founder; not relabelled — move it back' });
          } else {
            // Moving toward caution (e.g. approved -> pending/hold) follows the folder.
            const r = await this.store.transition(rec.id, [rec.state as RemovalState], { to: actual }, { actor: 'reconciler', detail: { reconciled: true, why: 'label followed the file' } });
            if (r) report.repaired.push({ removalId: rec.id, from: rec.state as RemovalState, to: actual, why: 'label followed the folder the file is in' });
          }
        } else if (!meta) {
          // A missing file is only EXPECTED when the Founder approved it for purge. Everything else is an unexplained loss.
          const approved = rec.state === 'approved_for_purge';
          report.unresolved.push({
            removalId: rec.id,
            state: rec.state as RemovalState,
            kind: approved ? 'awaiting_purge_acknowledgement' : 'unexpected_missing',
            why: approved ? 'file missing from managed trash; it was approved for purge, so acknowledge the manual purge if it was intentional' : 'file missing from managed trash and it was NOT approved for purge — investigate; do not assume it was intentional'
          });
        }
      }
    }

    // Detached records whose subject was never tombstoned (crash between the two writes): finish the tombstone.
    const detachedAll = await this.listAll({ states: ['detached'] });
    if (detachedAll.truncated) report.unresolved.push({ removalId: '*', state: 'detached', kind: 'inconsistent', why: 'more detached records than one reconcile pass can examine; the oldest were not checked' });
    const detached = detachedAll.items;
    for (const rec of detached) {
      const subj = await this.store.loadSubject(rec.subjectType as RemovalSubjectType, rec.subjectId);
      if (subj && subj.removalId !== rec.id) {
        const r = await this.store.commitRemoved(rec.id, ['detached'], { to: 'detached' }, { actor: 'reconciler', detail: { reconciled: true, why: 'tombstone completed' } });
        if (r) report.repaired.push({ removalId: rec.id, from: 'detached', to: 'detached', why: 'subject tombstone completed' });
      }
    }
    return report;
  }

  // ── internals ─────────────────────────────────────────────────────────────────────────────────────────────────
  private asResult(removal: LedgerRecord, idempotent: boolean): RemovalResult {
    return { removal, outcome: removal.outcome === 'trash' ? 'trash' : 'detach', recoverable: removal.state !== 'purge_acknowledged', idempotent };
  }

  /** A database failure AFTER the provider call is not a failed removal: the record stays recoverable. Never claim success. */
  private async commit<T>(fn: () => Promise<T>, removalId: string): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      this.log('removal commit failed; record left for reconciliation', { removalId, error: errText(err) });
      throw new RemovalError(500, 'commit_failed', 'the file was handled but the record could not be finalized; it will be reconciled', { removalId, recoverable: true });
    }
  }

  /** Every record matching the filter, page by page (reconciliation must never silently stop at the newest page). */
  private async listAll(filter: Omit<ListFilter, 'cursor' | 'limit'>): Promise<{ items: LedgerRecord[]; truncated: boolean }> {
    const items: LedgerRecord[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 200; page++) {
      const r = await this.store.list({ ...filter, limit: 100, cursor });
      items.push(...r.items);
      if (!r.nextCursor) return { items, truncated: false };
      cursor = r.nextCursor;
    }
    return { items, truncated: true }; // reported by the caller: never a silent stop
  }

  /**
   * Is the managed-trash layout actually usable? Same checks as the read-only storage check. A file is moved ONLY when this
   * passes: mis-provisioned folders (a label folder under the library, a missing Approved folder) must never receive files.
   */
  private async trashProblems(): Promise<string[]> {
    const t = this.cfg.trash;
    if (!t) return ['trash is not configured'];
    const problems: string[] = [];
    const labelFolders: Array<[string, string]> = [['pending_review', t.pendingId], ['approved_for_purge', t.approvedId], ['recovery_hold', t.holdId]];
    for (const [label, id] of labelFolders) {
      const p = await this.probe(id);
      if (p.kind === 'unknown') problems.push(`${label}: storage could not be read`);
      else if (p.kind === 'absent') problems.push(`${label}: folder does not exist`);
      else {
        if (p.meta.providerTrashed) problems.push(`${label}: folder is in the provider's trash`);
        if (!p.meta.capabilities.canAddChildren) problems.push(`${label}: folder is not writable`);
        if (t.rootId && !p.meta.parents.includes(t.rootId)) problems.push(`${label}: folder is not under the trash root`);
      }
    }
    if (t.rootId) {
      const r = await this.probe(t.rootId);
      if (r.kind !== 'found' || r.meta.providerTrashed) problems.push('root: trash root is missing, unreadable or in the provider\'s trash');
    }
    return problems;
  }

  private async fail(removalId: string, actor: string, err: unknown) {
    await this.store.transition(removalId, ['requested'], { to: 'failed', lastError: errText(err) }, { actor, detail: { step: 'preflight' } });
  }

  /** Post-move verification: a null here only ever makes us MORE cautious (the record is left for reconciliation). */
  private async safeMeta(id: string): Promise<DriveFileMeta | null> {
    try {
      return await this.drive.getFileMetadata(id);
    } catch {
      return null;
    }
  }

  /**
   * Best effort, label folders only: make the file's location agree with the ledger's CURRENT state. The ledger is the
   * authority (a Founder approval can only come from a Founder action), so this can move a file OUT of the approved folder
   * but never into it unless the record really is approved. Never throws.
   */
  private async realign(removalId: string): Promise<void> {
    try {
      const trash = this.cfg.trash;
      const rec = await this.store.get(removalId);
      if (!trash || !rec || !rec.driveFileId || !isLabel(rec.state)) return;
      // Never realign INTO the approved folder: a stale read of the ledger must not be able to place a file where a purge
      // could be carried out. Realigning may only move a file OUT of it, or between pending review and hold.
      if (rec.state === 'approved_for_purge') return;
      const want = folderOf(trash, rec.state);
      const p = await this.probe(rec.driveFileId);
      if (p.kind !== 'found' || p.meta.providerTrashed) return;
      const parents = p.meta.parents;
      if (parents.length === 1 && parents[0] === want) return;
      const managed = new Set([trash.pendingId, trash.approvedId, trash.holdId]);
      if (!parents.every((x) => managed.has(x))) return; // somewhere outside trash: not ours to move
      await this.moveAndVerify(rec.driveFileId, want, parents.filter((x) => x !== want));
    } catch {
      /* reconcile will report whatever is left */
    }
  }

  /**
   * Tri-state provider lookup. A lookup that ERRORS is `unknown` — it must never be read as "the file is gone".
   * Only a clean "not found" is `absent`.
   */
  private async probe(id: string): Promise<{ kind: 'found'; meta: DriveFileMeta } | { kind: 'absent' } | { kind: 'unknown' }> {
    try {
      const meta = await this.drive.getFileMetadata(id);
      return meta ? { kind: 'found', meta } : { kind: 'absent' };
    } catch {
      return { kind: 'unknown' };
    }
  }

  /**
   * Move a file and report what ACTUALLY happened, whatever the move call said. A provider can move the file and still
   * time out / 5xx, or answer OK and move nothing; so the outcome is always re-read.
   *   moved     — the file's parents are now exactly [dest]
   *   not_moved — the file is still where it was (nothing changed)
   *   unknown   — unreadable, or in some other arrangement: leave the record for reconciliation, never guess
   */
  private async moveAndVerify(fileId: string, dest: string, removeParents: string[]): Promise<'moved' | 'not_moved' | 'unknown'> {
    let threw = false;
    try {
      await this.drive.moveFile(fileId, { addParent: dest, removeParents });
    } catch {
      threw = true;
    }
    const p = await this.probe(fileId);
    if (p.kind !== 'found') return 'unknown';
    const parents = p.meta.parents;
    if (parents.length === 1 && parents[0] === dest) return 'moved';
    const unchanged = parents.length === removeParents.length && removeParents.every((x) => parents.includes(x));
    // A call that reported success but changed nothing is ambiguous (eventual consistency?): do not call it a failure.
    return threw && unchanged ? 'not_moved' : 'unknown';
  }
}

function withId(err: RemovalError, removalId: string): RemovalError {
  return new RemovalError(err.status, err.code, err.message, { ...err.extra, removalId });
}
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const blockedMessage = (c: string) => (c === 'approved_video' ? 'an approved render is an editorial deliverable; un-approve it first' : 'other records depend on this item; it was not removed');
function renamed(name: string, id: string): string {
  const dot = name.lastIndexOf('.');
  const tag = ` (restored ${id.slice(0, 8)})`;
  return dot > 0 ? name.slice(0, dot) + tag + name.slice(dot) : name + tag;
}

export type { Dependent };
