import { api, type SaveFile } from './api.ts';

/**
 * The save folder on the player's own machine, opened by the browser with their leave (Chrome and
 * Edge can; others cannot, and send files by hand). The page reads the saves from it, and writes
 * a changed save back into it.
 */

type Dir = FileSystemDirectoryHandle & {
  entries(): AsyncIterable<[string, FileSystemHandle]>;
  queryPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>;
};
type Picker = (o: { id?: string; mode: 'readwrite' }) => Promise<Dir>;

export const canOpenFolder = (): boolean => typeof (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker === 'function';

const DB = 'grimsim';
const STORE = 'handles';
function store(): Promise<IDBDatabase> {
  return new Promise((done, fail) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => done(r.result);
    r.onerror = () => fail(r.error);
  });
}
/** The folder chosen before, when the browser kept it. It may need the player's leave again. */
export async function rememberedFolder(): Promise<Dir | undefined> {
  try {
    const db = await store();
    return await new Promise((done) => {
      const r = db.transaction(STORE).objectStore(STORE).get('save');
      r.onsuccess = () => done(r.result as Dir | undefined);
      r.onerror = () => done(undefined);
    });
  } catch {
    return undefined;
  }
}
async function remember(dir: Dir | undefined): Promise<void> {
  try {
    const db = await store();
    const s = db.transaction(STORE, 'readwrite').objectStore(STORE);
    if (dir) s.put(dir, 'save');
    else s.delete('save');
  } catch {
    // it is asked for again next time
  }
}
export const forgetFolder = () => remember(undefined);

/** Ask for the save folder. The one that holds `main` is wanted; one above it that holds `save` will do. */
export async function chooseFolder(): Promise<Dir> {
  let dir = await (window as unknown as { showDirectoryPicker: Picker }).showDirectoryPicker({ id: 'grimsim-save', mode: 'readwrite' });
  try {
    dir = (await dir.getDirectoryHandle('save')) as Dir;
  } catch {
    // it is the save folder itself
  }
  await remember(dir);
  return dir;
}
/** Whether the page may use the folder now; with `ask`, the browser asks the player (only on a click). */
export async function allowed(dir: Dir, ask: boolean): Promise<boolean> {
  if ((await dir.queryPermission?.({ mode: 'readwrite' })) === 'granted') return true;
  return ask ? (await dir.requestPermission?.({ mode: 'readwrite' })) === 'granted' : false;
}

async function hex(data: ArrayBuffer): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The save files in the folder, by the path the server knows them by. */
async function saveFiles(dir: Dir): Promise<Map<string, { in: FileSystemDirectoryHandle; name: string }>> {
  const out = new Map<string, { in: FileSystemDirectoryHandle; name: string }>();
  for (const group of ['main', 'user']) {
    let g: Dir;
    try {
      g = (await dir.getDirectoryHandle(group)) as Dir;
    } catch {
      continue;
    }
    for await (const [name, h] of g.entries()) {
      if (h.kind !== 'directory') continue;
      try {
        await (h as FileSystemDirectoryHandle).getFileHandle('player.gdc');
        out.set(`${group}/${name}/player.gdc`, { in: h as FileSystemDirectoryHandle, name: 'player.gdc' });
      } catch {
        // a folder without a character
      }
    }
  }
  for (const name of ['transfer.gst', 'transfer.gsh']) {
    try {
      await dir.getFileHandle(name);
      out.set(name, { in: dir, name });
    } catch {
      // no shared stash of that kind
    }
  }
  return out;
}

export interface SyncResult {
  sent: number;
  changed: number;
  /** Saves the server changed, written into the folder. */
  written: string[];
  waiting: SaveFile[];
  notes: string[];
}

/**
 * Send every save in the folder to the server, then write back the ones the server has changed.
 * `mayWrite` is asked once, before the first write: the game has to be closed.
 */
export async function syncFolder(dir: Dir, mayWrite: (files: SaveFile[]) => boolean): Promise<SyncResult> {
  const local = await saveFiles(dir);
  if (!local.size) throw new Error('No Grim Dawn saves in that folder. Choose the save folder: the one that holds "main" and "transfer.gst".');
  const out: SyncResult = { sent: 0, changed: 0, written: [], waiting: [], notes: [] };
  for (const [path, f] of local) {
    const data = await (await (await f.in.getFileHandle(f.name)).getFile()).arrayBuffer();
    try {
      const r = await api.sendSave(path, data);
      out.sent++;
      if (r.state === 'taken') out.changed++;
      out.notes.push(...r.notes);
    } catch (e) {
      // one save the server will not take does not hold up the others
      out.notes.push(`${path}: ${(e as Error).message}.`);
      local.delete(path);
    }
  }
  const pending = (await api.saveFiles()).files.filter((f) => f.pending);
  const here = pending.filter((f) => local.has(f.path));
  out.waiting = pending.filter((f) => !local.has(f.path));
  if (here.length && !mayWrite(here)) {
    out.waiting.push(...here);
    return out;
  }
  for (const f of here) {
    const at = local.get(f.path)!;
    const data = await api.getSave(f.path);
    const hash = await hex(data);
    // one copy of the file as it was is kept beside it
    const old = await (await (await at.in.getFileHandle(at.name)).getFile()).arrayBuffer();
    const keep = await (await at.in.getFileHandle(`${at.name}.before-grimsim`, { create: true })).createWritable();
    await keep.write(old);
    await keep.close();
    const w = await (await at.in.getFileHandle(at.name)).createWritable();
    await w.write(data);
    await w.close();
    await api.saveTaken(f.path, hash);
    out.written.push(f.path);
  }
  return out;
}

/** Send save files picked by hand (a whole folder from a folder picker): only the saves among them, by where they sit. */
export async function sendPicked(files: FileList): Promise<{ sent: number; notes: string[] }> {
  let sent = 0;
  const notes: string[] = [];
  for (const f of Array.from(files)) {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    const m = /(?:^|\/)((?:main|user)\/[^/]+\/player\.gdc|transfer\.gs[th])$/.exec(rel);
    if (!m) continue;
    try {
      const r = await api.sendSave(m[1], await f.arrayBuffer());
      sent++;
      notes.push(...r.notes);
    } catch (e) {
      notes.push(`${m[1]}: ${(e as Error).message}.`);
    }
  }
  if (!sent && !notes.length) throw new Error('No Grim Dawn saves among those files. Choose the save folder: the one that holds "main" and "transfer.gst".');
  return { sent, notes };
}
