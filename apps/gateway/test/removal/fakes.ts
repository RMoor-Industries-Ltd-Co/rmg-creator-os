import type {
  ClaimInput, Dependent, DependentSet, LedgerRecord, ListFilter, PurgeAckInput, PurgeAckRecord, RemovalEventRecord, RemovalState, RemovalStore,
  RemovalSubject, RemovalSubjectType, TransitionPatch, EventInput, UsageRow
} from '@rmg-creator-os/db';
import type { DriveFileMeta, DrivePermission } from '@rmg-creator-os/integrations';
import type { RemovalDrive } from '../../src/removal/service.js';
import type { RemovalConfig } from '../../src/removal/config.js';

export const FOLDERS = { owned: 'fld-audio', ownedImg: 'fld-image', library: 'fld-library', root: 'fld-trash', pending: 'fld-pending', approved: 'fld-approved', hold: 'fld-hold' };

export function makeConfig(over: Partial<RemovalConfig> = {}): RemovalConfig {
  return {
    trash: { rootId: FOLDERS.root, pendingId: FOLDERS.pending, approvedId: FOLDERS.approved, holdId: FOLDERS.hold },
    ownedFolderIds: new Set([FOLDERS.owned, FOLDERS.ownedImg]),
    protectedFolderIds: new Set([FOLDERS.library]),
    stuckAfterSeconds: 0,
    ...over
  };
}

interface FakeFile {
  meta: DriveFileMeta;
  perms: DrivePermission[];
  bytes: string; // a stand-in for content: it must NEVER change
}

/** A Drive stand-in that records EVERY call. It has no delete method at all (that is the point). */
export class FakeDrive implements RemovalDrive {
  files = new Map<string, FakeFile>();
  calls: Array<{ op: string; args: unknown }> = [];
  failMove = false;
  noopNextMoves = 0; // the next N move calls answer OK but change nothing
  moveIsSilentNoop = false; // provider says OK but nothing moved (the ambiguous case)
  failMetadataFor = new Set<string>();
  failListFolder = false;
  throwAfterMove = false; // the provider MOVES the file, then answers with an error (timeout / 5xx after the effect)
  afterMove: (() => void) | null = null; // test hook: runs right after a real move (e.g. to make metadata unreadable or race a CAS)
  listOverride: Array<{ id: string; name: string; mimeType: string }> | null = null;

  constructor() {
    for (const [id, name] of Object.entries({ [FOLDERS.owned]: 'audio', [FOLDERS.ownedImg]: 'images', [FOLDERS.library]: 'library', [FOLDERS.root]: '99 — TRASH', [FOLDERS.pending]: '01 — Pending Review', [FOLDERS.approved]: '02 — Approved for Purge', [FOLDERS.hold]: '03 — Recovery Hold' })) {
      this.addFolder(id, name, id.startsWith('fld-p') || id === FOLDERS.approved || id === FOLDERS.hold ? [FOLDERS.root] : []);
    }
  }

  addFolder(id: string, name: string, parents: string[] = []) {
    this.files.set(id, { meta: { id, name, mimeType: 'application/vnd.google-apps.folder', sizeBytes: null, md5Checksum: null, parents, providerTrashed: false, ownerEmail: 'owner@x.test', capabilities: { canEdit: true, canAddChildren: true, canMoveItemWithinDrive: true } }, perms: [], bytes: '' });
  }

  addFile(id: string, name: string, parent: string, over: Partial<DriveFileMeta> = {}, perms: DrivePermission[] = [{ id: 'p1', type: 'user', role: 'owner', emailAddress: 'owner@x.test' }]) {
    this.files.set(id, { meta: { id, name, mimeType: 'audio/mpeg', sizeBytes: 4096, md5Checksum: `md5-${id}`, parents: [parent], providerTrashed: false, ownerEmail: 'owner@x.test', capabilities: { canEdit: true, canAddChildren: false, canMoveItemWithinDrive: true }, ...over }, perms, bytes: `bytes-of-${id}` });
  }

