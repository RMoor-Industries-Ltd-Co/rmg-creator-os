import { describe, it, expect, beforeEach } from 'vitest';
import { RemovalService, RemovalError } from '../../src/removal/service.js';
import { ACTOR, FakeDrive, FOLDERS, MemoryStore, makeConfig } from './fakes.js';
import { loadRemovalConfig } from '../../src/removal/config.js';

// Findings from the independent exact-head reviews: crash/timeout/race paths and the Founder-approval gate.
let drive: FakeDrive;
let store: MemoryStore;
let svc: RemovalService;
const FOUNDER = { email: 'founder@rmg.test', principal: 'rahm@business' };
beforeEach(() => {
  drive = new FakeDrive();
  store = new MemoryStore();
  svc = new RemovalService({ store, drive, config: makeConfig(), newId: (() => { let i = 0; return () => `rm-${++i}`; })() });
});
const errOf = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as RemovalError; } throw new Error('expected a RemovalError'); };
const owned = (id = 'a1', file = 'file-a1') => { drive.addFile(file, 'voice.mp3', FOLDERS.owned); return store.addSubject({ type: 'asset', id, driveFileId: file, origin: 'generated', fileName: 'voice.mp3' }); };
const approve = (rid: string) => svc.review(rid, 'approved_for_purge', FOUNDER, { founderAuthorized: true });

describe('a crash after the write-ahead claim never strands a subject (H1)', () => {
  it('a `requested` record (no provider call yet) is closed by reconcile and the subject can be removed again', async () => {
    const subj = owned();
    await store.claim({ id: 'rm-crash', subject: subj, outcome: 'trash', state: 'requested', reason: 'r', reasonCode: 'production_owned', actor: 'a', dependents: [] });
    const rep = await svc.reconcile();
    expect(rep.repaired).toEqual([expect.objectContaining({ removalId: 'rm-crash', from: 'requested', to: 'failed' })]);
    expect(drive.callsTo('moveFile')).toHaveLength(0);
    const again = await svc.remove('asset', 'a1', ACTOR);
    expect(again.idempotent).toBe(false);
    expect(again.removal.state).toBe('pending_review');
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.pending]);
  });
});

describe('an ambiguous move error is never recorded as "nothing happened" (H2)', () => {
  it('the provider MOVES the file then errors: the removal completes from the verified truth', async () => {
    owned();
    drive.throwAfterMove = true;
    const r = await svc.remove('asset', 'a1', ACTOR);
    expect(r.removal.state).toBe('pending_review');
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.pending]);
    expect(store.subject('asset', 'a1').removalId).toBe(r.removal.id);
  });

  it('moves, errors AND the read-back also fails: left in `moving` (never `failed`), and reconcile does not guess while Drive is unreadable', async () => {
    owned();
    drive.throwAfterMove = true;
    drive.afterMove = () => drive.failMetadataFor.add('file-a1');
    const e = await errOf(svc.remove('asset', 'a1', ACTOR));
    expect(e.code).toBe('move_unverified');
    const id = [...store.ledger.keys()][0]!;
    expect(store.ledger.get(id)!.state).toBe('moving');
    const during = await svc.reconcile(); // Drive still unreadable: report, touch nothing (M4)
    expect(store.ledger.get(id)!.state).toBe('moving');
    expect(during.unresolved).toEqual([expect.objectContaining({ removalId: id, kind: 'inconsistent' })]);
    drive.failMetadataFor.clear();
    await svc.reconcile(); // readable again: completes from the provider's truth
    expect(store.ledger.get(id)!.state).toBe('pending_review');
  });

  it('a move that fails WITHOUT moving is still a clean failure with the subject untouched', async () => {
    owned();
    drive.failMove = true;
    expect((await errOf(svc.remove('asset', 'a1', ACTOR))).code).toBe('move_failed');
    expect(store.subject('asset', 'a1').removalId).toBeNull();
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.owned]);
  });
});

