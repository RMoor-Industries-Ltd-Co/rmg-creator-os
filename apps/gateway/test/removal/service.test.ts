import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { RemovalService, RemovalError, REVIEW_EDGES } from '../../src/removal/service.js';
import { ACTOR, FakeDrive, FOLDERS, MemoryStore, makeConfig } from './fakes.js';

// Issue #91 acceptance: originals, shared references, production-owned files, failed moves, DB failure after move,
// retry, restore collisions, concurrent removal, authorization (see authz/routes tests), audit, and the absence of
// provider permanent-delete calls in normal removal.

let drive: FakeDrive;
let store: MemoryStore;
let svc: RemovalService;

const setup = (cfg = makeConfig()) => {
  drive = new FakeDrive();
  store = new MemoryStore();
  svc = new RemovalService({ store, drive, config: cfg, newId: (() => { let i = 0; return () => `rm-${++i}`; })() });
};
beforeEach(() => setup());

/** A production-owned, generated audio file sitting in the app's own audio folder. */
function ownedAsset(id = 'a1', file = 'file-a1') {
  drive.addFile(file, 'voice.mp3', FOLDERS.owned);
  return store.addSubject({ type: 'asset', id, driveFileId: file, origin: 'generated', fileName: 'voice.mp3' });
}
const errOf = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as RemovalError; } throw new Error('expected a RemovalError'); };

// Whatever a test did, the provider was never asked to delete anything and no file's bytes changed.
afterEach(() => {
  expect(drive.calls.some((c) => /delet|trash|purg|remove/i.test(c.op))).toBe(false);
  for (const f of drive.files.values()) if (f.meta.mimeType !== 'application/vnd.google-apps.folder') expect(f.bytes).toBe(`bytes-of-${f.meta.id}`);
});

describe('authoritative originals and external references — detach, never move', () => {
  it('an ATTACHED library original is detached: the bytes are never touched', async () => {
    drive.addFile('lib-1', 'master-logo.png', FOLDERS.library);
    store.addSubject({ type: 'asset', id: 'att', driveFileId: 'lib-1', origin: 'attached' });
    const r = await svc.remove('asset', 'att', ACTOR, 'wrong file');
    expect(r.outcome).toBe('detach');
    expect(r.removal.state).toBe('detached');
    expect(r.removal.reasonCode).toBe('external_reference');
    expect(drive.callsTo('moveFile')).toHaveLength(0);
    expect(drive.parentsOf('lib-1')).toEqual([FOLDERS.library]); // exactly where it was
    expect(store.subject('asset', 'att').removalId).toBe(r.removal.id); // tombstoned: the reference is gone from the production
  });

  it('a legacy row with NO recorded origin is treated as unverified: detach only', async () => {
    drive.addFile('f-old', 'old.mp3', FOLDERS.owned);
    store.addSubject({ type: 'asset', id: 'old', driveFileId: 'f-old', origin: null });
    const r = await svc.remove('asset', 'old', ACTOR);
    expect(r.removal.reasonCode).toBe('ownership_unverified');
    expect(drive.callsTo('moveFile')).toHaveLength(0);
  });

  it('a file in a PROTECTED folder is never moved even if the row claims it is ours', async () => {
    drive.addFile('f-prot', 'p.png', FOLDERS.library);
    store.addSubject({ type: 'asset', id: 'p', driveFileId: 'f-prot', origin: 'uploaded' });
    const r = await svc.remove('asset', 'p', ACTOR);
    expect(r.removal.reasonCode).toBe('protected_location');
    expect(drive.callsTo('moveFile')).toHaveLength(0);
  });

  it('a file in a folder this app does not own is never moved', async () => {
    drive.addFolder('fld-unknown', 'somewhere');
    drive.addFile('f-x', 'x.png', 'fld-unknown');
    store.addSubject({ type: 'asset', id: 'x', driveFileId: 'f-x', origin: 'uploaded' });
    expect((await svc.remove('asset', 'x', ACTOR)).removal.reasonCode).toBe('ownership_unverified');
    expect(drive.callsTo('moveFile')).toHaveLength(0);
  });
});

