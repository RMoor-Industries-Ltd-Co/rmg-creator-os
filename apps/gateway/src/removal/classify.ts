import type { Dependent, DependentSet, RemovalSubject } from '@rmg-creator-os/db';
import type { DriveFileMeta } from '@rmg-creator-os/integrations';
import type { RemovalConfig } from './config.js';

/**
 * Pure decision: what should "remove this from the production" mean for THIS subject?
 *
 * Bytes are moved to managed trash only when the app can POSITIVELY show it created the file, in a folder it
 * owns, with nothing else depending on it. Every doubt resolves toward DETACH (drop the reference, leave the
 * bytes exactly where they are) or BLOCK (refuse). There is no branch that destroys anything.
 */

export type DetachCode =
  | 'external_reference' // attached from outside: an authoritative original, never ours to move
  | 'ownership_unverified' // legacy row (no recorded origin) or the file is not in a folder this app owns
  | 'protected_location' // lives in a protected folder (library, prompts, ...)
  | 'shared_file' // another live row/production references the same file
  | 'file_missing' // nothing to move
  | 'no_file' // the row has no Drive file at all
  | 'trash_not_configured'; // managed trash is not provisioned: never fall back to anything destructive

export type BlockCode = 'active_dependency' | 'approved_video';

export type Plan =
  | { kind: 'trash'; reasonCode: 'production_owned'; dependents: Dependent[]; meta: DriveFileMeta }
  | { kind: 'detach'; reasonCode: DetachCode; dependents: Dependent[] }
  | { kind: 'blocked'; reasonCode: BlockCode; dependents: Dependent[] };

export async function planRemoval(
  subject: RemovalSubject,
  deps: DependentSet,
  cfg: RemovalConfig,
  getMeta: (fileId: string) => Promise<DriveFileMeta | null>
): Promise<Plan> {
  const all = [...deps.blocking, ...deps.sharing];

  // 1. Refuse: removing it would break something else, or it is a delivered editorial artifact.
  if (subject.approved) return { kind: 'blocked', reasonCode: 'approved_video', dependents: all };
  if (deps.blocking.length > 0) return { kind: 'blocked', reasonCode: 'active_dependency', dependents: all };

  // 2. Detach only: never touch the bytes.
  if (subject.origin === 'attached') return { kind: 'detach', reasonCode: 'external_reference', dependents: all };
  if (subject.origin !== 'uploaded' && subject.origin !== 'generated') return { kind: 'detach', reasonCode: 'ownership_unverified', dependents: all };
  if (!subject.driveFileId) return { kind: 'detach', reasonCode: 'no_file', dependents: all };
  if (deps.sharing.length > 0) return { kind: 'detach', reasonCode: 'shared_file', dependents: all };
  if (!cfg.trash) return { kind: 'detach', reasonCode: 'trash_not_configured', dependents: all };

  const meta = await getMeta(subject.driveFileId);
  if (!meta) return { kind: 'detach', reasonCode: 'file_missing', dependents: all };
  if (meta.parents.length === 0 || meta.providerTrashed) return { kind: 'detach', reasonCode: 'ownership_unverified', dependents: all };
  if (meta.parents.some((p) => cfg.protectedFolderIds.has(p))) return { kind: 'detach', reasonCode: 'protected_location', dependents: all };
  if (!meta.parents.every((p) => cfg.ownedFolderIds.has(p))) return { kind: 'detach', reasonCode: 'ownership_unverified', dependents: all };

  // 3. Positively production-owned, unshared, undepended-on, in an owned folder, with managed trash ready.
  return { kind: 'trash', reasonCode: 'production_owned', dependents: all, meta };
}