describe('the Founder gate on purge approval cannot be bypassed (M1)', () => {
  async function trashed() { owned(); return (await svc.remove('asset', 'a1', ACTOR)).removal.id; }

  it('the service itself refuses a Founder label edge without Founder authorization — approve AND withdraw', async () => {
    const rid = await trashed();
    expect((await errOf(svc.review(rid, 'approved_for_purge', ACTOR))).code).toBe('founder_required');
    await approve(rid);
    expect((await errOf(svc.review(rid, 'pending_review', ACTOR))).code).toBe('founder_required'); // an editor cannot withdraw it via /release
    expect((await svc.review(rid, 'recovery_hold', ACTOR)).state).toBe('recovery_hold'); // holding is always allowed (it is the cautious direction)
  });

  it('RECONCILE NEVER PROMOTES: a file dragged into the approved folder does not become `approved_for_purge`, and cannot then be acknowledged', async () => {
    const rid = await trashed();
    drive.files.get('file-a1')!.meta.parents = [FOLDERS.approved]; // someone moves it by hand in the Drive UI
    const rep = await svc.reconcile();
    expect(store.ledger.get(rid)!.state).toBe('pending_review');
    expect(rep.unresolved).toEqual([expect.objectContaining({ removalId: rid, kind: 'inconsistent', why: expect.stringMatching(/not approved/) })]);
    drive.purgeManually('file-a1');
    expect((await errOf(svc.acknowledgePurge(rid, FOUNDER, { reason: 'x' }))).code).toBe('purge_not_approved');
  });

  it('an interrupted RESTORE found with its file in the approved folder reverts to its recorded prior state — never to the folder\'s label', async () => {
    owned();
    const rid = (await svc.remove('asset', 'a1', ACTOR)).removal.id;
    await store.transition(rid, ['pending_review'], { to: 'restoring' }, { actor: 'x', detail: { from: 'pending_review' } });
    drive.files.get('file-a1')!.meta.parents = [FOLDERS.approved];
    await svc.reconcile();
    expect(store.ledger.get(rid)!.state).toBe('pending_review');
  });

  it('a stuck `moving` record found in the approved folder is not promoted either', async () => {
    owned();
    drive.throwAfterMove = true;
    drive.afterMove = () => { drive.failMetadataFor.add('file-a1'); };
    await errOf(svc.remove('asset', 'a1', ACTOR));
    drive.failMetadataFor.clear();
    drive.files.get('file-a1')!.meta.parents = [FOLDERS.approved];
    await svc.reconcile();
    expect([...store.ledger.values()][0]!.state).toBe('moving');
  });

  it('moving toward caution is still followed: an approved item whose file sits in Pending Review is relabelled', async () => {
    const rid = await trashed();
    await approve(rid);
    drive.files.get('file-a1')!.meta.parents = [FOLDERS.pending];
    await svc.reconcile();
    expect(store.ledger.get(rid)!.state).toBe('pending_review');
  });
});

describe('label races and out-of-place files (M3)', () => {
  it('a lost compare-and-set is reported as a conflict, never as the label change that did not happen', async () => {
    owned();
    const rid = (await svc.remove('asset', 'a1', ACTOR)).removal.id;
    drive.afterMove = () => { void store.transition(rid, ['pending_review'], { to: 'recovery_hold' }, { actor: 'racer' }); };
    const e = await errOf(svc.review(rid, 'approved_for_purge', FOUNDER, { founderAuthorized: true }));
    expect([e.status, e.code]).toEqual([409, 'concurrent_change']);
    expect(store.ledger.get(rid)!.state).toBe('recovery_hold');
    // the loser's stray move into the approved folder is undone: the file follows the ledger, never the other way round
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.hold]);
  });

  it('a trashed file with two parents, or in the provider\'s own trash, is reported — not ignored', async () => {
    owned();
    const rid = (await svc.remove('asset', 'a1', ACTOR)).removal.id;
    drive.files.get('file-a1')!.meta.parents = [FOLDERS.hold, FOLDERS.approved];
    expect((await svc.reconcile()).unresolved).toEqual([expect.objectContaining({ removalId: rid, kind: 'inconsistent' })]);
    drive.files.get('file-a1')!.meta.parents = [FOLDERS.pending];
    drive.files.get('file-a1')!.meta.providerTrashed = true;
    expect((await svc.reconcile()).unresolved).toEqual([expect.objectContaining({ removalId: rid, why: expect.stringMatching(/provider/) })]);
  });
});

