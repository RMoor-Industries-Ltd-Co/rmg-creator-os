// Recoverable-removal configuration (issue #91). Folder ids come from the environment, never from code.
//
//   GDRIVE_TRASH_FOLDER_ID            root of the managed trash (optional; used to cross-check the three below)
//   GDRIVE_TRASH_PENDING_FOLDER_ID    "Pending Review"      } all three are required for bytes to be moved;
//   GDRIVE_TRASH_APPROVED_FOLDER_ID   "Approved for Purge"  } with any missing, removal degrades to DETACH-ONLY
//   GDRIVE_TRASH_HOLD_FOLDER_ID       "Recovery Hold"       } (the file stays exactly where it is)
//   GDRIVE_OWNED_FOLDER_IDS           extra folders (comma list) where THIS app creates production files
//   GDRIVE_PROTECTED_FOLDER_IDS       extra folders (comma list) whose files are never moved
//
// "Owned" folders are the existing per-kind output folders this app already uploads into. A file is moved only if
// ALL its parents are owned folders; anything else (library, prompts, a folder we do not know) is detach-only.

export interface TrashFolders {
  rootId: string | null;
  pendingId: string;
  approvedId: string;
  holdId: string;
}

export interface RemovalConfig {
  trash: TrashFolders | null;
  ownedFolderIds: ReadonlySet<string>;
  protectedFolderIds: ReadonlySet<string>;
  /** Transient states older than this are candidates for reconciliation. */
  stuckAfterSeconds: number;
  /** Misconfigurations found at load (each one makes removal MORE conservative, never less). Logged at startup. */
  problems?: string[];
}

const csv = (v: string | undefined): string[] => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const one = (v: string | undefined): string | null => {
  const t = (v ?? '').trim();
  return t ? t : null;
};

export function loadRemovalConfig(env: Record<string, string | undefined>): RemovalConfig {
  const pending = one(env.GDRIVE_TRASH_PENDING_FOLDER_ID);
  const approved = one(env.GDRIVE_TRASH_APPROVED_FOLDER_ID);
  const hold = one(env.GDRIVE_TRASH_HOLD_FOLDER_ID);
  const owned = new Set<string>(
    // The shared B-roll LIBRARY folder (GDRIVE_BROLL_FOLDER_ID) is deliberately NOT owned by default: library clips are
    // referenced by id from other productions, so they are detach-only unless an operator adds the folder to
    // GDRIVE_OWNED_FOLDER_IDS on purpose.
    [env.GDRIVE_VIDEO_FOLDER_ID, env.GDRIVE_AUDIO_FOLDER_ID, env.GDRIVE_IMAGE_FOLDER_ID]
      .map(one)
      .filter((x): x is string => x !== null)
      .concat(csv(env.GDRIVE_OWNED_FOLDER_IDS))
  );
  const prot = new Set<string>(
    [env.GDRIVE_LIBRARY_FOLDER_ID, env.GDRIVE_PROMPTS_FOLDER_ID, env.GDRIVE_PERSONA_PROMPTS_FOLDER_ID, env.GDRIVE_SCRIPTS_FOLDER_ID, env.GDRIVE_YOUTUBE_FOLDER_ID]
      .map(one)
      .filter((x): x is string => x !== null)
      .concat(csv(env.GDRIVE_PROTECTED_FOLDER_IDS))
  );
  // A folder that is both owned and protected is protected (never moved): protection always wins.
  for (const p of prot) owned.delete(p);
  const root = one(env.GDRIVE_TRASH_FOLDER_ID);
  const problems: string[] = [];
  let trash: TrashFolders | null = null;
  if (pending && approved && hold) {
    const ids = [pending, approved, hold];
    if (new Set(ids).size !== 3) problems.push('the three managed-trash folder ids are not distinct');
    // The trash folders must be disjoint from every folder removal treats as owned/protected/root, otherwise a "trashed"
    // file could be indistinguishable from a live one (or a protected file could look like trash).
    const overlap = [...ids, ...(root ? [root] : [])].filter((id) => owned.has(id) || prot.has(id));
    if (overlap.length) problems.push('a managed-trash folder id is also configured as an owned or protected folder');
    if (root && ids.includes(root)) problems.push('the trash root id equals one of the three label folders');
    if (!problems.length) trash = { rootId: root, pendingId: pending, approvedId: approved, holdId: hold };
  } else if (pending || approved || hold) {
    problems.push('managed trash is partially configured (all three label folders are required)');
  }
  return { trash, ownedFolderIds: owned, protectedFolderIds: prot, stuckAfterSeconds: 300, problems };
}
