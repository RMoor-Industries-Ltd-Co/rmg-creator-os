import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { RemovalService, RemovalError } from '../../src/removal/service.js';
import { ACTOR, FakeDrive, FOLDERS, MemoryStore, makeConfig } from './fakes.js';

// GAPP: manual purge acknowledgement. The mechanism RECORDS a completed human action. It must never perform the
// deletion itself, never act without a prior Founder approval, and never mistake an outage or an unexpected
// disappearance for an authorized purge.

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

/** Production-owned file -> managed trash -> Founder-approved for purge. */
async function approved(id = 'a1', file = 'file-a1') {
  drive.addFile(file, 'voice.mp3', FOLDERS.owned, { sizeBytes: 5000 });
  store.addSubject({ type: 'asset', id, driveFileId: file, origin: 'generated', fileName: 'voice.mp3' });
  const rid = (await svc.remove('asset', id, ACTOR)).removal.id;
  await svc.review(rid, 'approved_for_purge', FOUNDER, { founderAuthorized: true });
  return { rid, file };
}

// The acknowledgement path may read the provider and nothing else, ever.
afterEach(() => {
  expect(drive.calls.some((c) => /delet|trash|purg|remove|empty/i.test(c.op))).toBe(false);
});

describe('acknowledging a purge a human already performed', () => {
  it('records the human action after verifying the file is gone, with full metadata', async () => {
    const { rid, file } = await approved();
    drive.purgeManually(file); // the Founder deletes it BY HAND in the storage console
    const before = drive.calls.length;
    const r = await svc.acknowledgePurge(rid, FOUNDER, { reason: 'Quarterly storage cleanup', reclaimedBytes: 4096, reference: 'ticket-91' });
    expect(r.idempotent).toBe(false);
    expect(r.record.state).toBe('purge_acknowledged');
    expect(r.acknowledgement).toMatchObject({ removalId: rid, actor: FOUNDER.email, actorPrincipal: 'rahm@business', reason: 'Quarterly storage cleanup', reclaimedBytesReported: 4096, reference: 'ticket-91', driveFileId: file, fileName: 'voice.mp3', sizeBytesSnapshot: 5000 });
    expect(r.acknowledgement.absenceEvidence).toMatchObject({ fileLookup: 'not_found', storageFolderReachable: true, listedInFolder: false });
    // only READ calls were made
    expect(drive.calls.slice(before).every((c) => c.op === 'getFileMetadata' || c.op === 'listFolder')).toBe(true);
    expect(drive.callsTo('moveFile').length).toBe(2); // the remove + the approve label move — none added by the acknowledgement
  });

  it('the original ledger row, tombstone and event history are preserved, and the acknowledgement is an event', async () => {
    const { rid } = await approved();
    const events0 = store.eventLog.filter((e) => e.removalId === rid).length;
    drive.purgeManually('file-a1');
    await svc.acknowledgePurge(rid, FOUNDER, { reason: 'cleanup' });
    const events = store.eventLog.filter((e) => e.removalId === rid);
    expect(events.length).toBe(events0 + 1);
    expect(events.at(-1)).toMatchObject({ toState: 'purge_acknowledged' });
    expect(events.at(-1)!.detail).toMatchObject({ acknowledgedPurge: true, performedBy: 'human', systemDeleted: false });
    expect(store.ledger.get(rid)).toMatchObject({ driveFileId: 'file-a1', originalParentIds: [FOLDERS.owned] });
    expect(store.subject('asset', 'a1').removalId).toBe(rid); // tombstone untouched
  });

  it('the item can never be restored, reviewed, or removed again after acknowledgement (the subject stays claimed)', async () => {
    const { rid } = await approved();
    drive.purgeManually('file-a1');
    await svc.acknowledgePurge(rid, FOUNDER, { reason: 'cleanup' });
    expect((await errOf(svc.restore(rid, FOUNDER))).code).toMatch(/not_|transition/);
    expect((await errOf(svc.review(rid, 'pending_review', FOUNDER))).code).toMatch(/not_in_trash|transition_not_allowed/);
  });

  it('FALSE ACKNOWLEDGEMENT: the file is still present => refused, nothing recorded', async () => {
    const { rid } = await approved();
    const e = await errOf(svc.acknowledgePurge(rid, FOUNDER, { reason: 'I think I deleted it' }));
    expect([e.status, e.code]).toEqual([409, 'file_still_present']);
    expect(store.ledger.get(rid)!.state).toBe('approved_for_purge');
    expect(store.acks.size).toBe(0);
  });

  it('FALSE ACKNOWLEDGEMENT: the file is only in the provider\'s own trash => refused (not purged)', async () => {
    const { rid } = await approved();
    drive.files.get('file-a1')!.meta.providerTrashed = true;
    const e = await errOf(svc.acknowledgePurge(rid, FOUNDER, { reason: 'trashed it' }));
    expect(e.code).toBe('file_in_provider_trash');
    expect(store.acks.size).toBe(0);
  });

  it('a lookup ERROR is never treated as absence: 502, state unchanged', async () => {
    const { rid } = await approved();
    drive.purgeManually('file-a1');
    drive.failMetadataFor.add('file-a1');
    const e = await errOf(svc.acknowledgePurge(rid, FOUNDER, { reason: 'cleanup' }));
    expect([e.status, e.code]).toEqual([502, 'absence_not_verified']);
    expect(store.ledger.get(rid)!.state).toBe('approved_for_purge');
    drive.failMetadataFor.clear();
    drive.failListFolder = true;
    expect((await errOf(svc.acknowledgePurge(rid, FOUNDER, { reason: 'cleanup' }))).code).toBe('absence_not_verified');
    expect(store.acks.size).toBe(0);
  });

  it('lost access to the storage cannot masquerade as absence: unreachable approved folder => 503', async () => {
    const { rid } = await approved();
    drive.purgeManually('file-a1');
    drive.files.delete(FOLDERS.approved); // the folder itself answers "not found" (e.g. credential lost)
    const e = await errOf(svc.acknowledgePurge(rid, FOUNDER, { reason: 'cleanup' }));
    expect([e.status, e.code]).toEqual([503, 'storage_unavailable']);
    expect(store.acks.size).toBe(0);
  });

  it('a stale listing that still shows the file is refused', async () => {
    const { rid } = await approved();
    drive.purgeManually('file-a1');
    drive.listOverride = [{ id: 'file-a1', name: 'voice.mp3', mimeType: 'audio/mpeg' }];
    expect((await errOf(svc.acknowledgePurge(rid, FOUNDER, { reason: 'cleanup' }))).code).toBe('file_still_present');
  });

  it('requires a real reason and sane reclaimed bytes', async () => {
    const { rid } = await approved();
    drive.purgeManually('file-a1');
    expect((await errOf(svc.acknowledgePurge(rid, FOUNDER, { reason: '   ' }))).code).toBe('reason_required');
    expect((await errOf(svc.acknowledgePurge(rid, FOUNDER, {}))).code).toBe('reason_required');
    for (const bad of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
      expect((await errOf(svc.acknowledgePurge(rid, FOUNDER, { reason: 'x', reclaimedBytes: bad }))).code).toBe('invalid_reclaimed_bytes');
    }
    expect(store.acks.size).toBe(0);
  });

  it('unknown id is a clean 404', async () => {
    expect((await errOf(svc.acknowledgePurge('nope', FOUNDER, { reason: 'x' }))).status).toBe(404);
  });
});