describe('shared assets with active dependencies are preserved', () => {
  it('another row references the same file: detach this reference, KEEP the bytes', async () => {
    drive.addFile('f-sh', 'shared.mp3', FOLDERS.owned);
    store.addSubject({ type: 'asset', id: 'sh', driveFileId: 'f-sh', origin: 'generated' }, { sharing: [{ kind: 'asset', id: 'other' }] });
    const r = await svc.remove('asset', 'sh', ACTOR);
    expect(r.outcome).toBe('detach');
    expect(r.removal.reasonCode).toBe('shared_file');
    expect(r.removal.dependents).toEqual([{ kind: 'asset', id: 'other' }]);
    expect(drive.callsTo('moveFile')).toHaveLength(0);
    expect(drive.parentsOf('f-sh')).toEqual([FOLDERS.owned]);
  });

  it('a character portrait/reference is a BLOCKING dependency: refused, audited, nothing changes', async () => {
    drive.addFile('f-p', 'portrait.png', FOLDERS.ownedImg);
    store.addSubject({ type: 'asset', id: 'portrait', driveFileId: 'f-p', origin: 'generated' }, { blocking: [{ kind: 'character', id: 'c1', detail: 'Zed' }] });
    const e = await errOf(svc.remove('asset', 'portrait', ACTOR));
    expect(e.status).toBe(409);
    expect(e.code).toBe('active_dependency');
    expect(e.extra.dependents).toEqual([{ kind: 'character', id: 'c1', detail: 'Zed' }]);
    expect(store.subject('asset', 'portrait').removalId).toBeNull();
    expect(drive.callsTo('moveFile')).toHaveLength(0);
    const blocked = [...store.ledger.values()].find((r) => r.state === 'blocked')!;
    expect(blocked.reasonCode).toBe('active_dependency'); // the refused attempt is on the record
    expect(await store.activeForSubject('asset', 'portrait')).toBeNull();
  });

  it('an approved render is an editorial deliverable: refused', async () => {
    store.addSubject({ type: 'video', id: 'v1', driveFileId: 'f-v', origin: 'generated', approved: true });
    expect((await errOf(svc.remove('video', 'v1', ACTOR))).code).toBe('approved_video');
  });
});

describe('production-owned files move to managed trash, recoverably', () => {
  it('moves the file to Pending Review and records everything needed to restore it', async () => {
    ownedAsset();
    drive.files.get('file-a1')!.perms = [{ id: 'p1', type: 'user', role: 'owner', emailAddress: 'owner@x.test' }, { id: 'p2', type: 'user', role: 'writer', emailAddress: 'ed@x.test' }];
    const r = await svc.remove('asset', 'a1', { email: 'Editor@RMG.test', principal: 'rahm@business' }, 'duplicate take');
    expect(r.outcome).toBe('trash');
    expect(r.removal.state).toBe('pending_review');
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.pending]); // moved, NOT deleted and NOT in provider trash
    const rec = r.removal;
    expect(rec.originalParentIds).toEqual([FOLDERS.owned]);
    expect(rec.trashFolderId).toBe(FOLDERS.pending);
    expect(rec.driveFileId).toBe('file-a1');
    expect(rec.fileName).toBe('voice.mp3');
    expect(rec.mimeType).toBe('audio/mpeg');
    expect(rec.sizeBytes).toBe(4096);
    expect(rec.contentMd5).toBe('md5-file-a1');
    expect(rec.driveOwner).toBe('owner@x.test');
    expect(rec.permissionsSnapshot).toHaveLength(2);
    expect(rec.reason).toBe('duplicate take');
    expect(rec.actor).toBe('Editor@RMG.test');
    expect(rec.actorPrincipal).toBe('rahm@business');
    expect(rec.requestedAt).toBeInstanceOf(Date);
    expect(rec.subjectSnapshot).toBeTruthy();
    expect(store.subject('asset', 'a1').removalId).toBe(rec.id); // tombstone, the row remains
  });

  it('audit trail: every step is an event, in order, with the actor', async () => {
    ownedAsset();
    const r = await svc.remove('asset', 'a1', ACTOR);
    const ev = await store.events(r.removal.id);
    expect(ev.map((e) => e.toState)).toEqual(['requested', 'moving', 'pending_review']);
    expect(ev.every((e) => e.actor.length > 0)).toBe(true);
  });

  it('with managed trash NOT configured it degrades to detach-only — never to anything destructive', async () => {
    setup(makeConfig({ trash: null }));
    ownedAsset();
    const r = await svc.remove('asset', 'a1', ACTOR);
    expect(r.outcome).toBe('detach');
    expect(r.removal.reasonCode).toBe('trash_not_configured');
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.owned]);
  });

  it('a file that no longer exists is detached (nothing to move) and recorded', async () => {
    store.addSubject({ type: 'asset', id: 'gone', driveFileId: 'missing', origin: 'generated' });
    expect((await svc.remove('asset', 'gone', ACTOR)).removal.reasonCode).toBe('file_missing');
  });
});

