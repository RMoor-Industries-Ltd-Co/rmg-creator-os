import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { eq } from 'drizzle-orm';
import { fileURLToPath } from 'node:url';
import * as tables from '../src/schema.js';
import { createPgRemovalStore, type RemovalStore } from '../src/removal.js';
import type { Database } from '../src/client.js';
// The service and the shared fakes live in the gateway; this suite sits in the db package because it owns pg/drizzle.
import { RemovalService, RemovalError } from '../../../apps/gateway/src/removal/service.js';
import { FakeDrive, FOLDERS, makeConfig } from '../../../apps/gateway/test/removal/fakes.js';
import { provisionDatabase } from './support/database.js';

// The REAL service against REAL PostgreSQL (migration 0025 applied to an empty database) with a recording Drive fake.
// Proves the headline guarantees through actual SQL: one removal under a race, no half-committed state, recovery from a
// database failure after the move, and an undeletable audit trail. Skipped without TEST_DATABASE_URL (CI sets it).
const MIGRATIONS = fileURLToPath(new URL('../drizzle', import.meta.url));
const d = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const ACTOR = { email: 'editor@rmg.test' };

d('recoverable removal — service + PostgreSQL', () => {
  let pool: Pool;
  let db: Database;
  let real: RemovalStore;
  let drive: FakeDrive;
  let n = 0;
  const uid = (p: string) => `${p}-${++n}-${Math.random().toString(36).slice(2, 7)}`;

  beforeAll(async () => {
    const url = await provisionDatabase('removal_service');
    pool = new Pool({ connectionString: url!, max: 30 });
    db = drizzle(pool, { schema: tables }) as unknown as Database;
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
    real = createPgRemovalStore(db);
  }, 120_000);
  afterAll(async () => { await pool?.end(); });

  const mk = (store: RemovalStore = real) => {
    drive = new FakeDrive();
    return new RemovalService({ store, drive, config: makeConfig(), newId: () => uid('rm') });
  };

  async function seed(origin: 'generated' | 'uploaded' | 'attached' | null, parent = FOLDERS.owned) {
    const production = uid('prod');
    await db.insert(tables.productions).values({ id: production, brand: 'COM', topic: 't', title: 't' } as never);
    const id = uid('asset');
    const file = uid('file');
    drive.addFile(file, 'voice.mp3', parent);
    await db.insert(tables.assets).values({ id, productionId: production, kind: 'audio', role: 'generated', fileName: 'voice.mp3', mimeType: 'audio/mpeg', driveFileId: file, origin } as never);
    return { id, file, production };
  }
  const removalIdOf = async (assetId: string) => (await db.select({ r: tables.assets.removalId }).from(tables.assets).where(eq(tables.assets.id, assetId)))[0]!.r;

  it('production-owned file: moved to managed trash, row tombstoned (NOT deleted), full audit trail', async () => {
    const svc = mk();
    const { id, file } = await seed('generated');
    const r = await svc.remove('asset', id, ACTOR, 'duplicate');
    expect(r.removal.state).toBe('pending_review');
    expect(drive.parentsOf(file)).toEqual([FOLDERS.pending]);
    expect(await removalIdOf(id)).toBe(r.removal.id);
    expect((await db.select().from(tables.assets).where(eq(tables.assets.id, id))).length).toBe(1); // the row still exists
    expect((await real.events(r.removal.id)).map((e) => e.toState)).toEqual(['requested', 'moving', 'pending_review']);
  });

  it('an ATTACHED original is only detached: no provider move, bytes exactly where they were', async () => {
    const svc = mk();
    const { id, file } = await seed('attached', FOLDERS.library);
    const r = await svc.remove('asset', id, ACTOR);
    expect(r.removal).toMatchObject({ state: 'detached', outcome: 'detach', reasonCode: 'external_reference' });
    expect(drive.callsTo('moveFile')).toHaveLength(0);
    expect(drive.parentsOf(file)).toEqual([FOLDERS.library]);
    expect(await removalIdOf(id)).toBe(r.removal.id);
  });

  it('a character that uses the asset BLOCKS removal (real dependency query); the refusal is audited', async () => {
    const svc = mk();
    const { id } = await seed('generated');
    await db.insert(tables.characters).values({ id: uid('char'), brand: 'COM', name: 'Zed', portraitAssetId: id, referenceAssetIds: [] } as never);
    const e = await svc.remove('asset', id, ACTOR).catch((x) => x as RemovalError);
    expect(e).toBeInstanceOf(RemovalError);
    expect((e as RemovalError).code).toBe('active_dependency');
    expect(await removalIdOf(id)).toBeNull();
    expect(drive.callsTo('moveFile')).toHaveLength(0);
    expect((await pool.query(`select state from removal_ledger where subject_id=$1`, [id])).rows).toEqual([{ state: 'blocked' }]);
  });

  it('a second row pointing at the same file => SHARED: detach, keep the bytes', async () => {
    const svc = mk();
    const a = await seed('generated');
    const production = uid('prod2');
    await db.insert(tables.productions).values({ id: production, brand: 'COM', topic: 't', title: 't' } as never);
    await db.insert(tables.assets).values({ id: uid('asset'), productionId: production, kind: 'audio', role: 'source', fileName: 'v.mp3', mimeType: 'audio/mpeg', driveFileId: a.file, origin: 'generated' } as never);
    const r = await svc.remove('asset', a.id, ACTOR);
    expect(r.removal.reasonCode).toBe('shared_file');
    expect(drive.parentsOf(a.file)).toEqual([FOLDERS.owned]);
  });

  it('CONCURRENT removal over real Postgres: 12 parallel requests => ONE ledger row, ONE provider move', async () => {
    const svc = mk();
    const { id } = await seed('generated');
    const rs = await Promise.allSettled(Array.from({ length: 12 }, () => svc.remove('asset', id, ACTOR)));
    const ok = rs.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof svc.remove>>>[];
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok.map((r) => r.value.removal.id)).size).toBe(1);
    expect(drive.callsTo('moveFile')).toHaveLength(1);
    expect((await pool.query(`select count(*)::int n from removal_ledger where subject_id=$1 and outcome='trash'`, [id])).rows[0].n).toBe(1);
  });

  it('DATABASE FAILURE AFTER THE MOVE: reported as recoverable (never success); the file is safe in trash; reconcile completes it', async () => {
    let failOnce = true;
    const flaky: RemovalStore = { ...real, commitRemoved: async (...a) => { if (failOnce) { failOnce = false; throw new Error('connection terminated unexpectedly'); } return real.commitRemoved(...a); } };
    const svc = mk(flaky);
    const { id, file } = await seed('generated');
    const e = (await svc.remove('asset', id, ACTOR).catch((x) => x)) as RemovalError;
    expect(e.code).toBe('commit_failed');
    expect(e.extra.recoverable).toBe(true);
    const rid = e.extra.removalId as string;
    expect(drive.parentsOf(file)).toEqual([FOLDERS.pending]);
    expect((await real.get(rid))!.state).toBe('moving');
    expect(await removalIdOf(id)).toBeNull(); // nothing half-committed

    await pool.query(`update removal_ledger set state_changed_at = now() - interval '1 hour' where id=$1`, [rid]);
    const svc2 = new RemovalService({ store: real, drive, config: makeConfig({ stuckAfterSeconds: 60 }), newId: () => uid('rm') });
    const rep = await svc2.reconcile();
    expect(rep.repaired).toEqual([expect.objectContaining({ removalId: rid, from: 'moving', to: 'pending_review' })]);
    expect(await removalIdOf(id)).toBe(rid);
  });

  it('restore over real Postgres: file back at its original location, tombstone cleared, removable again', async () => {
    const svc = mk();
    const { id, file } = await seed('generated');
    const r = await svc.remove('asset', id, ACTOR);
    const rec = await svc.restore(r.removal.id, { email: 'founder@rmg.test' });
    expect(rec).toMatchObject({ state: 'restored', restoredBy: 'founder@rmg.test' });
    expect(drive.parentsOf(file)).toEqual([FOLDERS.owned]);
    expect(await removalIdOf(id)).toBeNull();
    expect((await svc.remove('asset', id, ACTOR)).removal.state).toBe('pending_review'); // the unique index covers ACTIVE removals only
  });

  it('restore collision over real Postgres leaves everything as it was', async () => {
    const svc = mk();
    const { id, file } = await seed('generated');
    const r = await svc.remove('asset', id, ACTOR);
    drive.addFile('squatter', 'voice.mp3', FOLDERS.owned);
    const e = (await svc.restore(r.removal.id, ACTOR).catch((x) => x)) as RemovalError;
    expect(e.code).toBe('restore_collision');
    expect(drive.parentsOf(file)).toEqual([FOLDERS.pending]);
    expect((await real.get(r.removal.id))!.state).toBe('pending_review');
  });

  it('review labels + usage over real Postgres; no purge exists', async () => {
    const svc = mk();
    const { id } = await seed('generated');
    const r = await svc.remove('asset', id, ACTOR);
    await svc.review(r.removal.id, 'approved_for_purge', { email: 'rahm@rmasters.group' });
    const u = await svc.usage();
    expect(u.approvedForPurge.items).toBeGreaterThanOrEqual(1);
    expect(u.permanentPurge).toBe('manual-founder-only');
    await expect(pool.query(`delete from removal_ledger where id=$1`, [r.removal.id])).rejects.toThrow(/never deleted/);
  });
});
