import { describe, it, expect, vi, afterEach } from 'vitest';
import { createDriveClient } from '../src/drive.js';

// A truncated folder listing would blind the restore-collision check and the purge-absence check.
afterEach(() => vi.unstubAllGlobals());

const isTokenCall = (url: string) => new URL(String(url)).hostname === 'oauth2.googleapis.com';

const stub = (pages: Array<{ files: Array<{ id: string; name: string; mimeType: string }>; nextPageToken?: string }>) => {
  const urls: string[] = [];
  let i = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (isTokenCall(url)) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 });
    urls.push(String(url));
    const page = pages[Math.min(i++, pages.length - 1)]!;
    return new Response(JSON.stringify(page), { status: 200 });
  }));
  return urls;
};
const client = () => createDriveClient({ clientId: 'c', clientSecret: 's', refreshToken: 'r' } as never);
const f = (n: number) => ({ id: `id${n}`, name: `n${n}`, mimeType: 'audio/mpeg' });

describe('listFolder pagination', () => {
  it('follows nextPageToken and returns EVERYTHING', async () => {
    const urls = stub([{ files: [f(1), f(2)], nextPageToken: 'p2' }, { files: [f(3)], nextPageToken: 'p3' }, { files: [f(4)] }]);
    const out = await client().listFolder('folder');
    expect(out.map((x) => x.id)).toEqual(['id1', 'id2', 'id3', 'id4']);
    expect(urls[1]).toContain('pageToken=p2');
    expect(urls[2]).toContain('pageToken=p3');
  });
  it('refuses to return a silently truncated listing for an endless folder', async () => {
    stub([{ files: [f(1)], nextPageToken: 'again' }]);
    await expect(client().listFolder('folder')).rejects.toThrow(/too many entries/);
  });
  it('a failed page fails the whole listing (never a partial result)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => isTokenCall(url) ? new Response(JSON.stringify({ access_token: 't', expires_in: 3600 })) : new Response('x', { status: 503 })));
    await expect(client().listFolder('folder')).rejects.toThrow(/503/);
  });
});