describe('a provider error is never read as "the file is gone" (M4)', () => {
  it('restore, review and storage-check report an outage instead of file_missing', async () => {
    owned();
    const rid = (await svc.remove('asset', 'a1', ACTOR)).removal.id;
    drive.failMetadataFor.add('file-a1');
    expect((await errOf(svc.restore(rid, ACTOR))).code).toBe('provider_unavailable');
    expect((await errOf(svc.review(rid, 'recovery_hold', ACTOR))).code).toBe('provider_unavailable');
    expect(store.ledger.get(rid)!.state).toBe('pending_review');
    drive.failMetadataFor.add(FOLDERS.pending);
    const chk = await svc.storageCheck();
    expect(chk.ok).toBe(false);
    expect((chk as { checks: Array<Record<string, unknown>> }).checks.find((c) => c.id === FOLDERS.pending)).toMatchObject({ exists: false, error: 'provider_unavailable' });
  });

  it('restore refuses a file that was moved out of trash by hand (it is not where the ledger says)', async () => {
    owned();
    const rid = (await svc.remove('asset', 'a1', ACTOR)).removal.id;
    drive.addFolder('elsewhere', 'elsewhere');
    drive.files.get('file-a1')!.meta.parents = ['elsewhere'];
    expect((await errOf(svc.restore(rid, ACTOR))).code).toBe('not_in_trash');
    expect(store.ledger.get(rid)!.state).toBe('pending_review');
  });
});

describe('an unfinished detach is completed by the retry (L1)', () => {
  it('claim written, tombstone failed: the next attempt finishes it instead of reporting success', async () => {
    drive.addFile('lib', 'l.png', FOLDERS.library);
    store.addSubject({ type: 'asset', id: 'att', driveFileId: 'lib', origin: 'attached' });
    store.failNextCommit = true;
    expect((await errOf(svc.remove('asset', 'att', ACTOR))).code).toBe('commit_failed');
    expect(store.subject('asset', 'att').removalId).toBeNull();
    const retry = await svc.remove('asset', 'att', ACTOR);
    expect(store.subject('asset', 'att').removalId).toBe(retry.removal.id);
    expect(drive.callsTo('moveFile')).toHaveLength(0);
  });
});

describe('an acknowledged purge is not reported as recoverable (nit)', () => {
  it('recoverable=false once purge_acknowledged', async () => {
    owned();
    const rid = (await svc.remove('asset', 'a1', ACTOR)).removal.id;
    await approve(rid);
    drive.purgeManually('file-a1');
    await svc.acknowledgePurge(rid, FOUNDER, { reason: 'cleanup' });
    expect((await svc.remove('asset', 'a1', ACTOR)).recoverable).toBe(false);
  });
});

describe('configuration cannot make trash indistinguishable from live storage', () => {
  const base = { GDRIVE_AUDIO_FOLDER_ID: 'aud', GDRIVE_TRASH_PENDING_FOLDER_ID: 'p', GDRIVE_TRASH_APPROVED_FOLDER_ID: 'a', GDRIVE_TRASH_HOLD_FOLDER_ID: 'h' };
  it('valid config enables trash', () => expect(loadRemovalConfig(base).trash).not.toBeNull());
  it.each([
    ['a trash folder is also an owned folder', { ...base, GDRIVE_TRASH_PENDING_FOLDER_ID: 'aud' }],
    ['a trash folder is also protected', { ...base, GDRIVE_PROTECTED_FOLDER_IDS: 'a' }],
    ['label folders are not distinct', { ...base, GDRIVE_TRASH_HOLD_FOLDER_ID: 'p' }],
    ['the root equals a label folder', { ...base, GDRIVE_TRASH_FOLDER_ID: 'h' }],
    ['partially configured', { GDRIVE_TRASH_PENDING_FOLDER_ID: 'p' }]
  ])('%s => detach-only with a recorded problem', (_n, env) => {
    const c = loadRemovalConfig(env);
    expect(c.trash).toBeNull();
    expect(c.problems!.length).toBeGreaterThan(0);
  });
  it('the shared B-roll LIBRARY folder is not an owned folder by default', () => {
    expect(loadRemovalConfig({ ...base, GDRIVE_BROLL_FOLDER_ID: 'broll' }).ownedFolderIds.has('broll')).toBe(false);
    expect(loadRemovalConfig({ ...base, GDRIVE_BROLL_FOLDER_ID: 'broll', GDRIVE_OWNED_FOLDER_IDS: 'broll' }).ownedFolderIds.has('broll')).toBe(true);
  });
});

