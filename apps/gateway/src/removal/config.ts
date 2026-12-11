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
    [env.GDRIVE_VIDEO_FOLDER_ID, env.GDRIVE_AUDIO_FOLDER_ID, env.GDRIVE_IMAGE_FOLDER_ID, env.GDRIVE_BROLL_FOLDER_ID]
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
  const trash =
    pending && approved && hold && new Set([pending, approved, hold]).size === 3
      ? { rootId: one(env.GDRIVE_TRASH_FOLDER_ID), pendingId: pending, approvedId: approved, holdId: hold }
      : null;
  return { trash, ownedFolderIds: owned, protectedFolderIds: prot, stuckAfterSeconds: 300 };
}