describe('failures are never reported as success', () => {
  it('FAILED MOVE: 502, ledger says failed, the subject keeps its reference, the file stays put', async () => {
    ownedAsset();
    drive.failMove = true;
    const e = await errOf(svc.remove('asset', 'a1', ACTOR));
    expect(e.status).toBe(502);
    expect(e.code).toBe('move_failed');
    expect(store.subject('asset', 'a1').removalId).toBeNull();
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.owned]);
    const rec = (await store.get(e.extra.removalId as string))!;
    expect(rec.state).toBe('failed');
    expect(rec.lastError).toMatch(/move failed/);
    expect(await store.activeForSubject('asset', 'a1')).toBeNull(); // a failed attempt does not lock the subject: retry is possible
    drive.failMove = false;
    expect((await svc.remove('asset', 'a1', ACTOR)).removal.state).toBe('pending_review'); // and the retry works
  });

  it('PREFLIGHT: a file the credentials cannot move is refused before anything is touched', async () => {
    ownedAsset();
    drive.files.get('file-a1')!.meta.capabilities.canMoveItemWithinDrive = false;
    const e = await errOf(svc.remove('asset', 'a1', ACTOR));
    expect(e.code).toBe('move_not_permitted');
    expect(drive.callsTo('moveFile')).toHaveLength(0);
    expect((await store.get(e.extra.removalId as string))!.state).toBe('failed');
  });

  it('PREFLIGHT: an unwritable / missing trash folder is refused', async () => {
    ownedAsset();
    drive.files.get(FOLDERS.pending)!.meta.capabilities.canAddChildren = false;
    expect((await errOf(svc.remove('asset', 'a1', ACTOR))).code).toBe('trash_unavailable');
    expect(drive.callsTo('moveFile')).toHaveLength(0);
  });

  it('AMBIGUOUS move (provider said OK, nothing moved): never success; left for reconciliation', async () => {
    ownedAsset();
    drive.moveIsSilentNoop = true;
    const e = await errOf(svc.remove('asset', 'a1', ACTOR));
    expect(e.code).toBe('move_unverified');
    expect(store.subject('asset', 'a1').removalId).toBeNull();
    expect((await store.get(e.extra.removalId as string))!.state).toBe('moving');
    const rep = await svc.reconcile(); // file never left its original location => recorded as failed, nothing lost
    expect(rep.repaired[0]).toMatchObject({ from: 'moving', to: 'failed' });
  });

  it('DB FAILURE AFTER THE MOVE: 500 commit_failed (recoverable); the file is in trash; reconcile completes it', async () => {
    ownedAsset();
    store.failNextCommit = true;
    const e = await errOf(svc.remove('asset', 'a1', ACTOR));
    expect(e.status).toBe(500);
    expect(e.code).toBe('commit_failed');
    expect(e.extra.recoverable).toBe(true);
    const id = e.extra.removalId as string;
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.pending]); // bytes are safe in managed trash
    expect((await store.get(id))!.state).toBe('moving'); // ...and the ledger knows it is unfinished
    expect(store.subject('asset', 'a1').removalId).toBeNull();

    const rep = await svc.reconcile();
    expect(rep.repaired).toEqual([expect.objectContaining({ removalId: id, from: 'moving', to: 'pending_review' })]);
    expect((await store.get(id))!.state).toBe('pending_review');
    expect(store.subject('asset', 'a1').removalId).toBe(id);
  });

  it('a metadata outage during restore cannot strand an item', async () => {
    ownedAsset();
    const r = await svc.remove('asset', 'a1', ACTOR);
    drive.failMetadataFor.add('file-a1');
    const e = await errOf(svc.restore(r.removal.id, ACTOR));
    expect(e.code).toBe('provider_unavailable'); // an ERROR is not "the file is gone"
    expect((await store.get(r.removal.id))!.state).toBe('pending_review'); // reverted, still recoverable
  });
});