  /** The Founder deleting a file BY HAND in the storage console. Deliberately not a recorded provider call: the
   *  application never makes this call, and the tests assert exactly that. */
  purgeManually(id: string) { this.files.delete(id); }
  parentsOf(id: string) { return this.files.get(id)!.meta.parents; }
  bytesOf(id: string) { return this.files.get(id)!.bytes; }
  callsTo(op: string) { return this.calls.filter((c) => c.op === op); }

  async getFileMetadata(id: string) {
    this.calls.push({ op: 'getFileMetadata', args: id });
    if (this.failMetadataFor.has(id)) throw new Error('metadata unavailable');
    const f = this.files.get(id);
    return f ? { ...f.meta, parents: [...f.meta.parents] } : null;
  }
  async listPermissions(id: string) {
    this.calls.push({ op: 'listPermissions', args: id });
    return (this.files.get(id)?.perms ?? []).map((p) => ({ ...p }));
  }
  async moveFile(id: string, opts: { addParent: string; removeParents: string[] }) {
    this.calls.push({ op: 'moveFile', args: { id, ...opts } });
    if (this.failMove) throw new Error('Drive move failed (503)');
    if (this.noopNextMoves > 0) { this.noopNextMoves--; return; }
    if (this.moveIsSilentNoop) return;
    const f = this.files.get(id);
    if (!f) throw new Error('Drive move failed (404)');
    f.meta.parents = [...f.meta.parents.filter((p) => !opts.removeParents.includes(p)), opts.addParent];
    this.afterMove?.();
    if (this.throwAfterMove) throw new Error('Drive 503 after the move was applied');
  }
  async listFolder(folderId: string) {
    this.calls.push({ op: 'listFolder', args: folderId });
    if (this.failListFolder) throw new Error('list unavailable');
    if (this.listOverride) return this.listOverride;
    return [...this.files.values()].filter((f) => f.meta.parents.includes(folderId)).map((f) => ({ id: f.meta.id, name: f.meta.name, mimeType: f.meta.mimeType }));
  }
  async updateFile(id: string, opts: { name?: string }) {
    this.calls.push({ op: 'updateFile', args: { id, ...opts } });
    const f = this.files.get(id)!;
    if (opts.name) f.meta.name = opts.name;
    return { fileId: id };
  }
}

/** In-memory RemovalStore with the SAME semantics the PostgreSQL integration test proves for the real one. */
export class MemoryStore implements RemovalStore {
  subjects = new Map<string, RemovalSubject>();
  ledger = new Map<string, LedgerRecord>();
  eventLog: RemovalEventRecord[] = [];
  deps = new Map<string, DependentSet>();
  failNextCommit = false; // simulate the database failing AFTER the provider move
  failNextAck = false;
  acks = new Map<string, PurgeAckRecord>();
  failUsage = false;
  private seq = 0;
  private clock = Date.parse('2026-12-11T00:00:00Z');

  private now() { return new Date((this.clock += 1000)); }
  private key(t: RemovalSubjectType, id: string) { return `${t}:${id}`; }
  addSubject(s: Partial<RemovalSubject> & { id: string; type: RemovalSubjectType }, d: Partial<DependentSet> = {}) {
    const full: RemovalSubject = { productionId: 'prod-1', driveFileId: null, fileName: 'f', mimeType: 'audio/mpeg', origin: 'generated', approved: false, removalId: null, snapshot: { id: s.id }, ...s };
    this.subjects.set(this.key(full.type, full.id), full);
    this.deps.set(this.key(full.type, full.id), { blocking: [], sharing: [], ...d });
    return full;
  }
  subject(t: RemovalSubjectType, id: string) { return this.subjects.get(this.key(t, id))!; }

