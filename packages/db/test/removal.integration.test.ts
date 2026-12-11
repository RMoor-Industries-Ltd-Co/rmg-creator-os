import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { eq } from 'drizzle-orm';
import { fileURLToPath } from 'node:url';
import * as tables from '../src/schema.js';
import { createPgRemovalStore, type ClaimInput, type RemovalStore, type RemovalSubject } from '../src/removal.js';
import type { Database } from '../src/client.js';
import { provisionDatabase } from './support/database.js';

// Recoverable removal (issue #91) — asserted against REAL PostgreSQL, applying the REAL migrations to an EMPTY
// database. The properties that matter here (one active removal per subject under a race, compare-and-set
// transitions, an atomic tombstone, an undeletable ledger) are exactly the ones a mock cannot prove.
//
// Skipped when TEST_DATABASE_URL is unset so a bare `pnpm test` stays green; CI runs it against postgres:16.
const MIGRATIONS = fileURLToPath(new URL('../drizzle', import.meta.url));
const d = process.env.TEST_DATABASE_URL ? describe : describe.skip;

d('recoverable removal — PostgreSQL store (migration 0025)', () => {
  let pool: Pool;
  let db: Database;
  let store: RemovalStore;
  let n = 0;
  const uid = (p: string) => `${p}-${++n}-${Math.random().toString(36).slice(2, 8)}`;

  beforeAll(async () => {
    const url = await provisionDatabase('removal');
    pool = new Pool({ connectionString: url!, max: 30 });
    db = drizzle(pool, { schema: tables }) as unknown as Database;
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
    store = createPgRemovalStore(db);
  }, 120_000);
  afterAll(async () => {
    await pool?.end();
  });

  async function seedAsset(over: Partial<typeof tables.assets.$inferInsert> = {}) {
    const prodId = uid('prod');
    const id = uid('asset');
    await db.insert(tables.assets).values({
      id,
      productionId: prodId,
      kind: 'image',
      role: 'source',
      fileName: 'x.png',
      mimeType: 'image/png',
      driveFileId: uid('drv'),
      origin: 'uploaded',
      ...over
    } as never).catch(async () => {
      // assets.production_id references productions: create the minimal parent, then retry.
      await db.insert(tables.productions).values({ id: prodId, brand: 'COM', topic: 't', title: 't' } as never);
      await db.insert(tables.assets).values({ id, productionId: prodId, kind: 'image', role: 'source', fileName: 'x.png', mimeType: 'image/png', driveFileId: uid('drv'), origin: 'uploaded', ...over } as never);
    });
    return (await store.loadSubject('asset', id))!;
  }
  const claim = (subject: RemovalSubject, over: Partial<ClaimInput> = {}): ClaimInput => ({
    id: uid('rm'), subject, outcome: 'trash', state: 'requested', reason: 'test', reasonCode: 'production_owned', actor: 'a@x.test', dependents: [], ...over
  });

  it('applied migration 0025 and created the tables, columns and constraints', async () => {
    const t = await pool.query(`select table_name from information_schema.tables where table_name in ('removal_ledger','removal_events') order by 1`);
    expect(t.rows.map((r) => r.table_name)).toEqual(['removal_events', 'removal_ledger']);
    const c = await pool.query(`select table_name, column_name from information_schema.columns where (table_name='assets' and column_name in ('origin','removal_id')) or (table_name='videos' and column_name='removal_id') order by 1,2`);
    expect(c.rows.map((r) => `${r.table_name}.${r.column_name}`)).toEqual(['assets.origin', 'assets.removal_id', 'videos.removal_id']);
  });

  it('there is no state that means "purged" or "deleted"', async () => {
    const def = await pool.query(`select pg_get_constraintdef(oid) as d from pg_constraint where conname='removal_ledger_state_check'`);
    expect(def.rows[0].d).not.toMatch(/'(purged|deleted|expired|permanently[a-z_]*)'/i); // 'approved_for_purge' is a LABEL, not a purge
    const subject = await seedAsset();
    const { record } = await store.claim(claim(subject));
    await expect(pool.query(`update removal_ledger set state='purged' where id=$1`, [record.id])).rejects.toThrow(/removal_ledger_state_check/);
  });

  it('a blank reason is rejected by the database', async () => {
    const subject = await seedAsset();
    await expect(store.claim(claim(subject, { reason: '   ' }))).rejects.toThrow();
  });

  it('claim is write-ahead and idempotent: a second claim returns the same record', async () => {
    const subject = await seedAsset();
    const a = await store.claim(claim(subject));
    const b = await store.claim(claim(subject));
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.record.id).toBe(a.record.id);
    expect((await store.events(a.record.id)).map((e) => e.toState)).toEqual(['requested']);
  });

  it('CONCURRENT removal: 25 simultaneous claims on one subject create exactly one record', async () => {
    const subject = await seedAsset();
    const results = await Promise.all(Array.from({ length: 25 }, () => store.claim(claim(subject))));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.record.id)).size).toBe(1);
    const rows = await pool.query(`select count(*)::int n from removal_ledger where subject_id=$1`, [subject.id]);
    expect(rows.rows[0].n).toBe(1);
  });

  it('transitions are compare-and-set: racing transitions have exactly one winner and the loser changes nothing', async () => {
    const subject = await seedAsset();
    const { record } = await store.claim(claim(subject));
    const res = await Promise.all(
      Array.from({ length: 12 }, (_, i) => store.transition(record.id, ['requested'], { to: 'moving', fileName: `f${i}` }, { actor: `u${i}` }))
    );
    expect(res.filter((r) => r !== null)).toHaveLength(1);
    expect((await store.get(record.id))!.state).toBe('moving');
    expect((await store.events(record.id)).map((e) => e.toState)).toEqual(['requested', 'moving']); // losers wrote no event
    expect(await store.transition(record.id, ['requested'], { to: 'failed' }, { actor: 'late' })).toBeNull(); // stale expectation
  });

  it('commitRemoved tombstones the subject atomically with the state change; commitRestored clears it', async () => {
    const subject = await seedAsset();
    const { record } = await store.claim(claim(subject));
    await store.transition(record.id, ['requested'], { to: 'moving' }, { actor: 'a' });
    const done = await store.commitRemoved(record.id, ['moving'], { to: 'pending_review' }, { actor: 'a' });
    expect(done!.state).toBe('pending_review');
    expect((await store.loadSubject('asset', subject.id))!.removalId).toBe(record.id);
    // the row itself still exists: a tombstone, not a deletion
    expect((await pool.query(`select count(*)::int n from assets where id=$1`, [subject.id])).rows[0].n).toBe(1);

    expect(await store.commitRemoved(record.id, ['moving'], { to: 'pending_review' }, { actor: 'a' })).toBeNull(); // replay is a no-op
    await store.transition(record.id, ['pending_review'], { to: 'restoring' }, { actor: 'a' });
    const back = await store.commitRestored(record.id, ['restoring'], { to: 'restored', restoredAt: new Date(), restoredBy: 'a' }, { actor: 'a' });
    expect(back!.state).toBe('restored');
    expect((await store.loadSubject('asset', subject.id))!.removalId).toBeNull();
    // a restored subject can be removed again (the unique index only covers ACTIVE states)
    expect((await store.claim(claim(subject))).created).toBe(true);
  });

  it('a failed transition rolls the tombstone back: no half-committed state', async () => {
    const subject = await seedAsset();
    const { record } = await store.claim(claim(subject));
    // wrong expected state => CAS fails => the subject must NOT be tombstoned
    expect(await store.commitRemoved(record.id, ['moving'], { to: 'pending_review' }, { actor: 'a' })).toBeNull();
    expect((await store.loadSubject('asset', subject.id))!.removalId).toBeNull();
  });

  it('THE LEDGER AND ITS EVENTS CANNOT BE DELETED, and events cannot be edited (database triggers)', async () => {
    const subject = await seedAsset();
    const { record } = await store.claim(claim(subject));
    await expect(pool.query(`delete from removal_ledger where id=$1`, [record.id])).rejects.toThrow(/never deleted/);
    await expect(pool.query(`delete from removal_events where removal_id=$1`, [record.id])).rejects.toThrow(/append-only/);
    await expect(pool.query(`update removal_events set actor='tamper' where removal_id=$1`, [record.id])).rejects.toThrow(/append-only/);
    await expect(pool.query(`truncate removal_events`)).rejects.toThrow(/append-only/); // TRUNCATE bypasses row triggers: it has its own guard
    await expect(pool.query(`truncate removal_ledger cascade`)).rejects.toThrow(/never deleted/);
    // ...and the evidence for the main assertions survived
    expect((await store.get(record.id))!.id).toBe(record.id);
  });

  it('blocked requests are audited and never count as an active removal', async () => {
    const subject = await seedAsset();
    const b = await store.recordBlocked({ id: uid('rm'), subject, reason: 'try', reasonCode: 'x', code: 'active_dependency', actor: 'a@x.test', dependents: [{ kind: 'character', id: 'c1' }] });
    expect(b.state).toBe('blocked');
    expect(await store.activeForSubject('asset', subject.id)).toBeNull();
    expect((await store.claim(claim(subject))).created).toBe(true);
  });

  it('findDependents: character portraits/references BLOCK; the same file elsewhere is SHARING', async () => {
    const subject = await seedAsset();
    await db.insert(tables.characters).values({ id: uid('char'), brand: 'COM', name: 'Zed', portraitAssetId: subject.id, referenceAssetIds: [] } as never);
    const other = await seedAsset({ driveFileId: subject.driveFileId });
    const deps = await store.findDependents(subject);
    expect(deps.blocking.map((x) => x.kind)).toEqual(['character']);
    expect(deps.sharing).toEqual([{ kind: 'asset', id: other.id }]);

    const viaRef = await seedAsset();
    await db.insert(tables.characters).values({ id: uid('char'), brand: 'COM', name: 'Ref', portraitAssetId: null, referenceAssetIds: [viaRef.id] } as never);
    expect((await store.findDependents(viaRef)).blocking).toHaveLength(1);

    // a tombstoned row no longer counts as sharing
    const lone = await seedAsset();
    const twin = await seedAsset({ driveFileId: lone.driveFileId });
    await db.update(tables.assets).set({ removalId: 'some-removal' }).where(eq(tables.assets.id, twin.id));
    expect((await store.findDependents(lone)).sharing).toEqual([]);
  });

  it('inventory pages with a stable keyset cursor and usage reports recoverable bytes by state', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const s = await seedAsset();
      const { record } = await store.claim(claim(s));
      await store.transition(record.id, ['requested'], { to: 'moving', sizeBytes: 1000 * (i + 1) }, { actor: 'a' });
      await store.commitRemoved(record.id, ['moving'], { to: i % 2 ? 'approved_for_purge' : 'pending_review' }, { actor: 'a' });
      ids.push(record.id);
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 20; pages++) {
      const r = await store.list({ states: ['pending_review', 'approved_for_purge'], limit: 2, cursor });
      seen.push(...r.items.map((x) => x.id));
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
    }
    expect(new Set(seen).size).toBe(seen.length); // no duplicates across pages
    for (const id of ids) expect(seen).toContain(id);
    const u = await store.usage();
    const total = u.reduce((s, r) => s + r.totalBytes, 0);
    expect(total).toBeGreaterThanOrEqual(15000);
    expect(u.every((r) => ['pending_review', 'approved_for_purge', 'recovery_hold'].includes(r.state))).toBe(true); // only bytes actually in trash
  });

  it('stuck() finds transient records past the threshold only', async () => {
    const s = await seedAsset();
    const { record } = await store.claim(claim(s));
    expect((await store.stuck(3600)).map((r) => r.id)).not.toContain(record.id);
    await pool.query(`update removal_ledger set state_changed_at = now() - interval '2 hours' where id=$1`, [record.id]);
    expect((await store.stuck(3600)).map((r) => r.id)).toContain(record.id);
  });

  it('re-applying the migrations is idempotent', async () => {
    await expect(migrate(drizzle(pool), { migrationsFolder: MIGRATIONS })).resolves.toBeUndefined();
  });
});
