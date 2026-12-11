import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Structural guard (issue #91): permanent deletion must not be expressible by the application. These are source-level
// assertions so a future change that reintroduces a destructive path fails CI instead of surfacing in production.
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const walk = (dir: string, out: string[] = []): string[] => {
  for (const f of readdirSync(dir)) {
    if (['node_modules', 'dist', '.git', 'drizzle', 'test', 'e2e'].includes(f)) continue;
    const p = join(dir, f);
    statSync(p).isDirectory() ? walk(p, out) : /\.(ts|tsx)$/.test(f) && out.push(p);
  }
  return out;
};
const src = [...walk(join(ROOT, 'apps')), ...walk(join(ROOT, 'packages'))];
const read = (p: string) => readFileSync(p, 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('no destructive provider or database path exists in application source', () => {
  it('nothing calls or defines deleteFile — the Drive client has no way to delete', () => {
    const hits = src.filter((p) => /\bdeleteFile\b/.test(strip(read(p)))).map((p) => relative(ROOT, p));
    // The single permitted mention is the protection self-check, which asserts the client has NO such method.
    expect(hits).toEqual(['apps/gateway/src/removal/service.ts']);
    const uses = [...strip(read(join(ROOT, 'apps/gateway/src/removal/service.ts'))).matchAll(/.*\bdeleteFile\b.*/g)].map((m) => m[0]!.trim());
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatch(/typeof .*deleteFile.* !== 'function'/);
  });

  it('the Drive client issues no DELETE request and never touches the provider trash or permanent-delete endpoints', () => {
    const drive = strip(read(join(ROOT, 'packages/integrations/src/drive.ts')));
    expect(drive).not.toMatch(/method:\s*['"]DELETE['"]/i);
    expect(drive).not.toMatch(/trashed\s*[:=]\s*true|emptyTrash|permanentlyDelete|files\/trash/i);
  });

  it('removal code never deletes ledger/event/subject rows', () => {
    for (const f of ['packages/db/src/removal.ts', 'apps/gateway/src/removal/service.ts', 'apps/gateway/src/removal/routes.ts']) {
      expect(strip(read(join(ROOT, f)))).not.toMatch(/\.delete\(|\bDELETE\s+FROM\b|\btruncate\b/i);
    }
  });

  it('no app route deletes a Drive file: the only DELETE routes for assets/videos are the recoverable ones', () => {
    const server = strip(read(join(ROOT, 'apps/gateway/src/server.ts')));
    expect(server).not.toMatch(/app\.delete<[^>]*>\(\s*['"]\/(assets|videos)/);
    const routes = strip(read(join(ROOT, 'apps/gateway/src/removal/routes.ts')));
    expect([...routes.matchAll(/app\.(delete|post|put|patch)<[^>]*>\(\s*['"]([^'"]+)['"]/g)].map((m) => `${m[1]} ${m[2]}`).filter((s) => /^delete/.test(s)).sort()).toEqual(['delete /assets/:id', 'delete /videos/:id']);
  });

  it('there is no scheduler, timer or job that could expire or purge trash automatically', () => {
    const removalDir = walk(join(ROOT, 'apps/gateway/src/removal')).concat(join(ROOT, 'packages/db/src/removal.ts'));
    for (const p of removalDir) expect(strip(read(p))).not.toMatch(/setInterval|setTimeout|node-cron|cron\.schedule|expiresAt|expire_at|retention|ttl/i);
  });

  it('the removal service is typed against a Drive subset that excludes upload/download/delete', () => {
    const s = read(join(ROOT, 'apps/gateway/src/removal/service.ts'));
    expect(s).toMatch(/Pick<DriveClient, 'getFileMetadata' \| 'listPermissions' \| 'moveFile' \| 'listFolder' \| 'updateFile'>/);
  });

  it('purge acknowledgement only READS the provider: the service has no move/update/delete call inside it', () => {
    const svc = strip(read(join(ROOT, 'apps/gateway/src/removal/service.ts')));
    const body = svc.slice(svc.indexOf('async acknowledgePurge('), svc.indexOf('async reclaimedList('));
    expect(body.length).toBeGreaterThan(500);
    expect(body).not.toMatch(/\.(moveFile|updateFile|deleteFile|trashFile|createFile|uploadFile)\b/);
    expect([...body.matchAll(/this\.drive\.(\w+)/g)].map((m) => m[1]).sort()).toEqual(['getFileMetadata', 'getFileMetadata', 'listFolder']);
  });

  it('the migration forbids deleting, truncating or editing the audit evidence', () => {
    const m = read(join(ROOT, 'packages/db/drizzle/0025_recoverable_removal.sql'));
    for (const t of ['removal_ledger_no_delete', 'removal_events_no_change', 'removal_ledger_no_truncate', 'removal_events_no_truncate', 'removal_purge_acks_no_change', 'removal_purge_acks_no_truncate']) expect(m).toContain(t);
    expect(m.replace(/--.*$/gm, '')).not.toMatch(/'purged'|'deleted'|'expired'/); // comments may mention them; the schema must not
  });
});

describe('tombstoned rows can never be used as render inputs', () => {
  it('every by-id asset/video lookup in the gateway excludes tombstoned rows', () => {
    const files = walk(join(ROOT, 'apps/gateway/src')).filter((p) => p.endsWith('.ts') && !p.includes('/removal/'));
    const bad: string[] = [];
    for (const f of files) {
      const src = strip(read(f));
      for (const m of src.matchAll(/\.from\(tables\.(assets|videos)\)\s*\.where\(\s*eq\(/g)) bad.push(`${f.replace(ROOT, '')}: ${src.slice(m.index!, m.index! + 90).replace(/\s+/g, ' ')}`);
    }
    expect(bad).toEqual([]);
  });
});