describe('retries and concurrency are idempotent', () => {
  it('removing twice returns the SAME removal and moves the file once', async () => {
    ownedAsset();
    const a = await svc.remove('asset', 'a1', ACTOR);
    const b = await svc.remove('asset', 'a1', ACTOR);
    expect(b.removal.id).toBe(a.removal.id);
    expect(b.idempotent).toBe(true);
    expect(drive.callsTo('moveFile')).toHaveLength(1);
  });

  it('CONCURRENT removal: ten at once => one removal, one move, ten identical answers', async () => {
    ownedAsset();
    const rs = await Promise.allSettled(Array.from({ length: 10 }, () => svc.remove('asset', 'a1', ACTOR)));
    const ok = rs.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof svc.remove>>> => r.status === 'fulfilled');
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok.map((r) => r.value.removal.id)).size).toBe(1);
    expect(drive.callsTo('moveFile')).toHaveLength(1);
    expect([...store.ledger.values()].filter((r) => r.outcome === 'trash')).toHaveLength(1);
  });

  it('a missing subject is a clean 404', async () => {
    expect((await errOf(svc.remove('asset', 'nope', ACTOR))).status).toBe(404);
  });
});

describe('restore', () => {
  async function trashed() {
    ownedAsset();
    const r = await svc.remove('asset', 'a1', ACTOR);
    return r.removal.id;
  }

  it('moves the file back to its original location and reattaches the row', async () => {
    const id = await trashed();
    const rec = await svc.restore(id, { email: 'founder@rmg.test' });
    expect(rec.state).toBe('restored');
    expect(rec.restoredBy).toBe('founder@rmg.test');
    expect(rec.restoredAt).toBeInstanceOf(Date);
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.owned]);
    expect(store.subject('asset', 'a1').removalId).toBeNull();
  });

  it('is idempotent', async () => {
    const id = await trashed();
    await svc.restore(id, ACTOR);
    const again = await svc.restore(id, ACTOR);
    expect(again.state).toBe('restored');
    expect(drive.callsTo('moveFile')).toHaveLength(2); // one out, one back — the repeat did nothing
  });

  it('RESTORE COLLISION: a different file with the same name is already there => refused, nothing overwritten, still in trash', async () => {
    const id = await trashed();
    drive.addFile('squatter', 'voice.mp3', FOLDERS.owned);
    const e = await errOf(svc.restore(id, ACTOR));
    expect(e.status).toBe(409);
    expect(e.code).toBe('restore_collision');
    expect(e.extra.collidingIds).toEqual(['squatter']);
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.pending]);
    expect(drive.bytesOf('squatter')).toBe('bytes-of-squatter');
    expect((await store.get(id))!.state).toBe('pending_review');
  });

  it('collision + explicit rename: restored under a distinct name; the other file is untouched', async () => {
    const id = await trashed();
    drive.addFile('squatter', 'voice.mp3', FOLDERS.owned);
    const rec = await svc.restore(id, ACTOR, { onCollision: 'rename' });
    expect(rec.state).toBe('restored');
    expect(drive.files.get('file-a1')!.meta.name).toMatch(/^voice \(restored [a-z0-9-]+\)\.mp3$/);
    expect(drive.files.get('squatter')!.meta.name).toBe('voice.mp3');
  });

  it('refuses (and loses nothing) when the original folder no longer exists', async () => {
    const id = await trashed();
    drive.files.delete(FOLDERS.owned);
    const e = await errOf(svc.restore(id, ACTOR));
    expect(e.code).toBe('original_location_missing');
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.pending]);
  });

  it('reports permission drift but never changes permissions', async () => {
    const id = await trashed();
    drive.files.get('file-a1')!.perms = [{ id: 'p9', type: 'anyone', role: 'reader' }]; // someone shared it while in trash
    const before = JSON.stringify(drive.files.get('file-a1')!.perms);
    await svc.restore(id, ACTOR);
    const ev = (await store.events(id)).find((e) => e.toState === 'restored')!;
    expect((ev.detail as { permissionDrift: { added: string[] } }).permissionDrift.added).toHaveLength(1);
    expect(JSON.stringify(drive.files.get('file-a1')!.perms)).toBe(before);
    expect(drive.calls.some((c) => /permission/i.test(c.op) && c.op !== 'listPermissions')).toBe(false);
  });

  it('a detached reference is restored by reattaching: no provider call at all', async () => {
    drive.addFile('lib-1', 'logo.png', FOLDERS.library);
    store.addSubject({ type: 'asset', id: 'att', driveFileId: 'lib-1', origin: 'attached' });
    const r = await svc.remove('asset', 'att', ACTOR);
    drive.calls.length = 0;
    const rec = await svc.restore(r.removal.id, ACTOR);
    expect(rec.state).toBe('restored');
    expect(store.subject('asset', 'att').removalId).toBeNull();
    expect(drive.calls).toHaveLength(0);
  });

  it('CONCURRENT restore: exactly one performs the move', async () => {
    const id = await trashed();
    const rs = await Promise.allSettled(Array.from({ length: 6 }, () => svc.restore(id, ACTOR)));
    expect(rs.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    expect(drive.callsTo('moveFile')).toHaveLength(2); // one out (removal) + ONE back
    expect((await store.get(id))!.state).toBe('restored');
  });

  it('cannot restore a failed or blocked record', async () => {
    ownedAsset();
    drive.failMove = true;
    const e = await errOf(svc.remove('asset', 'a1', ACTOR));
    expect((await errOf(svc.restore(e.extra.removalId as string, ACTOR))).code).toBe('not_restorable');
  });
});