  async loadSubject(t: RemovalSubjectType, id: string) { const s = this.subjects.get(this.key(t, id)); return s ? { ...s } : null; }
  async findDependents(s: RemovalSubject) { return this.deps.get(this.key(s.type, s.id)) ?? { blocking: [], sharing: [] }; }

  private active(t: string, id: string) { return [...this.ledger.values()].find((r) => r.subjectType === t && r.subjectId === id && ['requested', 'moving', 'pending_review', 'approved_for_purge', 'recovery_hold', 'restoring', 'detached', 'purge_acknowledged'].includes(r.state)); }
  private event(removalId: string, actor: string, from: string | null, to: string, detail: Record<string, unknown>) {
    this.eventLog.push({ id: `ev-${++this.seq}`, removalId, at: this.now(), actor, fromState: from, toState: to, detail });
  }

  async claim(i: ClaimInput) {
    const existing = this.active(i.subject.type, i.subject.id);
    if (existing) return { record: existing, created: false };
    const r = this.base(i.id, i.subject, i.outcome, i.state, i.reason, i.reasonCode, i.actor, i.actorPrincipal ?? null, i.dependents);
    this.event(r.id, i.actor, null, i.state, { reasonCode: i.reasonCode });
    return { record: r, created: true };
  }
  private base(id: string, s: RemovalSubject, outcome: string, state: string, reason: string, reasonCode: string, actor: string, principal: string | null, dependents: Dependent[]): LedgerRecord {
    const r = { id, subjectType: s.type, subjectId: s.id, productionId: s.productionId, outcome, state, reason, reasonCode, actor, actorPrincipal: principal, driveFileId: s.driveFileId, fileName: s.fileName, mimeType: s.mimeType, sizeBytes: null, contentMd5: null, driveOwner: null, originalParentIds: [], trashFolderId: null, permissionsSnapshot: null, dependents: dependents as never, subjectSnapshot: s.snapshot, lastError: null, requestedAt: this.now(), stateChangedAt: this.now(), restoredAt: null, restoredBy: null } as LedgerRecord;
    this.ledger.set(id, r);
    return r;
  }
  async recordBlocked(i: Omit<ClaimInput, 'outcome' | 'state'> & { code: string }) {
    const r = this.base(i.id, i.subject, 'blocked', 'blocked', i.reason, i.reasonCode, i.actor, i.actorPrincipal ?? null, i.dependents);
    this.event(r.id, i.actor, null, 'blocked', { code: i.code });
    return r;
  }
  async get(id: string) { const r = this.ledger.get(id); return r ? { ...r } : null; }
  async activeForSubject(t: RemovalSubjectType, id: string) { return this.active(t, id) ?? null; }

