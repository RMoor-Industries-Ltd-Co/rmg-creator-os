import { describe, it, expect, beforeEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { registerRemovalRoutes } from '../../src/removal/routes.js';
import { RemovalService } from '../../src/removal/service.js';
import { signStepUpCookie, STEP_UP_COOKIE } from '../../src/stepup.js';
import { isPublicRoute } from '../../src/auth.js';
import { isWorkerRoute } from '../../src/workerAuth.js';
import { FakeDrive, FOLDERS, MemoryStore, makeConfig } from './fakes.js';

const STEP_SECRET = 'step-secret-for-tests';
const NOW_MS = Date.parse('2026-12-11T12:00:00Z');
const founders = new Map([['rahm@rmasters.group', 'rahm@business']]);

let app: FastifyInstance;
let drive: FakeDrive;
let store: MemoryStore;

beforeEach(async () => {
  drive = new FakeDrive();
  store = new MemoryStore();
  drive.addFile('file-a1', 'voice.mp3', FOLDERS.owned);
  store.addSubject({ type: 'asset', id: 'a1', driveFileId: 'file-a1', origin: 'generated' });
  const service = new RemovalService({ store, drive, config: makeConfig(), newId: (() => { let i = 0; return () => `rm-${++i}`; })() });
  app = Fastify();
  await app.register(cookie);
  registerRemovalRoutes(app, {
    service,
    // Stand-in for the real session guard: a header carries the already-validated email.
    sessionEmail: (req) => (req.headers['x-test-user'] as string | undefined) || undefined,
    founderPrincipals: founders,
    stepUp: { secret: STEP_SECRET, maxAgeSeconds: 900, configured: true },
    now: () => NOW_MS
  });
  await app.ready();
});

const as = (email?: string, extra: Record<string, string> = {}) => ({ ...(email ? { 'x-test-user': email } : {}), ...extra });
const freshStepUp = (email: string, authTimeSec = NOW_MS / 1000 - 60) => `${STEP_UP_COOKIE}=${signStepUpCookie({ email, stepUpId: 'su-1', authTime: authTimeSec }, STEP_SECRET)}`;

describe('DELETE /assets/:id and /videos/:id are now recoverable removal', () => {
  it('returns the familiar ok shape PLUS what actually happened — and never deletes the Drive file', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/assets/a1', headers: as('editor@rmg.test'), payload: { reason: 'dupe' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, outcome: 'trash', state: 'pending_review', recoverable: true, idempotent: false });
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.pending]);
    expect(drive.calls.some((c) => /delet/i.test(c.op))).toBe(false);
    expect([...store.ledger.values()][0]!.reason).toBe('dupe');
  });

  it('accepts a reason on the query string (DELETE clients often cannot send a body)', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/assets/a1?reason=wrong%20take', headers: as('editor@rmg.test') });
    expect(res.statusCode).toBe(200);
    expect([...store.ledger.values()][0]!.reason).toBe('wrong take');
  });

  it('is idempotent over HTTP', async () => {
    const a = await app.inject({ method: 'DELETE', url: '/assets/a1', headers: as('editor@rmg.test') });
    const b = await app.inject({ method: 'DELETE', url: '/assets/a1', headers: as('editor@rmg.test') });
    expect(b.json()).toMatchObject({ ok: true, removalId: a.json().removalId, idempotent: true });
  });

  it('requires a session (401) and unknown ids are 404', async () => {
    expect((await app.inject({ method: 'DELETE', url: '/assets/a1' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: '/assets/nope', headers: as('editor@rmg.test') })).statusCode).toBe(404);
    expect(drive.callsTo('moveFile')).toHaveLength(0);
  });

  it('a provider failure is an HTTP error with the removal id, never ok:true', async () => {
    drive.failMove = true;
    const res = await app.inject({ method: 'DELETE', url: '/assets/a1', headers: as('editor@rmg.test') });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ code: 'move_failed', removalId: expect.any(String) });
    expect(res.json().ok).toBeUndefined();
  });

  it('a blocked removal is a 409 listing the dependents', async () => {
    store.addSubject({ type: 'asset', id: 'p', driveFileId: 'file-a1', origin: 'generated' }, { blocking: [{ kind: 'character', id: 'c1' }] });
    const res = await app.inject({ method: 'DELETE', url: '/assets/p', headers: as('editor@rmg.test') });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'active_dependency', dependents: [{ kind: 'character', id: 'c1' }] });
  });

  it('internal errors never leak internals', async () => {
    store.failUsage = true;
    const res = await app.inject({ method: 'GET', url: '/admin/trash/usage', headers: as('editor@rmg.test') });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toMatch(/db down|stack|Error:/);
  });
});

