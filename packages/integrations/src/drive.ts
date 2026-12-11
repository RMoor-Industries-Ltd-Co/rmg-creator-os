// Minimal Google Drive uploader using an OAuth refresh token (reuses the rclone
// Drive credentials). Enough to download a URL and upload it into a folder.

export interface DriveConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface DriveUploadResult {
  fileId: string;
  webViewLink?: string;
}

export interface DriveDownload {
  bytes: Buffer;
  mimeType: string;
}

export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType: string;
  /** Drive reports size as a string and omits it for native Google documents. */
  sizeBytes: number | null;
  md5Checksum: string | null;
  parents: string[];
  /** True when the PROVIDER's own expiring trash holds it — we never use that mechanism and treat it as an anomaly. */
  providerTrashed: boolean;
  ownerEmail: string | null;
  capabilities: { canEdit: boolean; canAddChildren: boolean; canMoveItemWithinDrive: boolean };
}

export interface DrivePermission {
  id: string;
  type: string;
  role: string;
  emailAddress?: string;
  domain?: string;
}

export interface DriveClient {
  uploadFromUrl(opts: {
    url: string;
    name: string;
    folderId: string;
    mimeType?: string;
  }): Promise<DriveUploadResult>;
  uploadBuffer(opts: {
    bytes: Buffer;
    name: string;
    folderId: string;
    mimeType?: string;
  }): Promise<DriveUploadResult>;
  download(fileId: string): Promise<DriveDownload>;
  // NOTE: there is deliberately NO deleteFile. Permanent deletion is a manual, Founder-authorized storage
  // decision (recoverable-removal policy, issue #91) and must not be expressible through this client.
  /** Read-only metadata; null when the file does not exist. Used to preflight removal and to verify a move. */
  getFileMetadata(fileId: string): Promise<DriveFileMeta | null>;
  /** Read-only permissions of a file (snapshotted before a move so a restore can be checked for drift). */
  listPermissions(fileId: string): Promise<DrivePermission[]>;
  /** Move = re-parent only (add one parent, remove others). Never uses the provider's expiring trash, never deletes. */
  moveFile(fileId: string, opts: { addParent: string; removeParents: string[] }): Promise<void>;
  listFolder(folderId: string): Promise<Array<{ id: string; name: string; mimeType: string; thumbnailLink?: string }>>;
  readText(fileId: string, mimeType: string): Promise<string>;
  createFolder(name: string, parentId: string): Promise<string>;
  updateFile(
    fileId: string,
    opts: { name?: string; description?: string; addParents?: string; removeParents?: string }
  ): Promise<{ fileId: string; webViewLink?: string }>;
}

