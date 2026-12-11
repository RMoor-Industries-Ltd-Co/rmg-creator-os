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
  recoverable: true;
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
      if (!claim.created) return this.asResult(claim.record, true);
      const done = await this.commit(() => this.store.commitRemoved(claim.record.id, ['detached'], { to: 'detached' }, { actor: actor.email, detail: { reasonCode: plan.reasonCode, bytesTouched: false } }), claim.record.id);
      return this.asResult(done ?? claim.record, !done);
    }

    // ── trash: write-ahead claim FIRST, then provider, then commit ──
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

    try {
      await this.drive.moveFile(meta.id, { addParent: trash.pendingId, removeParents: meta.parents });
    } catch (err) {
      await this.store.transition(rid, ['moving'], { to: 'failed', lastError: errText(err) }, { actor: actor.email, detail: { step: 'provider_move' } });
      throw new RemovalError(502, 'move_failed', 'the file could not be moved; nothing was removed', { removalId: rid });
    }

    // Verify the move actually happened before claiming success.
    const after = await this.safeMeta(meta.id);
    if (!after || !after.parents.includes(trash.pendingId) || after.parents.some((p) => meta.parents.includes(p))) {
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

    const meta = await this.safeMeta(fileId);
    if (!meta) throw await revert(new RemovalError(409, 'file_missing', 'the file is no longer present in managed trash'));
    const origin = originals[0]!;
    const alreadyBack = meta.parents.includes(origin) && meta.parents.length === 1;

    if (!alreadyBack) {
      const parent = await this.safeMeta(origin);
      if (!parent || parent.providerTrashed) throw await revert(new RemovalError(409, 'original_location_missing', 'the original folder no longer exists; restore it (or choose a new location) first'));
      const siblings = await this.drive.listFolder(origin);
      const clash = siblings.filter((s) => s.name === meta.name && s.id !== fileId);
      if (clash.length > 0) {
        if (opts.onCollision !== 'rename') throw await revert(new RemovalError(409, 'restore_collision', 'a different file with the same name already exists at the original location', { collidingIds: clash.map((c) => c.id) }));
        await this.drive.updateFile(fileId, { name: renamed(meta.name, rec.id) });
      }
      try {
        await this.drive.moveFile(fileId, { addParent: origin, removeParents: meta.parents });
      } catch {
        throw await revert(new RemovalError(502, 'restore_move_failed', 'the file could not be moved back; it is still in managed trash'));
      }
      const back = await this.safeMeta(fileId);
      if (!back || !back.parents.includes(origin)) throw new RemovalError(502, 'restore_unverified', 'the restore could not be verified; it will be reconciled', { removalId: rec.id, recoverable: true });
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
  async review(removalId: string, to: TrashLabel, actor: { email: string }): Promise<LedgerRecord> {
    const trash = this.cfg.trash;
    if (!trash) throw new RemovalError(503, 'trash_not_configured', 'managed trash is not configured');
    const rec = await this.store.get(removalId);
    if (!rec) throw new RemovalError(404, 'not_found', 'removal record not found');
    if (rec.state === to) return rec; // idempotent
    if (!isLabel(rec.state)) throw new RemovalError(409, 'not_in_trash', `an item in state "${rec.state}" is not in managed trash`);
    const edge = REVIEW_EDGES.find((e) => e.from === rec.state && e.to === to);
    if (!edge) throw new RemovalError(409, 'transition_not_allowed', `cannot move from ${rec.state} to ${to}`);
    if (!rec.driveFileId) throw new RemovalError(409, 'restore_metadata_missing', 'no file recorded');

    const meta = await this.safeMeta(rec.driveFileId);
    if (!meta) throw new RemovalError(409, 'file_missing', 'the file is no longer present');
    const dest = folderOf(trash, to);
    if (!(meta.parents.length === 1 && meta.parents[0] === dest)) {
      try {
        await this.drive.moveFile(rec.driveFileId, { addParent: dest, removeParents: meta.parents });
      } catch {
        throw new RemovalError(502, 'move_failed', 'the file could not be moved between trash folders');
      }
      const after = await this.safeMeta(rec.driveFileId);
      if (!after || after.parents.length !== 1 || after.parents[0] !== dest) throw new RemovalError(502, 'move_unverified', 'the move could not be verified; it will be reconciled', { removalId });
    }
    const r = await this.commit(() => this.store.transition(rec.id, [rec.state as RemovalState], { to }, { actor: actor.email, detail: { label: to, founderDecision: edge.founder } }), rec.id);
    return r ?? (await this.store.get(rec.id))!;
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

    const evidence = { verifiedAt: new Date().toISOString(), fileLookup: 'not_found', storageFolderReachable: true, folderId: trash.approvedId, listedInFolder: false };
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
    const plan = ['99 — TRASH (name is configuration; see the contract for the naming-convention note)', '  01 — Pending Review', '  02 — Approved for Purge', '  03 — Recovery Hold'];
    if (!t) return { configured: false as const, ok: false, checks: [] as Array<Record<string, unknown>>, wouldProvision: plan, note: 'No trash folders are configured: removal is DETACH-ONLY and nothing is moved.' };
    const checks: Array<Record<string, unknown>> = [];
    const probe = async (label: string, id: string) => {
      const m = await this.safeMeta(id);
      checks.push({ label, id, exists: !!m, providerTrashed: m?.providerTrashed ?? null, writable: m?.capabilities.canAddChildren ?? false, parents: m?.parents ?? [] });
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
      const meta = rec.driveFileId ? await this.safeMeta(rec.driveFileId) : null;
      const label = trash && meta ? labelOfFolder(trash, meta.parents) : null;
      const origin = rec.originalParentIds?.[0];
      try {
        if (state === 'requested' || state === 'moving') {
          if (label) {
            const r = await this.store.commitRemoved(rec.id, [state], { to: label }, { actor: 'reconciler', detail: { reconciled: true, from: state } });
            if (r) report.repaired.push({ removalId: rec.id, from: state, to: label, why: 'file found in managed trash; commit completed' });
          } else if (meta && origin && meta.parents.includes(origin)) {
            const r = await this.store.transition(rec.id, [state], { to: 'failed', lastError: 'move was never performed (file still at original location)' }, { actor: 'reconciler', detail: { reconciled: true } });
            if (r) report.repaired.push({ removalId: rec.id, from: state, to: 'failed', why: 'file never left its original location' });
          } else if (!meta) {
            const r = await this.store.transition(rec.id, [state], { to: 'failed', lastError: 'file not found at the provider' }, { actor: 'reconciler', detail: { reconciled: true } });
            if (r) report.repaired.push({ removalId: rec.id, from: state, to: 'failed', why: 'file not found' });
          } else report.unresolved.push({ removalId: rec.id, state, kind: 'inconsistent', why: 'file is in an unexpected location' });
        } else if (state === 'restoring') {
          if (origin && meta?.parents.includes(origin)) {
            const r = await this.store.commitRestored(rec.id, ['restoring'], { to: 'restored', restoredAt: new Date(), restoredBy: 'reconciler' }, { actor: 'reconciler', detail: { reconciled: true } });
            if (r) report.repaired.push({ removalId: rec.id, from: state, to: 'restored', why: 'file found at its original location' });
          } else if (label) {
            const r = await this.store.transition(rec.id, ['restoring'], { to: label }, { actor: 'reconciler', detail: { reconciled: true } });
            if (r) report.repaired.push({ removalId: rec.id, from: state, to: label, why: 'restore never moved the file; reverted' });
          } else report.unresolved.push({ removalId: rec.id, state, kind: 'inconsistent', why: 'file is in an unexpected location' });
        }
      } catch (err) {
        report.unresolved.push({ removalId: rec.id, state, kind: 'inconsistent', why: errText(err) });
      }
    }

    // Trashed items whose label disagrees with the folder they are actually in: the folder is the truth.
    if (trash) {
      const { items } = await this.store.list({ states: [...TRASH_LABELS], limit: 200 });
      for (const rec of items) {
        if (!rec.driveFileId) continue;
        const meta = await this.safeMeta(rec.driveFileId);
        const actual = meta ? labelOfFolder(trash, meta.parents) : null;
        if (meta && actual && actual !== rec.state) {
          const r = await this.store.transition(rec.id, [rec.state as RemovalState], { to: actual }, { actor: 'reconciler', detail: { reconciled: true, why: 'label followed the file' } });
          if (r) report.repaired.push({ removalId: rec.id, from: rec.state as RemovalState, to: actual, why: 'label followed the folder the file is in' });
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
    const { items: detached } = await this.store.list({ states: ['detached'], limit: 200 });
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
    return { removal, outcome: removal.outcome === 'trash' ? 'trash' : 'detach', recoverable: true, idempotent };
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

  private async fail(removalId: string, actor: string, err: unknown) {
    await this.store.transition(removalId, ['requested'], { to: 'failed', lastError: errText(err) }, { actor, detail: { step: 'preflight' } });
  }

  private async safeMeta(id: string): Promise<DriveFileMeta | null> {
    try {
      return await this.drive.getFileMetadata(id);
    } catch {
      return null;
    }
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