describe('admin: inventory, usage, restore', () => {
  beforeEach(async () => { await app.inject({ method: 'DELETE', url: '/assets/a1', headers: as('editor@rmg.test') }); });

  it('inventory, detail, usage and storage-check are available to allow-listed humans only', async () => {
    for (const url of ['/admin/trash', '/admin/trash/usage', '/admin/trash/storage-check', '/admin/trash/rm-1']) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url, headers: as('editor@rmg.test') })).statusCode).toBe(200);
    }
    const usage = (await app.inject({ method: 'GET', url: '/admin/trash/usage', headers: as('editor@rmg.test') })).json();
    expect(usage).toMatchObject({ recoverable: { items: 1, bytes: 4096 }, automaticExpiration: 'disabled', permanentPurge: 'manual-founder-only' });
  });

  it('restore works, is audited with the restoring actor, and refuses collisions with 409', async () => {
    drive.addFile('squatter', 'voice.mp3', FOLDERS.owned);
    const clash = await app.inject({ method: 'POST', url: '/admin/trash/rm-1/restore', headers: as('editor@rmg.test'), payload: {} });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().code).toBe('restore_collision');
    const ok = await app.inject({ method: 'POST', url: '/admin/trash/rm-1/restore', headers: as('editor@rmg.test'), payload: { onCollision: 'rename' } });
    expect(ok.json()).toMatchObject({ ok: true, state: 'restored' });
    expect((await store.get('rm-1'))!.restoredBy).toBe('editor@rmg.test');
  });

  it('reconcile is available and reports', async () => {
    expect((await app.inject({ method: 'POST', url: '/admin/trash/reconcile', headers: as('editor@rmg.test') })).json()).toHaveProperty('examined');
  });
});

describe('Founder-only: marking an item "approved for purge" (still only a label)', () => {
  beforeEach(async () => { await app.inject({ method: 'DELETE', url: '/assets/a1', headers: as('editor@rmg.test') }); });
  const approve = (email: string | undefined, cookieHdr?: string) =>
    app.inject({ method: 'POST', url: '/admin/trash/rm-1/approve-for-purge', headers: as(email, cookieHdr ? { cookie: cookieHdr } : {}) });

  it('401 with no session, 403 founder_required for an ordinary editor (even with a perfect step-up cookie)', async () => {
    expect((await approve(undefined)).statusCode).toBe(401);
    const r = await approve('editor@rmg.test', freshStepUp('editor@rmg.test'));
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe('founder_required');
    expect((await store.get('rm-1'))!.state).toBe('pending_review');
  });

  it('403 step_up_required for the Founder without — or with a stale/forged — step-up', async () => {
    expect((await approve('rahm@rmasters.group')).json().code).toBe('step_up_required');
    expect((await approve('rahm@rmasters.group', freshStepUp('rahm@rmasters.group', NOW_MS / 1000 - 4000))).json().code).toBe('step_up_required');
    expect((await approve('rahm@rmasters.group', `${STEP_UP_COOKIE}=${signStepUpCookie({ email: 'rahm@rmasters.group', stepUpId: 'x', authTime: NOW_MS / 1000 }, 'WRONG-SECRET')}`)).json().code).toBe('step_up_required');
    expect((await approve('rahm@rmasters.group', freshStepUp('someone-else@x.test'))).json().code).toBe('step_up_required'); // cookie for a different session
    expect((await store.get('rm-1'))!.state).toBe('pending_review');
  });

  it('the Founder with a fresh step-up moves it to Approved for Purge — and NOTHING is purged', async () => {
    const r = await approve('rahm@rmasters.group', freshStepUp('rahm@rmasters.group'));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, state: 'approved_for_purge', purged: false });
    expect(drive.parentsOf('file-a1')).toEqual([FOLDERS.approved]);
    expect(drive.files.has('file-a1')).toBe(true);
    expect(drive.calls.some((c) => /delet|purg/i.test(c.op))).toBe(false);
  });

  it('hold / release are available to ordinary humans; revoking an approval is Founder-only', async () => {
    await approve('rahm@rmasters.group', freshStepUp('rahm@rmasters.group'));
    const revokeByEditor = await app.inject({ method: 'POST', url: '/admin/trash/rm-1/revoke-approval', headers: as('editor@rmg.test', { cookie: freshStepUp('editor@rmg.test') }) });
    expect(revokeByEditor.statusCode).toBe(403);
    const hold = await app.inject({ method: 'POST', url: '/admin/trash/rm-1/hold', headers: as('editor@rmg.test') });
    expect(hold.json().state).toBe('recovery_hold');
    const rel = await app.inject({ method: 'POST', url: '/admin/trash/rm-1/release', headers: as('editor@rmg.test') });
    expect(rel.json().state).toBe('pending_review');
  });
});

