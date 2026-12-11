import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { Database } from './client.js';
import { assets, characters, removalEvents, removalLedger, removalPurgeAcks, videos, productions, adIndex, posts } from './schema.js';

/**
 * Persistence for recoverable removal (issue #91; docs/governance/recoverable-removal-contract.md).
 *
 * Design rules (each is covered by tests):
 *  - The ledger row is written BEFORE any provider call (write-ahead). A crash leaves a record that
 *    reconciliation can finish or roll back — never an untracked half-move.
 *  - Every state change is a compare-and-set: `UPDATE … WHERE id = ? AND state IN (expected)`. Two racing
 *    actors cannot both win, and a retry of a finished step is a harmless no-op.
 *  - The audit event is written in the SAME transaction as the state change.
 *  - Nothing here deletes a ledger row, an event, or a subject row (triggers in migration 0025 also forbid it).
 */

export type RemovalSubjectType = 'asset' | 'video';
export type RemovalOutcome = 'trash' | 'detach' | 'blocked';
export type RemovalState =
  | 'requested'
  | 'moving'
  | 'pending_review'
  | 'approved_for_purge'
  | 'recovery_hold'
  | 'restoring'
  | 'restored'
  | 'detached'
  | 'failed'
  | 'blocked'
  /** Terminal. A Founder RECORDED that a human already purged the file (absence verified). Never means the system deleted anything. */
  | 'purge_acknowledged';

/** States in which a subject already has an active removal (mirrors the partial unique index). */
export const ACTIVE_STATES: readonly RemovalState[] = [
  'requested',
  'moving',
  'pending_review',
  'approved_for_purge',
  'recovery_hold',
  'restoring',
  'detached',
  'purge_acknowledged' // the subject stays tombstoned forever: it can never be removed (or claimed) a second time
];
/** States in which the BYTES sit in managed trash (recoverable storage consumption). */
export const TRASHED_STATES: readonly RemovalState[] = ['pending_review', 'approved_for_purge', 'recovery_hold'];

export type LedgerRecord = typeof removalLedger.$inferSelect;
export type RemovalEventRecord = typeof removalEvents.$inferSelect;
export type PurgeAckRecord = typeof removalPurgeAcks.$inferSelect;

export interface PurgeAckInput {
  actor: string;
  actorPrincipal?: string | null;
  reason: string;
  reclaimedBytesReported?: number | null;
  reference?: string | null;
  /** What was verified before acknowledging (file lookup result, storage reachability). */
  absenceEvidence: Record<string, unknown>;
}

export interface ReclaimedUsage {
  items: number;
  /** Reported bytes where the Founder supplied them, else the size snapshot taken when the file entered trash. */
  bytes: number;
  itemsWithUnknownSize: number;
}

export interface RemovalSubject {
  type: RemovalSubjectType;
  id: string;
  productionId: string | null;
  driveFileId: string | null;
  fileName: string | null;
  mimeType: string | null;
  /** assets only; videos are always app-generated. */
  origin: 'uploaded' | 'generated' | 'attached' | null;
  /** videos only: an approved render is an editorial deliverable. */
  approved: boolean;
  /** Non-null = already removed (tombstone). */
  removalId: string | null;
  snapshot: Record<string, unknown>;
}

export interface Dependent {
  kind: string;
  id: string;
  detail?: string;
}

export interface DependentSet {
  /** Row-level dependencies: removing the subject would break another entity. The removal is REFUSED. */
  blocking: Dependent[];
  /** The same file is referenced elsewhere: the reference may be detached but the BYTES must stay. */
  sharing: Dependent[];
}

export interface ClaimInput {
  id: string;
  subject: RemovalSubject;
  outcome: Exclude<RemovalOutcome, 'blocked'>;
  state: 'requested' | 'detached';
  reason: string;
  reasonCode: string;
  actor: string;
  actorPrincipal?: string | null;
  dependents: Dependent[];
}

export interface TransitionPatch {
  to: RemovalState;
  lastError?: string | null;
  fileName?: string | null;
  mimeType?: string | null;
  sizeBytes?: number | null;
  contentMd5?: string | null;
  driveOwner?: string | null;
  originalParentIds?: string[];
  trashFolderId?: string | null;
  permissionsSnapshot?: Record<string, unknown>[] | null;
  restoredAt?: Date | null;
  restoredBy?: string | null;
}