describe('only an item the Founder approved can be acknowledged — unexpected disappearance stays unresolved', () => {
  it.each([['pending_review'], ['recovery_hold']] as const)('a file that vanished from %s is NOT acknowledgeable and stays unexpected_missing', async (label) => {
    drive.addFile('f', 'x.mp3', FOLDERS.owned);
    store.addSubject({ type: 'asset', id: 'a', driveFileId: 'f', origin: 'generated' });
    const rid = (await svc.remove('asset', 'a', ACTOR)).removal.id;
    if (label === 'recovery_hold') await svc.review(rid, 'recovery_hold', FOUNDER);
    drive.purgeManually('f');
    const e = await errOf(svc.acknowledgePurge(rid, FOUNDER, { reason: 'it was me, I swear' }));
    expect([e.status, e.code]).toEqual([409, 'purge_not_approved']);
    const rep = await svc.reconcile();
    expect(rep.unresolved).toEqual([expect.objectContaining({ removalId: rid, kind: 'unexpected_missing' })]);
    expect(store.ledger.get(rid)!.state).toBe(label);
  });

  it('a file missing from approved_for_purge is reported as AWAITING acknowledgement (not alarming, not auto-resolved)', async () => {
    const { rid } = await approved();
    drive.purgeManually('file-a1');
    const rep = await svc.reconcile();
    expect(rep.unresolved).toEqual([expect.objectContaining({ removalId: rid, kind: 'awaiting_purge_acknowledgement' })]);
    expect(store.ledger.get(rid)!.state).toBe('approved_for_purge'); // reconcile never acknowledges on anyone's behalf
    expect(store.acks.size).toBe(0);
  });

  it('after acknowledgement the item no longer shows as unresolved', async () => {
    const { rid } = await approved();
    drive.purgeManually('file-a1');
    await svc.acknowledgePurge(rid, FOUNDER, { reason: 'cleanup' });
    expect((await svc.reconcile()).unresolved).toEqual([]);
  });

  it('an item that was never approved (detached / failed / restored) cannot be acknowledged', async () => {
    drive.addFile('lib', 'l.png', FOLDERS.library);
    store.addSubject({ type: 'asset', id: 'att', driveFileId: 'lib', origin: 'attached' });
    const detached = (await svc.remove('asset', 'att', ACTOR)).removal.id;
    expect((await errOf(svc.acknowledgePurge(detached, FOUNDER, { reason: 'x' }))).code).toBe('purge_not_approved');
  });
});