describe('Founder-only: acknowledging a purge a human already performed (records; never deletes)', () => {
  const FOUNDER = 'rahm@rmasters.group';
  beforeEach(async () => {
    await app.inject({ method: 'DELETE', url: '/assets/a1', headers: as('editor@rmg.test') });
    await app.inject({ method: 'POST', url: '/admin/trash/rm-1/approve-for-purge', headers: as(FOUNDER, { cookie: freshStepUp(FOUNDER) }) });
  });
  const ack = (email: string | undefined, body: unknown, cookieHdr?: string, id = 'rm-1') =>
    app.inject({ method: 'POST', url: `/admin/trash/${id}/acknowledge-purge`, headers: as(email, cookieHdr ? { cookie: cookieHdr } : {}), payload: body as object });

  it('401 without a session; 403 founder_required for an editor even with a perfect step-up', async () => {
    drive.purgeManually('file-a1');
    expect((await ack(undefined, { reason: 'x' })).statusCode).toBe(401);
    const r = await ack('editor@rmg.test', { reason: 'x' }, freshStepUp('editor@rmg.test'));
    expect([r.statusCode, r.json().code]).toEqual([403, 'founder_required']);
    expect(store.acks.size).toBe(0);
  });

  it('403 step_up_required for the Founder without / with stale / forged / foreign step-up', async () => {
    drive.purgeManually('file-a1');
    const bad = [undefined, freshStepUp(FOUNDER, NOW_MS / 1000 - 4000), `${STEP_UP_COOKIE}=${signStepUpCookie({ email: FOUNDER, stepUpId: 'x', authTime: NOW_MS / 1000 }, 'WRONG')}`, freshStepUp('someone@x.test')];
    for (const c of bad) expect((await ack(FOUNDER, { reason: 'x' }, c)).json().code).toBe('step_up_required');
    expect(store.acks.size).toBe(0);
    expect((await store.get('rm-1'))!.state).toBe('approved_for_purge');
  });

  it('records the acknowledgement once the file is verifiably gone — and says the SYSTEM deleted nothing', async () => {
    drive.purgeManually('file-a1');
    const r = await ack(FOUNDER, { reason: 'freeing space', reclaimedBytes: 4096, reference: 'ticket-91' }, freshStepUp(FOUNDER));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, removalId: 'rm-1', state: 'purge_acknowledged', idempotent: false, systemDeleted: false });
    expect(drive.calls.some((c) => /delet|purg|trash|remove/i.test(c.op))).toBe(false);
    const again = await ack(FOUNDER, { reason: 'retry' }, freshStepUp(FOUNDER));
    expect(again.json()).toMatchObject({ ok: true, idempotent: true, acknowledgedAt: r.json().acknowledgedAt });
  });

  it('409 file_still_present when the file still exists (a false acknowledgement); 409 purge_not_approved when not approved; 400 without a reason', async () => {
    const present = await ack(FOUNDER, { reason: 'x' }, freshStepUp(FOUNDER));
    expect([present.statusCode, present.json().code]).toEqual([409, 'file_still_present']);
    expect(drive.files.has('file-a1')).toBe(true); // refusing did not touch it
    drive.purgeManually('file-a1');
    expect((await ack(FOUNDER, {}, freshStepUp(FOUNDER))).statusCode).toBe(400);
    expect((await ack(FOUNDER, { reason: 'x' }, freshStepUp(FOUNDER), 'rm-404')).statusCode).toBe(404);
    expect(store.acks.size).toBe(0);
  });

  it('GET /admin/trash/reclaimed lists acknowledgements for any signed-in human (read-only)', async () => {
    drive.purgeManually('file-a1');
    await ack(FOUNDER, { reason: 'x', reclaimedBytes: 77 }, freshStepUp(FOUNDER));
    const r = await app.inject({ method: 'GET', url: '/admin/trash/reclaimed', headers: as('editor@rmg.test') });
    expect(r.statusCode).toBe(200);
    expect(r.json().acknowledgements).toEqual([expect.objectContaining({ removalId: 'rm-1', reclaimedBytesReported: 77, actor: FOUNDER })]);
    expect((await app.inject({ method: 'GET', url: '/admin/trash/reclaimed' })).statusCode).toBe(401);
  });
});