export interface EventInput {
  actor: string;
  detail?: Record<string, unknown>;
}

export interface ListFilter {
  states?: RemovalState[];
  subjectType?: RemovalSubjectType;
  limit?: number;
  /** Opaque keyset cursor returned by a previous call. */
  cursor?: string;
}

export interface UsageRow {
  state: RemovalState;
  count: number;
  totalBytes: number;
  unknownSizeCount: number;
}

export interface RemovalStore {
  loadSubject(type: RemovalSubjectType, id: string): Promise<RemovalSubject | null>;
  findDependents(subject: RemovalSubject): Promise<DependentSet>;
  /** Write-ahead claim. At most one ACTIVE removal exists per subject: a second claimant gets the existing one. */
  claim(input: ClaimInput): Promise<{ record: LedgerRecord; created: boolean }>;
  /** Terminal 'blocked' record (audit of a refused request). Never counts as an active removal. */
  recordBlocked(input: Omit<ClaimInput, 'outcome' | 'state'> & { code: string }): Promise<LedgerRecord>;
  get(removalId: string): Promise<LedgerRecord | null>;
  activeForSubject(type: RemovalSubjectType, id: string): Promise<LedgerRecord | null>;
  /** CAS transition. Returns null (and changes nothing) when the record is not in one of `expected`. */
  transition(removalId: string, expected: readonly RemovalState[], patch: TransitionPatch, event: EventInput): Promise<LedgerRecord | null>;
  /** CAS transition + tombstone the subject (sets removal_id) in ONE transaction. */
  commitRemoved(removalId: string, expected: readonly RemovalState[], patch: TransitionPatch, event: EventInput): Promise<LedgerRecord | null>;
  /** CAS transition + clear the subject's tombstone in ONE transaction. */
  commitRestored(removalId: string, expected: readonly RemovalState[], patch: TransitionPatch, event: EventInput): Promise<LedgerRecord | null>;
  list(filter: ListFilter): Promise<{ items: LedgerRecord[]; nextCursor: string | null }>;
  events(removalId: string): Promise<RemovalEventRecord[]>;
  usage(): Promise<UsageRow[]>;
  /** Records stuck in a transient state longer than `olderThanSeconds` (candidates for reconciliation). */
  stuck(olderThanSeconds: number): Promise<LedgerRecord[]>;
  /**
   * Record that a human manually purged an approved file. ONE transaction: compare-and-set approved_for_purge →
   * purge_acknowledged, append the acknowledgement row, write the audit event. Returns null (and changes nothing) if the
   * record is not in `approved_for_purge` (e.g. a concurrent acknowledgement already won).
   */
  acknowledgePurge(removalId: string, input: PurgeAckInput): Promise<{ record: LedgerRecord; ack: PurgeAckRecord } | null>;
  getPurgeAck(removalId: string): Promise<PurgeAckRecord | null>;
  listPurgeAcks(limit?: number): Promise<PurgeAckRecord[]>;
  /** Storage the Founder has reclaimed manually (acknowledged purges). */
  reclaimed(): Promise<ReclaimedUsage>;
}

const subjectTable = (t: RemovalSubjectType) => (t === 'asset' ? assets : videos);