describe('retries and concurrency', () => {
  it('a retry returns the ORIGINAL acknowledgement (actor, time, reason) and writes nothing new', async () => {
    const { rid } = await approved();
    drive.purgeManually('file-a1');
    const first = await svc.acknowledgePurge(rid, FOUNDER, { reason: 'first reason', reclaimedBytes: 10 });
    const events = store.eventLog.length;
    const again = await svc.acknowledgePurge(rid, { email: 'other@rmg.test', principal: 'rahm@business' }, { reason: 'second reason', reclaimedBytes: 999 });
    expect(again.idempotent).toBe(true);
    expect(again.acknowledgement).toEqual(first.acknowledgement);
    expect(again.acknowledgement.reason).toBe('first reason');
    expect(store.eventLog.length).toBe(events);
    expect(store.acks.size).toBe(1);
  });

  it('CONCURRENT acknowledgements: exactly one is recorded, all answers agree', async () => {
    const { rid } = await approved();
    drive.purgeManually('file-a1');
    const out = await Promise.all(Array.from({ length: 10 }, (_, i) => svc.acknowledgePurge(rid, { email: `f${i}@rmg.test`, principal: 'rahm@business' }, { reason: `r${i}` })));
    expect(out.filter((o) => !o.idempotent)).toHaveLength(1);
    expect(new Set(out.map((o) => o.acknowledgement.id)).size).toBe(1);
    expect(new Set(out.map((o) => o.acknowledgement.reason)).size).toBe(1);
    expect(store.acks.size).toBe(1);
    expect(store.eventLog.filter((e) => e.removalId === rid && e.toState === 'purge_acknowledged')).toHaveLength(1);
  });

  it('DB failure while recording: 500 commit_failed, state unchanged, and a retry then succeeds', async () => {
    const { rid } = await approved();
    drive.purgeManually('file-a1');
    store.failNextAck = true;
    const e = await errOf(svc.acknowledgePurge(rid, FOUNDER, { reason: 'cleanup' }));
    expect(e.status).toBe(500);
    expect(store.ledger.get(rid)!.state).toBe('approved_for_purge');
    expect(store.acks.size).toBe(0);
    expect((await svc.acknowledgePurge(rid, FOUNDER, { reason: 'cleanup' })).idempotent).toBe(false);
  });
});

describe('reclamation reporting', () => {
  it('usage reports acknowledged reclamation (reported bytes win, snapshot otherwise) and lists the ledger', async () => {
    const a = await approved('a1', 'file-a1');
    const b = await approved('a2', 'file-a2');
    drive.purgeManually('file-a1'); drive.purgeManually('file-a2');
    await svc.acknowledgePurge(a.rid, FOUNDER, { reason: 'x', reclaimedBytes: 1234 });
    await svc.acknowledgePurge(b.rid, FOUNDER, { reason: 'y' }); // falls back to the 5000-byte snapshot
    const u = await svc.usage();
    expect(u.reclaimed).toMatchObject({ items: 2, bytes: 1234 + 5000, itemsWithUnknownSize: 0 });
    const list = await svc.reclaimedList(10);
    expect(list.map((x) => x.removalId).sort()).toEqual([a.rid, b.rid].sort());
    expect((await svc.detail(a.rid)).purgeAcknowledgement).toMatchObject({ reason: 'x' });
  });
});
