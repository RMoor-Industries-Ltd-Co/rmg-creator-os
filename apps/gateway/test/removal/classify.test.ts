import { describe, it, expect } from 'vitest';
import { planRemoval } from '../../src/removal/classify.js';
import { FOLDERS, makeConfig } from './fakes.js';
import type { DriveFileMeta } from '@rmg-creator-os/integrations';
import type { RemovalSubject } from '@rmg-creator-os/db';

const subj = (o: Partial<RemovalSubject> = {}): RemovalSubject => ({ type: 'asset', id: 'a', productionId: 'p', driveFileId: 'f', fileName: 'x', mimeType: 'audio/mpeg', origin: 'generated', approved: false, removalId: null, snapshot: {}, ...o });
const meta = (parents: string[], o: Partial<DriveFileMeta> = {}): DriveFileMeta => ({ id: 'f', name: 'x', mimeType: 'audio/mpeg', sizeBytes: 1, md5Checksum: 'm', parents, providerTrashed: false, ownerEmail: null, capabilities: { canEdit: true, canAddChildren: false, canMoveItemWithinDrive: true }, ...o });
const none = { blocking: [], sharing: [] };
const cfg = makeConfig();
const plan = (s: RemovalSubject, d = none, m: DriveFileMeta | null = meta([FOLDERS.owned]), c = cfg) => planRemoval(s, d, c, async () => m);

describe('planRemoval — bytes move only on positive proof of ownership', () => {
  it('trash ONLY when generated/uploaded + owned folder + unshared + no dependents + trash configured', async () => {
    for (const origin of ['generated', 'uploaded'] as const) expect((await plan(subj({ origin }))).kind).toBe('trash');
  });

  it.each([
    ['attached', { origin: 'attached' as const }, 'external_reference'],
    ['legacy null origin', { origin: null }, 'ownership_unverified'],
    ['no drive file', { driveFileId: null }, 'no_file']
  ])('detach: %s', async (_n, over, code) => {
    const p = await plan(subj(over));
    expect(p).toMatchObject({ kind: 'detach', reasonCode: code });
  });

  it('detach: shared file, trash not configured, file missing, provider-trashed anomaly, no parents', async () => {
    expect(await plan(subj(), { blocking: [], sharing: [{ kind: 'asset', id: 'o' }] })).toMatchObject({ kind: 'detach', reasonCode: 'shared_file' });
    expect(await plan(subj(), none, meta([FOLDERS.owned]), makeConfig({ trash: null }))).toMatchObject({ kind: 'detach', reasonCode: 'trash_not_configured' });
    expect(await plan(subj(), none, null)).toMatchObject({ kind: 'detach', reasonCode: 'file_missing' });
    expect(await plan(subj(), none, meta([FOLDERS.owned], { providerTrashed: true }))).toMatchObject({ kind: 'detach', reasonCode: 'ownership_unverified' });
    expect(await plan(subj(), none, meta([]))).toMatchObject({ kind: 'detach', reasonCode: 'ownership_unverified' });
  });

  it('detach: protected folder wins even when the same folder is also listed as owned', async () => {
    const both = makeConfig({ ownedFolderIds: new Set([FOLDERS.library]) });
    expect(await plan(subj(), none, meta([FOLDERS.library]), both)).toMatchObject({ kind: 'detach', reasonCode: 'protected_location' });
  });

  it('detach: ANY parent outside the owned set (a file in two folders is not ours to move)', async () => {
    expect(await plan(subj(), none, meta([FOLDERS.owned, 'fld-elsewhere']))).toMatchObject({ kind: 'detach', reasonCode: 'ownership_unverified' });
  });

  it('blocked: approved video and row-level dependents, which take precedence over everything', async () => {
    expect(await plan(subj({ type: 'video', approved: true }))).toMatchObject({ kind: 'blocked', reasonCode: 'approved_video' });
    expect(await plan(subj({ origin: 'attached' }), { blocking: [{ kind: 'character', id: 'c' }], sharing: [] })).toMatchObject({ kind: 'blocked', reasonCode: 'active_dependency' });
  });

  it('does not even ask the provider when the answer is already decided', async () => {
    let asked = 0;
    const get = async () => { asked++; return meta([FOLDERS.owned]); };
    await planRemoval(subj({ origin: 'attached' }), none, cfg, get);
    await planRemoval(subj(), { blocking: [{ kind: 'character', id: 'c' }], sharing: [] }, cfg, get);
    await planRemoval(subj(), { blocking: [], sharing: [{ kind: 'asset', id: 'o' }] }, cfg, get);
    expect(asked).toBe(0);
  });

  it('there is no outcome other than trash | detach | blocked (nothing destructive can be planned)', async () => {
    const kinds = new Set<string>();
    for (const o of [null, 'attached', 'uploaded', 'generated'] as const) for (const m of [null, meta([FOLDERS.owned]), meta([FOLDERS.library])]) kinds.add((await plan(subj({ origin: o }), none, m)).kind);
    expect([...kinds].sort()).toEqual(['detach', 'trash']);
  });
});