export function createPgRemovalStore(db: Database): RemovalStore {
  const patchToSet = (p: TransitionPatch) => {
    const set: Record<string, unknown> = { state: p.to, stateChangedAt: new Date() };
    for (const k of ['lastError', 'fileName', 'mimeType', 'sizeBytes', 'contentMd5', 'driveOwner', 'originalParentIds', 'trashFolderId', 'permissionsSnapshot', 'restoredAt', 'restoredBy'] as const) {
      if (p[k] !== undefined) set[k] = p[k];
    }
    return set;
  };

  async function cas(
    tx: Pick<Database, 'update' | 'insert'>,
    removalId: string,
    expected: readonly RemovalState[],
    patch: TransitionPatch,
    event: EventInput
  ): Promise<LedgerRecord | null> {
    // Read the previous state INSIDE the same statement via a CTE-free approach: update returns the new row; the
    // prior state is one of `expected`, which the event records as the guard set (exact prior is on the previous event).
    const [row] = await tx
      .update(removalLedger)
      .set(patchToSet(patch) as never)
      .where(and(eq(removalLedger.id, removalId), inArray(removalLedger.state, expected as RemovalState[])))
      .returning();
    if (!row) return null;
    await tx.insert(removalEvents).values({
      removalId,
      actor: event.actor,
      fromState: expected.length === 1 ? expected[0]! : null,
      toState: patch.to,
      detail: { ...(event.detail ?? {}), expectedFrom: expected }
    });
    return row;
  }

  return {
    async loadSubject(type, id) {
      if (type === 'asset') {
        const [a] = await db.select().from(assets).where(eq(assets.id, id));
        if (!a) return null;
        return {
          type,
          id: a.id,
          productionId: a.productionId,
          driveFileId: a.driveFileId,
          fileName: a.fileName,
          mimeType: a.mimeType,
          origin: (a.origin as RemovalSubject['origin']) ?? null,
          approved: false,
          removalId: a.removalId,
          snapshot: { ...a } as Record<string, unknown>
        };
      }
      const [v] = await db.select().from(videos).where(eq(videos.id, id));
      if (!v) return null;
      return {
        type,
        id: v.id,
        productionId: v.productionId,
        driveFileId: v.driveFileId,
        fileName: v.title ?? v.label ?? null,
        mimeType: 'video/mp4',
        origin: 'generated',
        approved: v.approved,
        removalId: v.removalId,
        snapshot: { ...v } as Record<string, unknown>
      };
    },

    async findDependents(subject) {
      const blocking: Dependent[] = [];
      const sharing: Dependent[] = [];
      if (subject.type === 'asset') {
        const chars = await db
          .select({ id: characters.id, name: characters.name })
          .from(characters)
          .where(or(eq(characters.portraitAssetId, subject.id), sql`${characters.referenceAssetIds} @> ${JSON.stringify([subject.id])}::jsonb`));
        for (const c of chars) blocking.push({ kind: 'character', id: c.id, detail: c.name });
        // A production's CURRENT voice take, and a post's cover image, are live references to the asset row.
        const takes = await db
          .select({ id: productions.id })
          .from(productions)
          .where(or(eq(productions.voiceTakeAssetIdV2, subject.id), eq(productions.voiceTakeAssetIdV3, subject.id)));
        for (const p of takes) blocking.push({ kind: 'production_voice_take', id: p.id });
        const covers = await db.select({ id: posts.id }).from(posts).where(eq(posts.coverAssetId, subject.id));
        for (const p of covers) blocking.push({ kind: 'post_cover', id: p.id });
      } else {
        const prods = await db.select({ id: productions.id }).from(productions).where(eq(productions.finalVideoRowId, subject.id));
        for (const p of prods) blocking.push({ kind: 'production_final_video', id: p.id });
      }
      const fid = subject.driveFileId;
      if (fid) {
        const otherAssets = await db
          .select({ id: assets.id })
          .from(assets)
          .where(and(eq(assets.driveFileId, fid), or(isNull(assets.removalId), sql`${assets.removalId} in (select id from removal_ledger where state = 'detached')`)));
        for (const a of otherAssets) if (!(subject.type === 'asset' && a.id === subject.id)) sharing.push({ kind: 'asset', id: a.id });
        const otherVideos = await db
          .select({ id: videos.id })
          .from(videos)
          .where(and(eq(videos.driveFileId, fid), or(isNull(videos.removalId), sql`${videos.removalId} in (select id from removal_ledger where state = 'detached')`)));
        for (const v of otherVideos) if (!(subject.type === 'video' && v.id === subject.id)) sharing.push({ kind: 'video', id: v.id });
        const prods = await db
          .select({ id: productions.id })
          .from(productions)
          .where(or(eq(productions.finalVideoId, fid), eq(productions.thumbnailDriveId, fid)));
        for (const p of prods) sharing.push({ kind: 'production', id: p.id, detail: 'final video / thumbnail reference' });
        const ads = await db
          .select({ code: adIndex.code })
          .from(adIndex)
          .where(or(eq(adIndex.finalDriveId, fid), eq(adIndex.posterDriveId, fid)));
        for (const a of ads) sharing.push({ kind: 'ad_index', id: a.code, detail: 'final / poster reference' });
      }
      return { blocking, sharing };
    },

    async claim(input) {
      return db.transaction(async (tx) => {
        const values = {
          id: input.id,
          subjectType: input.subject.type,
          subjectId: input.subject.id,
          productionId: input.subject.productionId,
          outcome: input.outcome,
          state: input.state,
          reason: input.reason,
          reasonCode: input.reasonCode,
          actor: input.actor,
          actorPrincipal: input.actorPrincipal ?? null,
          driveFileId: input.subject.driveFileId,
          fileName: input.subject.fileName,
          mimeType: input.subject.mimeType,
          dependents: input.dependents as unknown as Record<string, unknown>[],
          subjectSnapshot: input.subject.snapshot
        };
        // No conflict target: ANY unique violation (the partial "one active removal per subject" index) is a no-op.
        const inserted = await tx.insert(removalLedger).values(values).onConflictDoNothing().returning();
        if (inserted[0]) {
          await tx.insert(removalEvents).values({ removalId: input.id, actor: input.actor, fromState: null, toState: input.state, detail: { reasonCode: input.reasonCode, outcome: input.outcome } });
          return { record: inserted[0], created: true };
        }
        const [existing] = await tx
          .select()
          .from(removalLedger)
          .where(and(eq(removalLedger.subjectType, input.subject.type), eq(removalLedger.subjectId, input.subject.id), inArray(removalLedger.state, ACTIVE_STATES as RemovalState[])));
        if (!existing) throw new Error('removal claim conflicted but no active record was found');
        return { record: existing, created: false };
      });
    },

    async recordBlocked(input) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(removalLedger)
          .values({
            id: input.id,
            subjectType: input.subject.type,
            subjectId: input.subject.id,
            productionId: input.subject.productionId,
            outcome: 'blocked',
            state: 'blocked',
            reason: input.reason,
            reasonCode: input.code,
            actor: input.actor,
            actorPrincipal: input.actorPrincipal ?? null,
            driveFileId: input.subject.driveFileId,
            fileName: input.subject.fileName,
            mimeType: input.subject.mimeType,
            dependents: input.dependents as unknown as Record<string, unknown>[],
            subjectSnapshot: input.subject.snapshot
          })
          .returning();
        await tx.insert(removalEvents).values({ removalId: input.id, actor: input.actor, fromState: null, toState: 'blocked', detail: { code: input.code } });
        return row!;
      });
    },

    async get(removalId) {
      const [row] = await db.select().from(removalLedger).where(eq(removalLedger.id, removalId));
      return row ?? null;
    },

    async activeForSubject(type, id) {
      const [row] = await db
        .select()
        .from(removalLedger)
        .where(and(eq(removalLedger.subjectType, type), eq(removalLedger.subjectId, id), inArray(removalLedger.state, ACTIVE_STATES as RemovalState[])));
      return row ?? null;
    },

    async transition(removalId, expected, patch, event) {
      return db.transaction((tx) => cas(tx as never, removalId, expected, patch, event));
    },

    async commitRemoved(removalId, expected, patch, event) {
      return db.transaction(async (tx) => {
        const row = await cas(tx as never, removalId, expected, patch, event);
        if (!row) return null;
        const t = subjectTable(row.subjectType as RemovalSubjectType);
        await tx.update(t).set({ removalId } as never).where(eq(t.id, row.subjectId));
        return row;
      });
    },

    async commitRestored(removalId, expected, patch, event) {
      return db.transaction(async (tx) => {
        const row = await cas(tx as never, removalId, expected, patch, event);
        if (!row) return null;
        const t = subjectTable(row.subjectType as RemovalSubjectType);
        await tx.update(t).set({ removalId: null } as never).where(and(eq(t.id, row.subjectId), eq(t.removalId, removalId)));
        return row;
      });
    },

    async list(filter) {
      const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
      const conds = [];
      if (filter.states?.length) conds.push(inArray(removalLedger.state, filter.states));
      if (filter.subjectType) conds.push(eq(removalLedger.subjectType, filter.subjectType));
      // Keyset paging at MILLISECOND precision on both sides: the cursor round-trips through a JS Date (ms) while PostgreSQL
      // stores microseconds, so comparing raw values would skip rows that share the boundary millisecond.
      const ms = sql`date_trunc('milliseconds', ${removalLedger.stateChangedAt})`;
      if (filter.cursor) {
        const [ts, id] = filter.cursor.split('|');
        if (ts && id) {
          const iso = new Date(ts).toISOString();
          conds.push(or(sql`${ms} < ${iso}::timestamptz`, and(sql`${ms} = ${iso}::timestamptz`, lt(removalLedger.id, id)))!);
        }
      }
      const rows = await db
        .select()
        .from(removalLedger)
        .where(conds.length ? and(...conds) : undefined)
        .orderBy(desc(ms), desc(removalLedger.id))
        .limit(limit + 1);
      const items = rows.slice(0, limit);
      const last = items[items.length - 1];
      return { items, nextCursor: rows.length > limit && last ? `${last.stateChangedAt.toISOString()}|${last.id}` : null };
    },

    async events(removalId) {
      return db.select().from(removalEvents).where(eq(removalEvents.removalId, removalId)).orderBy(asc(removalEvents.at));
    },

    async usage() {
      const rows = await db
        .select({
          state: removalLedger.state,
          count: sql<number>`count(*)::int`,
          totalBytes: sql<number>`coalesce(sum(${removalLedger.sizeBytes}), 0)::float8`,
          unknown: sql<number>`count(*) filter (where ${removalLedger.sizeBytes} is null)::int`
        })
        .from(removalLedger)
        .where(inArray(removalLedger.state, TRASHED_STATES as RemovalState[]))
        .groupBy(removalLedger.state);
      return rows.map((r) => ({ state: r.state as RemovalState, count: r.count, totalBytes: r.totalBytes, unknownSizeCount: r.unknown }));
    },

    async acknowledgePurge(removalId, input) {
      return db.transaction(async (tx) => {
        const row = await cas(
          tx as never,
          removalId,
          ['approved_for_purge'],
          { to: 'purge_acknowledged' },
          { actor: input.actor, detail: { acknowledgedPurge: true, reference: input.reference ?? null, performedBy: 'human', systemDeleted: false } }
        );
        if (!row) return null;
        const [ack] = await tx
          .insert(removalPurgeAcks)
          .values({
            removalId,
            actor: input.actor,
            actorPrincipal: input.actorPrincipal ?? null,
            reason: input.reason,
            driveFileId: row.driveFileId,
            fileName: row.fileName,
            sizeBytesSnapshot: row.sizeBytes,
            reclaimedBytesReported: input.reclaimedBytesReported ?? null,
            reference: input.reference ?? null,
            absenceEvidence: input.absenceEvidence
          })
          .returning();
        return { record: row, ack: ack! };
      });
    },

    async getPurgeAck(removalId) {
      const [row] = await db.select().from(removalPurgeAcks).where(eq(removalPurgeAcks.removalId, removalId));
      return row ?? null;
    },

    async listPurgeAcks(limit = 50) {
      return db.select().from(removalPurgeAcks).orderBy(desc(removalPurgeAcks.acknowledgedAt), desc(removalPurgeAcks.id)).limit(Math.min(Math.max(limit, 1), 200));
    },

    async reclaimed() {
      const [r] = await db
        .select({
          items: sql<number>`count(*)::int`,
          bytes: sql<number>`coalesce(sum(coalesce(${removalPurgeAcks.reclaimedBytesReported}, ${removalPurgeAcks.sizeBytesSnapshot})), 0)::float8`,
          unknown: sql<number>`count(*) filter (where ${removalPurgeAcks.reclaimedBytesReported} is null and ${removalPurgeAcks.sizeBytesSnapshot} is null)::int`
        })
        .from(removalPurgeAcks);
      return { items: r?.items ?? 0, bytes: r?.bytes ?? 0, itemsWithUnknownSize: r?.unknown ?? 0 };
    },


    async stuck(olderThanSeconds) {
      return db
        .select()
        .from(removalLedger)
        .where(and(inArray(removalLedger.state, ['requested', 'moving', 'restoring']), sql`${removalLedger.stateChangedAt} < now() - make_interval(secs => ${olderThanSeconds})`));
    }
  };
}