describe('a racing reviewer cannot leave a file in the approved folder without approval (M3)', () => {
  it('two parents after a race: the unverified mover puts the file back where the ledger says', async () => {
    owned();
    const rid = (await svc.remove('asset', 'a1', ACTOR)).removal.id;
    // a stale mover adds the approved folder while the file ALSO sits in hold (ledger: recovery_hold)
    await store.transition(rid, ['pending_review'], { to: 'recovery_hold' }, { actor: 'racer' });
    drive.files.get('file-a1')!.meta.parents = [FOLDERS.hold, FOLDERS.approved];
    drive.moveIsSilentNoop = false;
    const r = await svc.review(rid, 'pending_review', ACTOR); // the move re-parents from ALL current parents
    expect(r.state).toBe('pending_review');
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.pending]);
  });
});

describe('an in-flight removal is never presented as done', () => {
  it('route-level: a retried DELETE on a record stuck in `moving` answers 409 removal_in_progress, ok:false', async () => {
    const { default: Fastify } = await import('fastify');
    const { default: cookie } = await import('@fastify/cookie');
    const { registerRemovalRoutes } = await import('../../src/removal/routes.js');
    owned();
    drive.throwAfterMove = true;
    drive.afterMove = () => drive.failMetadataFor.add('file-a1');
    await errOf(svc.remove('asset', 'a1', ACTOR));
    drive.failMetadataFor.clear(); // Drive readable again, but nobody has reconciled yet
    const app = Fastify();
    await app.register(cookie);
    registerRemovalRoutes(app, { service: svc, sessionEmail: () => 'editor@rmg.test', founderPrincipals: new Map(), stepUp: { secret: 's', maxAgeSeconds: 900, configured: true } });
    await app.ready();
    const r = await app.inject({ method: 'DELETE', url: '/assets/a1' });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ ok: false, pending: true, code: 'removal_in_progress', state: 'moving' });
  });
});

describe('realign never places a file into the approved folder (R1)', () => {
  it('a stale approved ledger read cannot pull a file into the approved folder', async () => {
    owned();
    const rid = (await svc.remove('asset', 'a1', ACTOR)).removal.id;
    await approve(rid); // ledger: approved_for_purge, file in the approved folder
    // the file has meanwhile been moved to pending (a revoke in flight); an unverified review now realigns
    drive.files.get('file-a1')!.meta.parents = [FOLDERS.pending];
    drive.noopNextMoves = 1; // the FIRST move answers OK but changes nothing => `unknown` => realign runs and its own move is real
    expect((await errOf(svc.review(rid, 'recovery_hold', ACTOR))).code).toBe('move_unverified');
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.pending]); // NOT pulled into the approved folder by the stale ledger
  });
});

describe('review never pulls a file out of a non-trash folder (security review)', () => {
  it('a file a human put back into the protected library is left alone by a hold request', async () => {
    owned();
    const rid = (await svc.remove('asset', 'a1', ACTOR)).removal.id;
    drive.files.get('file-a1')!.meta.parents = [FOLDERS.library];
    const moves = drive.callsTo('moveFile').length;
    expect((await errOf(svc.review(rid, 'recovery_hold', ACTOR))).code).toBe('not_in_trash');
    expect(drive.callsTo('moveFile')).toHaveLength(moves);
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.library]);
  });
});