describe('review: Pending Review / Approved for Purge / Recovery Hold are LABELS — nothing is ever purged', () => {
  async function trashed() { ownedAsset(); return (await svc.remove('asset', 'a1', ACTOR)).removal.id; }

  it('moves the file between the three managed folders and follows the allowed edges only', async () => {
    const id = await trashed();
    expect((await svc.review(id, 'approved_for_purge', ACTOR, { founderAuthorized: true })).state).toBe('approved_for_purge');
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.approved]);
    expect((await svc.review(id, 'recovery_hold', ACTOR)).state).toBe('recovery_hold');
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.hold]);
    expect((await errOf(svc.review(id, 'approved_for_purge', ACTOR))).code).toBe('transition_not_allowed'); // hold -> approved is not an edge
    expect((await svc.review(id, 'pending_review', ACTOR)).state).toBe('pending_review');
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.pending]);
  });

  it('is idempotent and never changes bytes; an item in approved_for_purge is still fully restorable', async () => {
    const id = await trashed();
    await svc.review(id, 'approved_for_purge', ACTOR, { founderAuthorized: true });
    const n = drive.callsTo('moveFile').length;
    await svc.review(id, 'approved_for_purge', ACTOR, { founderAuthorized: true });
    expect(drive.callsTo('moveFile')).toHaveLength(n);
    expect((await svc.restore(id, ACTOR)).state).toBe('restored');
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.owned]);
  });

  it('only the Founder edges are marked as Founder decisions', () => {
    expect(REVIEW_EDGES.filter((e) => e.founder).map((e) => `${e.from}->${e.to}`).sort()).toEqual(['approved_for_purge->pending_review', 'pending_review->approved_for_purge']);
  });

  it('the service cannot PERFORM a purge: the only purge-named method RECORDS one and the Drive type has no way to delete', () => {
    const names = Object.getOwnPropertyNames(Object.getPrototypeOf(svc));
    expect(names.filter((n) => /purge|delete|destroy|expire|empty|clean/i.test(n))).toEqual(['acknowledgePurge']);
    // ...and acknowledgePurge only reads: proven behaviourally in purge.test.ts (no provider call except metadata/list).
  });

  it('a label move that failed mid-way converges on reconcile (the folder is the truth)', async () => {
    const id = await trashed();
    // a human drags it to Recovery Hold in Drive directly
    drive.files.get('file-a1')!.meta.parents = [FOLDERS.hold];
    const rep = await svc.reconcile();
    expect(rep.repaired).toEqual([expect.objectContaining({ removalId: id, from: 'pending_review', to: 'recovery_hold' })]);
  });
});

