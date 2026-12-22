// One library, several computers. Immich's database (albums, people, what was uploaded) lives on the
// computer, so each time a drive is closed a copy is saved on the drive, and the next computer that
// opens the drive starts from it. This file decides which copy to use; stack.ts does the copying.
import type { Uploads } from './importer';
import type { PinRecord } from './store';

/** Folder inside the drive's Immich data. */
export const SAVE_DIR = 'photo-drives';
export const SAVE_FILE = `${SAVE_DIR}/library.sql.gz`;
export const SAVE_INFO = `${SAVE_DIR}/library.json`;

export interface SaveInfo {
  /** changes with every save; '' = opened, but never saved yet */
  saveId: string;
  savedAt: string | null;
  computer: string;
  /** number of photos and videos, to check a restore */
  assets: number;
  /** the computer that has the drive open now, or that did not close it properly */
  openBy: { id: string; name: string; since: string } | null;
  /** profile PINs (scrypt hashes) by user id, so a PIN also counts on the next computer */
  pins: Record<string, PinRecord>;
  /** the library's port, the same on every computer so that phones keep their address; see libraryPort */
  port?: LibraryPort;
  /** the folder whose photos are moved into a profile, see importer.ts */
  uploads?: Uploads | null;
}

/** `since` is when the computer that chose the port first used the drive: the oldest choice counts. */
export interface LibraryPort { port: number; since: string }

/** What this computer remembers about its own copy. */
export interface SyncState { saveId: string; clean: boolean }

/** The user's answer to a question: start from the drive's copy, or keep this computer's. */
export type Choice = 'drive' | 'local';

export type AskKind = 'CONFLICT' | 'NOT_CLOSED' | 'OLD_BACKUP';
export class AskError extends Error {
  code = 'ASK';
  constructor(public info: { kind: AskKind; computer?: string; when?: string | null }) { super('This drive needs an answer from you before it opens.'); }
}

export function parseInfo(text: string | null): SaveInfo | null {
  try {
    const i = JSON.parse(text || '');
    if (typeof i.saveId !== 'string') return null;
    return { savedAt: null, computer: '', assets: -1, openBy: null, ...i, pins: i.pins && typeof i.pins === 'object' ? i.pins : {} };
  } catch { return null; }
}

/** The port to use for a library: the one saved on the drive, unless this computer has known the drive for longer. */
export function libraryPort(own: { port: number; createdAt: string }, info: SaveInfo | null): LibraryPort {
  const p = info?.port;
  const valid = p && Number.isInteger(p.port) && p.port >= 1024 && p.port < 50_000 && typeof p.since === 'string';
  return valid && p.since <= own.createdAt ? p : { port: own.port, since: own.createdAt };
}

/** Date in the name of one of Immich's own backups, e.g. immich-db-backup-20261221T020000-v4.0.0-pg18.sql.gz */
export function backupDate(file: string): string | null {
  const m = /(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/.exec(file);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null;
}

/**
 * Where the library comes from: 'local' (this computer's database, or a new empty one),
 * 'save' (the copy on the drive) or 'backup' (Immich's daily backup, for drives that never had a save).
 * Throws AskError when going on by itself could lose something.
 */
export function decideSource(o: { hasDb: boolean; sync?: SyncState; info: SaveInfo | null; backup: string | null; hasPhotos?: boolean; me: string; choice?: Choice }): 'local' | 'save' | 'backup' {
  const saved = o.info?.saveId ? o.info : null;
  if (!saved) {
    if (!o.hasDb && !o.backup && o.hasPhotos) {
      throw new Error('This drive has photos, but no copy of its library to open them with. Update Photo Drives on the computer where you last used it, open the drive there and close it with Eject. Then open it here.');
    }
    if (o.hasDb || !o.backup) return 'local';
    if (!o.choice) throw new AskError({ kind: 'OLD_BACKUP', when: backupDate(o.backup) });
    return 'backup';
  }
  const same = o.hasDb && o.sync?.saveId === saved.saveId;
  if (o.hasDb && !same && !o.sync?.clean) { // both copies may have something the other one doesn't
    if (!o.choice) throw new AskError({ kind: 'CONFLICT', computer: saved.computer, when: saved.savedAt });
    return o.choice === 'local' ? 'local' : 'save';
  }
  if (saved.openBy && saved.openBy.id !== o.me && !o.choice) throw new AskError({ kind: 'NOT_CLOSED', computer: saved.openBy.name, when: saved.openBy.since });
  return same ? 'local' : 'save';
}