describe('Codex review findings (final head 7df848b)', () => {
  it('P1: restore refuses a file that sits in the provider\'s OWN trash — it is never marked restored', async () => {
    owned();
    const rid = (await svc.remove('asset', 'a1', ACTOR)).removal.id;
    drive.files.get('file-a1')!.meta.providerTrashed = true;
    const e = await errOf(svc.restore(rid, ACTOR));
    expect([e.status, e.code]).toEqual([409, 'file_in_provider_trash']);
    expect(store.ledger.get(rid)!.state).toBe('pending_review');
    expect(store.subject('asset', 'a1').removalId).toBe(rid); // still tombstoned: the risk stays visible
    expect((await errOf(svc.review(rid, 'recovery_hold', ACTOR))).code).toBe('file_in_provider_trash');
  });

  it('P2: reconcile walks EVERY page — an oldest-record loss beyond the first 200 is still reported', async () => {
    for (let i = 1; i <= 205; i++) owned(`a${i}`, `file-${i}`);
    for (let i = 1; i <= 205; i++) await svc.remove('asset', `a${i}`, ACTOR);
    drive.purgeManually('file-1'); // the oldest record's file vanishes
    const rep = await svc.reconcile();
    expect(rep.unresolved.filter((u) => u.kind === 'unexpected_missing')).toHaveLength(1);
  }, 30_000);

  it('P2: movement is gated on a READY layout — a label folder under the library, or a missing one, means nothing is claimed or moved', async () => {
    owned();
    drive.files.get(FOLDERS.pending)!.meta.parents = [FOLDERS.library]; // mis-provisioned: not under the trash root
    const e = await errOf(svc.remove('asset', 'a1', ACTOR));
    expect([e.status, e.code]).toEqual([409, 'trash_unavailable']);
    drive.files.get(FOLDERS.pending)!.meta.parents = [FOLDERS.root];
    drive.files.delete(FOLDERS.approved); // Approved for Purge does not exist
    expect((await errOf(svc.remove('asset', 'a1', ACTOR))).code).toBe('trash_unavailable');
    expect(drive.callsTo('moveFile')).toHaveLength(0);
    expect(store.ledger.size).toBe(0); // not even a write-ahead row
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.owned]);
  });
});

describe('approving requires a ready layout (security re-review)', () => {
  it('a label folder reparented away from the trash root blocks a Founder approval from moving a file into it', async () => {
    owned();
    const rid = (await svc.remove('asset', 'a1', ACTOR)).removal.id;
    drive.files.get(FOLDERS.approved)!.meta.parents = [FOLDERS.library];
    const moves = drive.callsTo('moveFile').length;
    expect((await errOf(svc.review(rid, 'approved_for_purge', FOUNDER, { founderAuthorized: true }))).code).toBe('trash_unavailable');
    expect(drive.callsTo('moveFile')).toHaveLength(moves);
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.pending]);
  });
});

describe('Codex review findings (head 5db6151)', () => {
  it('a record left in `moving` whose file then vanishes is an unexpected loss — never closed as a clean failure', async () => {
    owned();
    store.failNextCommit = true; // the provider move succeeded; the database commit failed
    await errOf(svc.remove('asset', 'a1', ACTOR));
    const id = [...store.ledger.keys()][0]!;
    drive.purgeManually('file-a1');
    const rep = await svc.reconcile();
    expect(store.ledger.get(id)!.state).toBe('moving'); // stays open
    expect(rep.repaired).toEqual([]);
    expect(rep.unresolved).toEqual([expect.objectContaining({ removalId: id, kind: 'unexpected_missing' })]);
  });

  it('restore cannot pull a file out of an arbitrary folder when trash configuration is unavailable', async () => {
    owned();
    const rid = (await svc.remove('asset', 'a1', ACTOR)).removal.id;
    drive.files.get('file-a1')!.meta.parents = [FOLDERS.library]; // moved out of trash by hand
    const noTrash = new RemovalService({ store, drive, config: makeConfig({ trash: null }), newId: () => 'x' });
    const moves = drive.callsTo('moveFile').length;
    expect((await errOf(noTrash.restore(rid, ACTOR))).code).toBe('trash_not_configured');
    expect(drive.callsTo('moveFile')).toHaveLength(moves);
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.library]);
    expect(store.ledger.get(rid)!.state).toBe('pending_review');
  });
});