describe('inventory and recoverable storage reporting', () => {
  it('reports recoverable bytes by state, flags unknown sizes, and states that expiry/purge are off', async () => {
    for (const [i, size] of [[1, 1000], [2, 2500], [3, null]] as const) {
      drive.addFile(`f${i}`, `n${i}.mp3`, FOLDERS.owned, { sizeBytes: size });
      store.addSubject({ type: 'asset', id: `a${i}`, driveFileId: `f${i}`, origin: 'generated' });
      await svc.remove('asset', `a${i}`, ACTOR);
    }
    const id2 = [...store.ledger.values()].find((r) => r.subjectId === 'a2')!.id;
    await svc.review(id2, 'approved_for_purge', ACTOR, { founderAuthorized: true });
    const u = await svc.usage();
    expect(u.recoverable).toEqual({ items: 3, bytes: 3500, itemsWithUnknownSize: 1 });
    expect(u.byState.pending_review).toMatchObject({ count: 2, totalBytes: 1000 });
    expect(u.approvedForPurge).toEqual({ items: 1, bytes: 2500 });
    expect(u.automaticExpiration).toBe('disabled');
    expect(u.permanentPurge).toBe('manual-founder-only');
  });

  it('inventory lists records and filters by state', async () => {
    ownedAsset();
    await svc.remove('asset', 'a1', ACTOR);
    expect((await svc.inventory({ states: ['pending_review'] })).items).toHaveLength(1);
    expect((await svc.inventory({ states: ['recovery_hold'] })).items).toHaveLength(0);
  });

  it('detail returns the record with its full event history', async () => {
    ownedAsset();
    const r = await svc.remove('asset', 'a1', ACTOR);
    const d = await svc.detail(r.removal.id);
    expect(d.events.length).toBe(3);
    expect((await errOf(svc.detail('nope'))).status).toBe(404);
  });
});

describe('reconcile never moves or deletes anything', () => {
  it('only reads the provider, and completes an unfinished detach tombstone', async () => {
    drive.addFile('lib', 'l.png', FOLDERS.library);
    const subj = store.addSubject({ type: 'asset', id: 'att', driveFileId: 'lib', origin: 'attached' });
    // crash between the ledger write and the tombstone: a 'detached' record whose subject is not tombstoned
    await store.claim({ id: 'rm-x', subject: subj, outcome: 'detach', state: 'detached', reason: 'r', reasonCode: 'external_reference', actor: 'a', dependents: [] });
    const before = drive.calls.length;
    const rep = await svc.reconcile();
    expect(rep.repaired.some((r) => r.removalId === 'rm-x')).toBe(true);
    expect(store.subject('asset', 'att').removalId).toBe('rm-x');
    expect(drive.calls.slice(before).every((c) => c.op === 'getFileMetadata')).toBe(true);
    expect(drive.callsTo('moveFile')).toHaveLength(0);
  });

  it('a file that vanished from trash is reported as unresolved, not guessed at', async () => {
    ownedAsset();
    const r = await svc.remove('asset', 'a1', ACTOR);
    drive.files.delete('file-a1');
    const rep = await svc.reconcile();
    expect(rep.unresolved).toEqual([expect.objectContaining({ removalId: r.removal.id, why: expect.stringMatching(/missing/) })]);
  });
});

describe('storage verification is read-only', () => {
  it('not configured: describes what WOULD be provisioned and creates nothing', async () => {
    setup(makeConfig({ trash: null }));
    const rep = await svc.storageCheck();
    expect(rep.configured).toBe(false);
    expect(rep.wouldProvision.join('\n')).toMatch(/01_PENDING_REVIEW[\s\S]*02_APPROVED_FOR_PURGE[\s\S]*03_RECOVERY_HOLD/);
    expect(drive.calls).toHaveLength(0);
  });

  it('configured: checks existence, writability and that the three folders sit under the root', async () => {
    const ok = await svc.storageCheck();
    expect(ok.ok).toBe(true);
    drive.files.get(FOLDERS.hold)!.meta.capabilities.canAddChildren = false;
    expect((await svc.storageCheck()).ok).toBe(false);
    drive.files.get(FOLDERS.hold)!.meta.capabilities.canAddChildren = true;
    drive.files.get(FOLDERS.hold)!.meta.parents = ['elsewhere'];
    expect((await svc.storageCheck()).ok).toBe(false);
    expect(drive.callsTo('moveFile')).toHaveLength(0);
    expect(drive.callsTo('updateFile')).toHaveLength(0);
  });
});

describe('protection gate for attaching authoritative originals', () => {
  it('verified only when the Drive client cannot delete AND the ledger is reachable', async () => {
    expect((await svc.protectionStatus(drive)).verified).toBe(true);
    expect((await svc.protectionStatus({ ...drive, deleteFile: async () => undefined })).verified).toBe(false);
    store.failUsage = true;
    const s = await svc.protectionStatus(drive);
    expect(s.verified).toBe(false);
    expect(s.checks.ledgerReachable).toBe(false);
  });
});