describe('browser CSRF defence on state-changing removal routes', () => {
  const FOUNDER = 'rahm@rmasters.group';
  it('a foreign Origin, an opaque Origin or Sec-Fetch-Site: cross-site is refused BEFORE authorization — even with a perfect session and step-up', async () => {
    for (const h of [{ origin: 'https://evil.example' }, { origin: 'https://sibling.rmasters.group' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }]) {
      const r = await app.inject({ method: 'DELETE', url: '/assets/a1', headers: as('editor@rmg.test', { host: 'rmg-creator-os.rmasters.group', ...h }) });
      expect([r.statusCode, r.json().code]).toEqual([403, 'origin_not_allowed']);
    }
    expect((await store.get('rm-1'))).toBeNull(); // nothing happened
    expect(drive.callsTo('moveFile')).toHaveLength(0);
  });
  it('same-origin browser requests and header-less (non-browser) clients are allowed; reads are never blocked', async () => {
    const ok = await app.inject({ method: 'DELETE', url: '/assets/a1', headers: as('editor@rmg.test', { host: 'rmg-creator-os.rmasters.group', origin: 'https://rmg-creator-os.rmasters.group', 'sec-fetch-site': 'same-origin' }) });
    expect(ok.statusCode).toBe(200);
    const read = await app.inject({ method: 'GET', url: '/admin/trash', headers: as('editor@rmg.test', { origin: 'https://evil.example' }) });
    expect(read.statusCode).toBe(200);
  });
  it('X-Forwarded-Host cannot make a foreign Origin look same-origin (only Host counts)', async () => {
    const r = await app.inject({ method: 'DELETE', url: '/assets/a1', headers: as('editor@rmg.test', { host: 'rmg-creator-os.rmasters.group', origin: 'https://evil.rmasters.group', 'x-forwarded-host': 'evil.rmasters.group' }) });
    expect([r.statusCode, r.json().code]).toEqual([403, 'origin_not_allowed']);
  });
  it('a malformed inventory cursor is a 400, not a 500', async () => {
    expect((await app.inject({ method: 'GET', url: '/admin/trash?cursor=bad%7Cx', headers: as('editor@rmg.test') })).statusCode).toBe(400);
  });
  it('Founder actions are covered too', async () => {
    await app.inject({ method: 'DELETE', url: '/assets/a1', headers: as('editor@rmg.test') });
    const r = await app.inject({ method: 'POST', url: '/admin/trash/rm-1/approve-for-purge', headers: as(FOUNDER, { cookie: freshStepUp(FOUNDER), origin: 'https://evil.example' }) });
    expect([r.statusCode, r.json().code]).toEqual([403, 'origin_not_allowed']);
    expect((await store.get('rm-1'))!.state).toBe('pending_review');
  });
  it('an editor cannot withdraw a Founder approval through /release, and a malformed state filter is not a 500', async () => {
    await app.inject({ method: 'DELETE', url: '/assets/a1', headers: as('editor@rmg.test') });
    await app.inject({ method: 'POST', url: '/admin/trash/rm-1/approve-for-purge', headers: as(FOUNDER, { cookie: freshStepUp(FOUNDER) }) });
    const rel = await app.inject({ method: 'POST', url: '/admin/trash/rm-1/release', headers: as('editor@rmg.test') });
    expect([rel.statusCode, rel.json().code]).toEqual([403, 'founder_required']);
    expect((await store.get('rm-1'))!.state).toBe('approved_for_purge');
    expect((await app.inject({ method: 'GET', url: '/admin/trash?state=a&state=b&limit=abc', headers: as('editor@rmg.test') })).statusCode).toBe(200);
  });
});

describe('there is NO route that deletes, purges or expires anything', () => {
  it.each([
    ['DELETE', '/admin/trash/rm-1'],
    ['DELETE', '/admin/trash'],
    ['POST', '/admin/trash/rm-1/purge'],
    ['POST', '/admin/trash/rm-1/delete'],
    ['POST', '/admin/trash/purge'],
    ['POST', '/admin/trash/empty'],
    ['POST', '/admin/trash/expire'],
    ['PUT', '/admin/trash/rm-1']
  ])('%s %s => 404', async (method, url) => {
    const res = await app.inject({ method: method as 'POST', url, headers: as('rahm@rmasters.group', { cookie: freshStepUp('rahm@rmasters.group') }) });
    expect(res.statusCode).toBe(404);
  });

  it('the removal routes are session-guarded: not public, and not machine/worker routes (no agent path)', () => {
    for (const [m, u] of [['DELETE', '/assets/x'], ['DELETE', '/videos/x'], ['GET', '/admin/trash'], ['POST', '/admin/trash/x/restore'], ['POST', '/admin/trash/x/approve-for-purge'], ['POST', '/admin/trash/x/acknowledge-purge'], ['GET', '/admin/trash/reclaimed'], ['POST', '/admin/trash/reconcile']] as const) {
      expect(isPublicRoute(m, u)).toBe(false);
      expect(isWorkerRoute(m, u)).toBe(false);
    }
  });
});