  private cas(id: string, expected: readonly RemovalState[], p: TransitionPatch, e: EventInput) {
    const r = this.ledger.get(id);
    if (!r || !expected.includes(r.state as RemovalState)) return null;
    const next = { ...r, state: p.to, stateChangedAt: this.now() } as LedgerRecord;
    for (const k of ['lastError', 'fileName', 'mimeType', 'sizeBytes', 'contentMd5', 'driveOwner', 'originalParentIds', 'trashFolderId', 'permissionsSnapshot', 'restoredAt', 'restoredBy'] as const) {
      if (p[k] !== undefined) (next as Record<string, unknown>)[k] = p[k];
    }
    this.ledger.set(id, next);
    this.event(id, e.actor, expected.length === 1 ? expected[0]! : null, p.to, e.detail ?? {});
    return { ...next };
  }
  async transition(id: string, expected: readonly RemovalState[], p: TransitionPatch, e: EventInput) { return this.cas(id, expected, p, e); }
  async commitRemoved(id: string, expected: readonly RemovalState[], p: TransitionPatch, e: EventInput) {
    if (this.failNextCommit) { this.failNextCommit = false; throw new Error('connection terminated'); }
    const row = this.cas(id, expected, p, e);
    if (row) this.subject(row.subjectType as RemovalSubjectType, row.subjectId).removalId = id;
    return row;
  }
  async commitRestored(id: string, expected: readonly RemovalState[], p: TransitionPatch, e: EventInput) {
    if (this.failNextCommit) { this.failNextCommit = false; throw new Error('connection terminated'); }
    const row = this.cas(id, expected, p, e);
    if (row) { const s = this.subject(row.subjectType as RemovalSubjectType, row.subjectId); if (s.removalId === id) s.removalId = null; }
    return row;
  }
  async list(f: ListFilter) {
    let rows = [...this.ledger.values()].filter((r) => (!f.states || f.states.includes(r.state as RemovalState)) && (!f.subjectType || r.subjectType === f.subjectType));
    rows = rows.sort((a, b) => +b.stateChangedAt - +a.stateChangedAt || (a.id < b.id ? 1 : -1));
    const limit = f.limit ?? 50;
    const offset = f.cursor ? Number(f.cursor) : 0;
    const next = offset + limit < rows.length ? String(offset + limit) : null;
    return { items: rows.slice(offset, offset + limit).map((r) => ({ ...r })), nextCursor: next };
  }
  async events(id: string) { return this.eventLog.filter((e) => e.removalId === id); }
  async usage(): Promise<UsageRow[]> {
    if (this.failUsage) throw new Error('db down');
    const by = new Map<string, UsageRow>();
    for (const r of this.ledger.values()) {
      if (!['pending_review', 'approved_for_purge', 'recovery_hold'].includes(r.state)) continue;
      const u = by.get(r.state) ?? { state: r.state as RemovalState, count: 0, totalBytes: 0, unknownSizeCount: 0 };
      u.count++; u.totalBytes += r.sizeBytes ?? 0; if (r.sizeBytes == null) u.unknownSizeCount++;
      by.set(r.state, u);
    }
    return [...by.values()];
  }
  async acknowledgePurge(id: string, input: PurgeAckInput) {
    if (this.failNextAck) { this.failNextAck = false; throw new Error('connection terminated'); }
    const row = this.cas(id, ['approved_for_purge'], { to: 'purge_acknowledged' }, { actor: input.actor, detail: { acknowledgedPurge: true, performedBy: 'human', systemDeleted: false } });
    if (!row) return null;
    const ack = { id: `ack-${++this.seq}`, removalId: id, acknowledgedAt: this.now(), actor: input.actor, actorPrincipal: input.actorPrincipal ?? null, reason: input.reason, driveFileId: row.driveFileId, fileName: row.fileName, sizeBytesSnapshot: row.sizeBytes, reclaimedBytesReported: input.reclaimedBytesReported ?? null, reference: input.reference ?? null, absenceEvidence: input.absenceEvidence } as PurgeAckRecord;
    if (this.acks.has(id)) throw new Error('unique violation: one acknowledgement per removal');
    this.acks.set(id, ack);
    return { record: row, ack };
  }
  async getPurgeAck(id: string) { return this.acks.get(id) ?? null; }
  async listPurgeAcks(limit = 50) { return [...this.acks.values()].sort((a, b) => +b.acknowledgedAt - +a.acknowledgedAt).slice(0, limit); }
  async reclaimed() {
    const a = [...this.acks.values()];
    return { items: a.length, bytes: a.reduce((n, x) => n + (x.reclaimedBytesReported ?? x.sizeBytesSnapshot ?? 0), 0), itemsWithUnknownSize: a.filter((x) => x.reclaimedBytesReported == null && x.sizeBytesSnapshot == null).length };
  }
  async stuck(olderThanSeconds: number) {
    void olderThanSeconds;
    return [...this.ledger.values()].filter((r) => ['requested', 'moving', 'restoring'].includes(r.state)).map((r) => ({ ...r }));
  }
}

export const ACTOR = { email: 'editor@rmg.test', principal: null as string | null };