export function createDriveClient(cfg: DriveConfig): DriveClient {
  let accessToken: string | null = null;
  let expiresAt = 0;

  async function getToken(): Promise<string> {
    if (accessToken && Date.now() < expiresAt - 60_000) return accessToken;
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        refresh_token: cfg.refreshToken,
        grant_type: 'refresh_token'
      })
    });
    if (!res.ok) throw new Error(`Drive token refresh failed (${res.status})`);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    accessToken = j.access_token;
    expiresAt = Date.now() + j.expires_in * 1000;
    return accessToken;
  }

  async function uploadBytes(
    bytes: Buffer,
    name: string,
    folderId: string,
    contentType: string
  ): Promise<DriveUploadResult> {
    const token = await getToken();
    const boundary = `rmgdrive${bytes.length.toString(36)}xyz`;
    const metadata = JSON.stringify({ name, parents: [folderId] });
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
          `--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--`)
    ]);
    const up = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink&supportsAllDrives=true',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/related; boundary=${boundary}`
        },
        body
      }
    );
    if (!up.ok) throw new Error(`Drive upload failed (${up.status}): ${await up.text()}`);
    const r = (await up.json()) as { id: string; webViewLink?: string };
    return { fileId: r.id, webViewLink: r.webViewLink };
  }

  return {
    async uploadFromUrl({ url, name, folderId, mimeType }) {
      const dl = await fetch(url);
      if (!dl.ok) throw new Error(`source download failed (${dl.status})`);
      const bytes = Buffer.from(await dl.arrayBuffer());
      const contentType = mimeType ?? dl.headers.get('content-type') ?? 'application/octet-stream';
      return uploadBytes(bytes, name, folderId, contentType);
    },

    async uploadBuffer({ bytes, name, folderId, mimeType }) {
      return uploadBytes(bytes, name, folderId, mimeType ?? 'application/octet-stream');
    },

    async download(fileId) {
      const token = await getToken();
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&supportsAllDrives=true`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) throw new Error(`Drive download failed (${res.status})`);
      return {
        bytes: Buffer.from(await res.arrayBuffer()),
        mimeType: res.headers.get('content-type') ?? 'application/octet-stream'
      };
    },

    async getFileMetadata(fileId) {
      const token = await getToken();
      const fields = 'id,name,mimeType,size,md5Checksum,parents,trashed,owners(emailAddress),capabilities(canEdit,canAddChildren,canMoveItemWithinDrive)';
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${encodeURIComponent(fields)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Drive metadata failed (${res.status})`);
      const r = (await res.json()) as {
        id: string; name: string; mimeType: string; size?: string; md5Checksum?: string; parents?: string[]; trashed?: boolean;
        owners?: Array<{ emailAddress?: string }>;
        capabilities?: { canEdit?: boolean; canAddChildren?: boolean; canMoveItemWithinDrive?: boolean };
      };
      return {
        id: r.id,
        name: r.name,
        mimeType: r.mimeType,
        sizeBytes: r.size !== undefined && !Number.isNaN(Number(r.size)) ? Number(r.size) : null,
        md5Checksum: r.md5Checksum ?? null,
        parents: r.parents ?? [],
        providerTrashed: r.trashed === true,
        ownerEmail: r.owners?.[0]?.emailAddress ?? null,
        capabilities: {
          canEdit: r.capabilities?.canEdit === true,
          canAddChildren: r.capabilities?.canAddChildren === true,
          canMoveItemWithinDrive: r.capabilities?.canMoveItemWithinDrive === true
        }
      };
    },

    async listPermissions(fileId) {
      const token = await getToken();
      const fields = 'permissions(id,type,role,emailAddress,domain)';
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?supportsAllDrives=true&fields=${encodeURIComponent(fields)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) throw new Error(`Drive permissions failed (${res.status})`);
      const r = (await res.json()) as { permissions?: DrivePermission[] };
      return (r.permissions ?? []).map((p) => ({ id: p.id, type: p.type, role: p.role, emailAddress: p.emailAddress, domain: p.domain }));
    },

    async moveFile(fileId, opts) {
      // A re-parent is a metadata PATCH: the bytes, the file id and its explicit permissions are untouched.
      const token = await getToken();
      const params = new URLSearchParams({ supportsAllDrives: 'true', fields: 'id,parents', addParents: opts.addParent });
      if (opts.removeParents.length) params.set('removeParents', opts.removeParents.join(','));
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: '{}'
      });
      if (!res.ok) throw new Error(`Drive move failed (${res.status})`);
    },

    async listFolder(folderId) {
      const token = await getToken();
      const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
      // Follow nextPageToken: a truncated listing would make the restore-collision check and the purge-absence check blind.
      const out: Array<{ id: string; name: string; mimeType: string; thumbnailLink?: string }> = [];
      let pageToken = '';
      for (let page = 0; page < 50; page++) {
        const res = await fetch(
          `https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,thumbnailLink)&supportsAllDrives=true&includeItemsFromAllDrives=true&pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (!res.ok) throw new Error(`Drive list failed (${res.status})`);
        const j = (await res.json()) as { nextPageToken?: string; files?: Array<{ id: string; name: string; mimeType: string; thumbnailLink?: string }> };
        out.push(...(j.files ?? []));
        if (!j.nextPageToken) return out;
        pageToken = j.nextPageToken;
      }
      throw new Error('Drive list failed (folder has too many entries to list safely)'); // never return a silently truncated listing
    },

    async readText(fileId, mimeType) {
      const token = await getToken();
      // Google Docs must be exported; plain files download directly.
      const url =
        mimeType === 'application/vnd.google-apps.document'
          ? `https://www.googleapis.com/drive/v3/files/${fileId}/export?mimeType=text/plain&supportsAllDrives=true`
          : `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&supportsAllDrives=true`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`Drive read failed (${res.status})`);
      return (await res.text()).replace(/^﻿/, '').trim();
    },

    async createFolder(name, parentId) {
      const token = await getToken();
      const res = await fetch('https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parentId] })
      });
      if (!res.ok) throw new Error(`Drive folder create failed (${res.status})`);
      return ((await res.json()) as { id: string }).id;
    },

    async updateFile(fileId, opts) {
      const token = await getToken();
      const params = new URLSearchParams({ supportsAllDrives: 'true', fields: 'id,webViewLink' });
      if (opts.addParents) params.set('addParents', opts.addParents);
      if (opts.removeParents) params.set('removeParents', opts.removeParents);
      const body: Record<string, string> = {};
      if (opts.name) body.name = opts.name;
      if (opts.description !== undefined) body.description = opts.description;
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?${params}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error(`Drive update failed (${res.status})`);
      const r = (await res.json()) as { id: string; webViewLink?: string };
      return { fileId: r.id, webViewLink: r.webViewLink };
    }
  };
}
