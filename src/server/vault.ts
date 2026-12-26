import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { addItem, freeCells, removeItem, type Place, type SizeOf } from '../core/save/insert.ts';
import { parseCharacter, parseStash, type CharacterSpans, type ItemSpan } from '../core/save/parse.ts';
import type { SaveItem } from '../core/save/types.ts';
import { sameCopyKey } from '../core/seen.ts';

/**
 * On a server with accounts: the players' save files, the items they keep on the server, and
 * trades between them.
 *
 * A player's saves live on their own machine; the server holds a copy that the player's browser
 * or sync program sends. When the server changes its copy (an item taken out for storage, one put
 * in), the changed file waits to be taken back to the player's machine. Until it has been, every
 * change is remembered, and done again on whatever newer file the player sends.
 *
 * An item is in one place: in a save, or in one player's storage. Putting it in storage takes it
 * out of the save, and it can only be taken out of storage or traded once the player's machine
 * has the save without it.
 */

export class VaultError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const sha = (d: Buffer) => createHash('sha256').update(d).digest('hex');
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
export const MAX_SAVE = 8 * 1024 * 1024;
const MAX_FILES = 120;
const MAX_STORED = 2000;
const MAX_OPEN_TRADES = 40;
const KEEP_BACKUPS = 80;
/** Before the path in a stored item's `leaving`: the item is still in that save and could not be taken out of it. */
const STUCK = '!';

/** A save file's path below the save folder, or undefined when it is not one this keeps. */
export function savePath(p: unknown): string | undefined {
  if (typeof p !== 'string') return undefined;
  if (/^transfer\.gs[th]$/.test(p)) return p;
  const m = /^(main|user)\/([^/\\\x00-\x1f]{1,100})\/player\.gdc$/.exec(p);
  // a folder name the file system can hold
  return m && m[2] !== '.' && m[2] !== '..' && Buffer.byteLength(m[2]) <= 200 ? p : undefined;
}
const isStash = (path: string) => path.startsWith('transfer.');

interface Lists {
  place: Place;
  span: ItemSpan;
}
/** Every bag and tab of a save file. */
function listsOf(path: string, data: Buffer): Lists[] {
  if (isStash(path)) {
    const tabs: ItemSpan[] = [];
    parseStash(data, tabs);
    return tabs.map((span, index) => ({ place: { kind: 'shared', index }, span }));
  }
  const spans: CharacterSpans = { sacks: [], stash: [] };
  parseCharacter(data, spans);
  return [...spans.sacks.map((span, index) => ({ place: { kind: 'bag' as const, index }, span })), ...spans.stash.map((span, index) => ({ place: { kind: 'stash' as const, index }, span }))];
}

/** Why an item cannot go into storage, or undefined when it can. What is attached to an item cannot be written back into a save yet. */
export function storeProblem(it: SaveItem): string | undefined {
  if (it.component) return 'it has a component on it: take that off in the game first';
  if (it.augment) return 'it has an augment on it';
  if (it.extra.some((x) => typeof x === 'string' && x)) return 'it has an ascended bonus, which cannot be written back yet';
  // the server knows an item by its seed: without one it cannot be told from others like it, in this save or another
  if (!it.seed) return 'the game gave it no number of its own, so it cannot be told from others like it';
  return undefined;
}

export interface Stored {
  id: number;
  owner: number;
  ownerName: string;
  item: SaveItem;
  /** `rolled` was made on this server; `found` came out of a save as the game made it. */
  origin: 'found' | 'rolled';
  /** `offered` is held by an open trade. */
  state: 'stored' | 'offered';
  /** Set while the save it came out of has not been taken back to the player's machine: it cannot be used yet. */
  leaving?: string;
  /** Set with `leaving` when the item is still in that save (worn, or it could not be taken out): it stays held back until a save without it is sent. */
  stuck?: boolean;
  from: string;
  added: number;
}
export interface Trade {
  id: number;
  from: string;
  to: string;
  state: 'open' | 'done' | 'declined' | 'cancelled';
  note: string;
  created: number;
  closed?: number;
  give: Stored[];
  want: Stored[];
}
export interface FileState {
  path: string;
  /** The file here. */
  hash: string;
  /** The file as the player's machine last had it, as far as the server knows. */
  theirs?: string;
  size: number;
  modified: number;
  /** The server changed it and the player's machine does not have the change yet. */
  pending: boolean;
  /** What the changes are, in words. */
  changes: string[];
}

interface Op {
  id: number;
  kind: 'add' | 'remove';
  item: SaveItem;
  place: Place;
}

export class Vault {
  private db: DatabaseSync;
  /** Hashes of the files here, kept while a file's time and size stay the same. */
  private hashes = new Map<string, { stamp: string; hash: string }>();
  private hashOf(f: string): { hash: string; size: number; modified: number } {
    const st = statSync(f);
    const stamp = `${st.mtimeMs}:${st.ctimeMs}:${st.ino}:${st.size}`;
    let h = this.hashes.get(f);
    if (h?.stamp !== stamp) {
      h = { stamp, hash: sha(readFileSync(f)) };
      this.hashes.set(f, h);
    }
    return { hash: h.hash, size: st.size, modified: st.mtimeMs };
  }
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS save_state (user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, path TEXT NOT NULL, theirs TEXT NOT NULL, PRIMARY KEY (user, path));
      CREATE TABLE IF NOT EXISTS save_ops (id INTEGER PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, path TEXT NOT NULL, kind TEXT NOT NULL, item TEXT NOT NULL, place TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS storage (id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL REFERENCES users(id), item TEXT NOT NULL, origin TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'stored', leaving TEXT, leaving_user INTEGER, from_char TEXT NOT NULL DEFAULT '', added INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS holds (storage INTEGER NOT NULL, path TEXT NOT NULL, stuck INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (storage, path, stuck));
      CREATE TABLE IF NOT EXISTS made (key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS moved (user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL, PRIMARY KEY (user, key));
      CREATE TABLE IF NOT EXISTS trades (id INTEGER PRIMARY KEY, from_user INTEGER NOT NULL REFERENCES users(id), to_user INTEGER NOT NULL REFERENCES users(id), state TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, closed INTEGER);
      CREATE TABLE IF NOT EXISTS trade_items (trade INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE, storage INTEGER NOT NULL, side TEXT NOT NULL, item TEXT NOT NULL, PRIMARY KEY (trade, storage));
    `);
    // items held back before holds were kept one by one
    db.exec("INSERT OR IGNORE INTO holds (storage, path, stuck) SELECT id, ltrim(leaving, '!'), leaving LIKE '!%' FROM storage WHERE leaving IS NOT NULL");
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---- save files

  private file(saveDir: string, path: string): string {
    const ok = savePath(path);
    const f = ok && resolve(saveDir, ok);
    if (!f || !f.startsWith(resolve(saveDir) + sep)) throw new VaultError(400, 'that is not a save file this server keeps');
    return f;
  }
  private theirs(user: number, path: string): string | undefined {
    return (this.db.prepare('SELECT theirs FROM save_state WHERE user = ? AND path = ?').get(user, path) as { theirs: string } | undefined)?.theirs;
  }
  private ops(user: number, path: string): Op[] {
    return (this.db.prepare('SELECT id, kind, item, place FROM save_ops WHERE user = ? AND path = ? ORDER BY id').all(user, path) as { id: number; kind: 'add' | 'remove'; item: string; place: string }[]).map((r) => ({ id: r.id, kind: r.kind, item: JSON.parse(r.item) as SaveItem, place: JSON.parse(r.place) as Place }));
  }
  private addOp(user: number, path: string, kind: Op['kind'], item: SaveItem, place: Place): void {
    this.db.prepare('INSERT INTO save_ops (user, path, kind, item, place, created) VALUES (?, ?, ?, ?, ?, ?)').run(user, path, kind, JSON.stringify(item), JSON.stringify(place), Date.now());
  }
  /** The player's machine has the file as it is here: nothing waits any more, and what left that save for storage can be used. */
  private settled(user: number, path: string, hash: string): void {
    this.db.prepare('INSERT INTO save_state (user, path, theirs) VALUES (?, ?, ?) ON CONFLICT (user, path) DO UPDATE SET theirs = excluded.theirs').run(user, path, hash);
    this.db.prepare('DELETE FROM save_ops WHERE user = ? AND path = ?').run(user, path);
    this.dropHolds(user, path, false);
    this.showHolds(user);
  }
  /** Changes that undo each other leave the file as the player's machine has it: then nothing waits. */
  private settleIfBack(user: number, path: string, data: Buffer): void {
    const hash = sha(data);
    if (this.theirs(user, path) === hash) this.settled(user, path, hash);
  }
  /** Put a file in place in one step, keeping what was there. */
  private write(saveDir: string, backups: string, path: string, data: Buffer): void {
    const f = this.file(saveDir, path);
    if (existsSync(f)) {
      let keep = join(backups, stamp(), path);
      for (let n = 2; existsSync(keep); n++) keep = join(backups, `${stamp()}-${n}`, path);
      mkdirSync(dirname(keep), { recursive: true });
      writeFileSync(keep, readFileSync(f));
      try {
        const all = readdirSync(backups).sort();
        for (const old of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) rmSync(join(backups, old), { recursive: true, force: true });
      } catch {
        // the old copies stay a little longer
      }
    }
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(`${f}.new`, data);
    renameSync(`${f}.new`, f);
    this.hashes.delete(f);
  }

  /** The player's save files here, and which have changes waiting. */
  files(user: number, saveDir: string): FileState[] {
    const out: FileState[] = [];
    const paths: string[] = [];
    for (const group of ['main', 'user']) {
      const dir = join(saveDir, group);
      if (!existsSync(dir)) continue;
      for (const d of readdirSync(dir)) if (existsSync(join(dir, d, 'player.gdc'))) paths.push(`${group}/${d}/player.gdc`);
    }
    for (const s of ['transfer.gst', 'transfer.gsh']) if (existsSync(join(saveDir, s))) paths.push(s);
    for (const path of paths) {
      const { hash, size, modified } = this.hashOf(join(saveDir, path));
      const theirs = this.theirs(user, path);
      const waiting = this.ops(user, path);
      const pending = theirs !== hash;
      out.push({ path, hash, theirs, size, modified, pending, changes: pending ? waiting.map((o) => `${o.kind === 'add' ? 'added' : 'taken out'}: ${o.item.base.split('/').pop()!.replace(/\.dbr$/, '')}`) : [] });
    }
    return out;
  }

  /** The keys of the items that left this player's saves for storage or a trade: none of them belongs in a save of theirs. */
  private movedKeys(user: number): Set<string> {
    // (never one without a seed: that would match every item like it)
    return new Set((this.db.prepare('SELECT key FROM moved WHERE user = ?').all(user) as { key: string }[]).map((r) => r.key).filter((k) => !/\|0?$/.test(k)));
  }

  // A stored item is held back by every save of its owner that still has it, or has not been taken back
  // to the player's machine without it. Each such save is one hold; the item is free when none is left.
  /** Show on each of the player's stored items whether anything holds it back (one of its holds, a stuck one first). */
  private showHolds(user: number): void {
    for (const r of this.db.prepare('SELECT id FROM storage WHERE owner = ?').all(user) as { id: number }[]) {
      const h = this.db.prepare('SELECT path, stuck FROM holds WHERE storage = ? ORDER BY stuck DESC, path LIMIT 1').get(r.id) as { path: string; stuck: number } | undefined;
      this.db.prepare('UPDATE storage SET leaving = ?, leaving_user = ? WHERE id = ?').run(h ? (h.stuck ? STUCK : '') + h.path : null, h ? user : null, r.id);
    }
  }
  private hold(storage: number, path: string, stuck: boolean): void {
    this.db.prepare('INSERT OR IGNORE INTO holds (storage, path, stuck) VALUES (?, ?, ?)').run(storage, path, stuck ? 1 : 0);
  }
  /** The player's stored items with one of these keys. */
  private storedWith(user: number, keys: Set<string>): number[] {
    if (!keys.size) return [];
    return (this.db.prepare('SELECT id, item FROM storage WHERE owner = ?').all(user) as { id: number; item: string }[]).filter((r) => keys.has(sameCopyKey(JSON.parse(r.item) as SaveItem))).map((r) => r.id);
  }
  private dropHolds(user: number, path: string, stuck: boolean): void {
    this.db.prepare('DELETE FROM holds WHERE path = ? AND stuck = ? AND storage IN (SELECT id FROM storage WHERE owner = ?)').run(path, stuck ? 1 : 0, user);
  }

  /**
   * A save file sent from the player's machine. When it is what the server has, the changes that
   * waited are done. When it is something newer, it becomes the copy here, and it is made to agree
   * with what the server knows: an item that left this player's saves for storage or a trade is
   * taken out of it wherever it lies (the player may have moved it, or sent an old file), and an
   * item that was put into the save here and is missing from it is put in again.
   */
  receive(user: number, saveDir: string, backups: string, rawPath: unknown, data: Buffer, sizeOf: SizeOf): { state: 'same' | 'waiting' | 'taken'; pending: boolean; notes: string[] } {
    const path = savePath(rawPath);
    if (!path) throw new VaultError(400, 'that is not a save file this server keeps');
    if (data.length > MAX_SAVE) throw new VaultError(413, 'the file is too large');
    let worn: SaveItem[] = [];
    let first: Lists[];
    try {
      first = listsOf(path, data);
      if (!isStash(path)) {
        const inv = parseCharacter(data).inventory;
        worn = inv ? [...inv.equipment, ...inv.weapon1, ...inv.weapon2] : [];
      }
    } catch (e) {
      throw new VaultError(400, `that file cannot be read as a Grim Dawn save: ${(e as Error).message}`);
    }
    const f = this.file(saveDir, path);
    const hash = sha(data);
    const have = existsSync(f) ? sha(readFileSync(f)) : undefined;
    if (have === hash) {
      this.tx(() => this.settled(user, path, hash));
      return { state: 'same', pending: false, notes: [] };
    }
    // what the player's machine already had when the server changed its copy: the change still waits
    if (have !== undefined && this.theirs(user, path) === hash) return { state: 'waiting', pending: true, notes: [] };
    if (have === undefined && this.files(user, saveDir).length >= MAX_FILES) throw new VaultError(409, 'there are too many save files here already');
    const notes: string[] = [];
    let now = data;
    const gone = this.movedKeys(user);
    /** Items that should not be in this save and could not be taken out of it. */
    const stuck = new Set<string>();
    /** Items taken out of it here: the stored ones wait until the machine has this file. */
    const removed = new Set<string>();
    const name = (it: SaveItem) => it.base.split('/').pop()!.replace(/\.dbr$/, '');
    for (const it of worn) {
      if (!gone.has(sameCopyKey(it))) continue;
      stuck.add(sameCopyKey(it));
      notes.push(`${name(it)} is in storage or was traded, and this character is wearing it: take it off and it is taken out of the save at the next sync`);
    }
    // the file is read once to see which of them are in it at all
    const inFile = new Set(first.flatMap((l) => l.span.items.map((i) => sameCopyKey(i))));
    for (const key of gone) {
      if (!inFile.has(key)) continue;
      const has = (k: string) => listsOf(path, now).find((l) => l.span.items.some((i) => sameCopyKey(i) === k));
      try {
        now = removeItem(now, has(key)!.place, (i) => sameCopyKey(i) === key, undefined, sizeOf).data;
        removed.add(key);
        // one was stored, one is taken out: a second copy of it in the same file is not the server's to judge
        if (has(key)) {
          stuck.add(key);
          notes.push('an item that is in storage or was traded is in this save more than once: one was taken out, and the stored one is held back while another is there');
        }
      } catch (e) {
        stuck.add(key);
        notes.push(`an item that is in storage or was traded is still in this save and could not be taken out of it: ${(e as Error).message}`);
      }
    }
    // what was put into the save here and has not reached the player's machine
    const back: SaveItem[] = [];
    /** The changes that still wait once this file is the one here: what was put in again, and what was taken out. */
    const keep: number[] = [];
    for (const op of this.ops(user, path)) {
      const key = sameCopyKey(op.item);
      if (op.kind === 'remove') {
        if (removed.has(key)) keep.push(op.id);
        continue;
      }
      // put in and then taken out again before the machine ever had it: nothing to do
      if (gone.has(key)) continue;
      const lists = listsOf(path, now);
      if (lists.some((l) => l.span.items.some((i) => sameCopyKey(i) === key)) || worn.some((i) => sameCopyKey(i) === key)) continue;
      const size = sizeOf(op.item.base);
      // where it was put before, or anywhere else with room
      const order = [...lists.filter((l) => l.place.kind === op.place.kind && l.place.index === op.place.index), ...lists.filter((l) => !(l.place.kind === op.place.kind && l.place.index === op.place.index))];
      let put = false;
      for (const l of size ? order : []) {
        try {
          if (!freeCells(l.span, size!, sizeOf).length) continue;
          now = addItem(now, l.place, op.item, sizeOf, undefined, true).data;
          put = true;
          break;
        } catch {
          // the next bag or tab
        }
      }
      if (put) keep.push(op.id);
      else {
        // no room in the newer save: it goes to the player's storage instead of being lost
        back.push(op.item);
        notes.push(`${name(op.item)} was to be put into this save, had no room in the newer file, and is in your storage`);
      }
    }
    const changed = sha(now) !== hash;
    this.write(saveDir, backups, path, now);
    this.tx(() => {
      for (const item of back) {
        this.db.prepare('INSERT INTO storage (owner, item, origin, from_char, added) VALUES (?, ?, ?, ?, ?)').run(user, JSON.stringify(item), this.origin(item), path, Date.now());
        this.db.prepare('INSERT OR IGNORE INTO moved (user, key) VALUES (?, ?)').run(user, sameCopyKey(item));
      }
      // every change that is done with, was cancelled, or went to storage instead is forgotten: it is never made again
      for (const op of this.ops(user, path)) if (!keep.includes(op.id)) this.db.prepare('DELETE FROM save_ops WHERE id = ?').run(op.id);
      this.dropHolds(user, path, true);
      for (const id of this.storedWith(user, stuck)) this.hold(id, path, true);
      if (changed) {
        // the changes wait until the machine has this file
        this.db.prepare('INSERT INTO save_state (user, path, theirs) VALUES (?, ?, ?) ON CONFLICT (user, path) DO UPDATE SET theirs = excluded.theirs').run(user, path, hash);
        for (const id of this.storedWith(user, removed)) this.hold(id, path, false);
        this.showHolds(user);
      } else this.settled(user, path, hash);
    });
    if (stuck.size) console.warn(`vault: user ${user} sent ${path} with ${stuck.size} item(s) that are in storage or traded and could not be taken out`);
    return { state: 'taken', pending: changed, notes };
  }

  read(saveDir: string, path: string): Buffer {
    const f = this.file(saveDir, path);
    if (!existsSync(f)) throw new VaultError(404, 'no such save file here');
    return readFileSync(f);
  }
  /** The player's machine says it now has the file with this hash. */
  taken(user: number, saveDir: string, path: string, hash: unknown): boolean {
    const f = this.file(saveDir, path);
    if (!existsSync(f) || typeof hash !== 'string' || sha(readFileSync(f)) !== hash) return false;
    this.tx(() => this.settled(user, path, hash));
    return true;
  }
  /** Take a save file off the server. Not while a change to it waits: that would lose what the change moves. */
  forget(user: number, saveDir: string, backups: string, path: string): void {
    const f = this.file(saveDir, path);
    if (!existsSync(f)) throw new VaultError(404, 'no such save file here');
    if (this.theirs(user, path) !== sha(readFileSync(f))) throw new VaultError(409, 'a change to this save is still waiting to be taken to your machine');
    // an item that is in storage and still in this save: with the save gone, nothing could ever show it was taken out
    if (this.db.prepare('SELECT 1 FROM holds WHERE path = ? AND storage IN (SELECT id FROM storage WHERE owner = ?) LIMIT 1').get(path, user)) throw new VaultError(409, 'an item in your storage is still in this save: take it out in the game and sync first');
    this.db.prepare('DELETE FROM save_ops WHERE user = ? AND path = ?').run(user, path);
    this.hashes.delete(f);
    const keep = join(backups, stamp(), path);
    mkdirSync(dirname(keep), { recursive: true });
    renameSync(f, keep);
    if (!isStash(path)) rmSync(dirname(f), { recursive: true, force: true });
    this.db.prepare('DELETE FROM save_state WHERE user = ? AND path = ?').run(user, path);
  }

  // ---- changes to the copies here

  private origin(item: SaveItem): 'found' | 'rolled' {
    return this.db.prepare('SELECT 1 FROM made WHERE key = ?').get(sameCopyKey(item)) ? 'rolled' : 'found';
  }
  /** An item the app wrote into a save here (a rolled drop, a seen copy sent back): it waits like any other change. */
  noteAdded(user: number, path: string, item: SaveItem, place: Place, rolled: boolean): void {
    this.tx(() => {
      this.addOp(user, path, 'add', item, place);
      if (rolled) this.db.prepare('INSERT OR IGNORE INTO made (key) VALUES (?)').run(sameCopyKey(item));
    });
  }

  /** Whether this copy left one of the player's saves for storage: it is not lost, so it is not one to make again from the item record. */
  movedOut(user: number, item: SaveItem): boolean {
    return !!this.db.prepare('SELECT 1 FROM moved WHERE user = ? AND key = ?').get(user, sameCopyKey(item));
  }

  /** Move an item out of a save into the player's storage. */
  put(user: number, saveDir: string, backups: string, path: string, place: Place, pick: { key: string; x: number; y: number }, from: string, sizeOf: SizeOf): number {
    const old = this.read(saveDir, path);
    const which = (i: SaveItem) => sameCopyKey(i) === pick.key && Math.round(i.x ?? 0) === Math.round(pick.x) && Math.round(i.y ?? 0) === Math.round(pick.y);
    const list = listsOf(path, old).find((l) => l.place.kind === place.kind && l.place.index === place.index);
    const item = list?.span.items.find(which);
    if (!item) throw new VaultError(404, 'that item is not there any more');
    const problem = storeProblem(item);
    if (problem) throw new VaultError(409, `This item cannot be stored: ${problem}.`);
    if ((this.db.prepare('SELECT COUNT(*) AS n FROM storage WHERE owner = ?').get(user) as { n: number }).n >= MAX_STORED) throw new VaultError(409, 'your storage is full');
    let out: Buffer;
    try {
      out = removeItem(old, place, which, undefined, sizeOf).data;
    } catch (e) {
      throw new VaultError(409, (e as Error).message);
    }
    // the file before the first change is what the player's machine has
    return this.tx(() => {
      const id = Number(this.db.prepare('INSERT INTO storage (owner, item, origin, leaving, leaving_user, from_char, added) VALUES (?, ?, ?, ?, ?, ?, ?)').run(user, JSON.stringify(item), this.origin(item), path, user, from.slice(0, 80), Date.now()).lastInsertRowid);
      this.hold(id, path, false);
      this.addOp(user, path, 'remove', item, place);
      this.db.prepare('INSERT OR IGNORE INTO moved (user, key) VALUES (?, ?)').run(user, sameCopyKey(item));
      this.write(saveDir, backups, path, out);
      this.settleIfBack(user, path, out);
      return id;
    });
  }

  /** Move an item out of the player's storage into one of their saves. */
  take(user: number, saveDir: string, backups: string, storageId: number, path: string, place: Place, sizeOf: SizeOf): SaveItem {
    const row = this.db.prepare('SELECT item, state, leaving FROM storage WHERE id = ? AND owner = ?').get(storageId, user) as { item: string; state: string; leaving: string | null } | undefined;
    if (!row) throw new VaultError(404, 'no such item in your storage');
    if (row.state !== 'stored') throw new VaultError(409, 'that item is offered in a trade');
    if (row.leaving) throw new VaultError(409, 'the save this item came out of has not been taken back to your machine yet; do that first');
    const old = this.read(saveDir, path);
    let added;
    try {
      added = addItem(old, place, JSON.parse(row.item) as SaveItem, sizeOf, undefined, true);
    } catch (e) {
      throw new VaultError(409, (e as Error).message);
    }
    return this.tx(() => {
      if (this.db.prepare("DELETE FROM storage WHERE id = ? AND owner = ? AND state = 'stored' AND leaving IS NULL").run(storageId, user).changes !== 1) throw new VaultError(409, 'that item was just taken');
      this.db.prepare('DELETE FROM holds WHERE storage = ?').run(storageId);
      this.addOp(user, path, 'add', added.item, place);
      this.db.prepare('DELETE FROM moved WHERE user = ? AND key = ?').run(user, sameCopyKey(added.item));
      this.write(saveDir, backups, path, added.data);
      this.settleIfBack(user, path, added.data);
      return added.item;
    });
  }

  // ---- storage and trades

  private stored(where: string, ...args: (number | string)[]): Stored[] {
    const rows = this.db.prepare(`SELECT s.id, s.owner, u.name AS ownerName, s.item, s.origin, s.state, s.leaving, s.from_char, s.added FROM storage s JOIN users u ON u.id = s.owner WHERE ${where} ORDER BY s.added DESC, s.id DESC`).all(...args) as Record<string, unknown>[];
    return rows.map((r) => ({ id: r.id as number, owner: r.owner as number, ownerName: r.ownerName as string, item: JSON.parse(r.item as string) as SaveItem, origin: r.origin as Stored['origin'], state: r.state as Stored['state'], leaving: (r.leaving as string | null)?.replace(/^!/, '') ?? undefined, stuck: (r.leaving as string | null)?.startsWith(STUCK) || undefined, from: r.from_char as string, added: r.added as number }));
  }
  /** What a player keeps on the server. */
  storageOf(user: number): Stored[] {
    return this.stored('s.owner = ?', user);
  }
  /** What the other players keep that could be asked for in a trade. */
  othersStorage(user: number): Stored[] {
    return this.stored("s.owner != ? AND s.state = 'stored' AND s.leaving IS NULL", user);
  }

  private tradeRow(r: Record<string, unknown>): Trade {
    const items = this.db.prepare('SELECT storage, side, item FROM trade_items WHERE trade = ?').all(r.id as number) as { storage: number; side: string; item: string }[];
    const live = new Map(this.stored(`s.id IN (${items.map(() => '?').join(',') || 'NULL'})`, ...items.map((i) => i.storage)).map((s) => [s.id, s]));
    // an item that has since left storage is shown as it was when the trade was made
    const side = (which: string): Stored[] =>
      items
        .filter((i) => i.side === which)
        .map((i) => {
          const then = JSON.parse(i.item) as SaveItem;
          const s = r.state === 'open' ? live.get(i.storage) : undefined;
          return s && sameCopyKey(s.item) === sameCopyKey(then) ? s : { id: i.storage, owner: 0, ownerName: '', item: then, origin: this.origin(then), state: 'stored', from: '', added: 0 };
        });
    return { id: r.id as number, from: r.fromName as string, to: r.toName as string, state: r.state as Trade['state'], note: r.note as string, created: r.created as number, closed: (r.closed as number | null) ?? undefined, give: side('give'), want: side('want') };
  }
  /** The player's open trades, and the last that were closed. */
  trades(user: number): Trade[] {
    const q = (where: string, limit: string) => this.db.prepare(`SELECT t.*, f.name AS fromName, o.name AS toName FROM trades t JOIN users f ON f.id = t.from_user JOIN users o ON o.id = t.to_user WHERE (t.from_user = ? OR t.to_user = ?) AND ${where} ORDER BY t.created DESC ${limit}`).all(user, user) as Record<string, unknown>[];
    // every open one (each holds items until it is answered), and the last that were closed
    return [...q("t.state = 'open'", ''), ...q("t.state != 'open'", 'LIMIT 60')].map((r) => this.tradeRow(r));
  }

  /** Offer some of one's stored items to another player, for some of theirs or for nothing. What is offered is held until the trade is answered. */
  offer(user: number, to: number, give: unknown, want: unknown, note: unknown): number {
    const ids = (v: unknown): number[] => {
      if (!Array.isArray(v) || v.length > 40 || v.some((x) => !Number.isInteger(x))) throw new VaultError(400, 'items must be a list of storage numbers');
      return [...new Set(v as number[])];
    };
    const g = ids(give);
    const w = ids(want);
    if (to === user) throw new VaultError(400, 'a trade is with another player');
    if (!g.length && !w.length) throw new VaultError(400, 'a trade needs at least one item');
    if ((this.db.prepare("SELECT COUNT(*) AS n FROM trades WHERE from_user = ? AND state = 'open'").get(user) as { n: number }).n >= MAX_OPEN_TRADES) throw new VaultError(409, 'you have too many open offers; take some back first');
    return this.tx(() => {
      const row = (id: number) => this.db.prepare('SELECT owner, state, leaving, item FROM storage WHERE id = ?').get(id) as { owner: number; state: string; leaving: string | null; item: string } | undefined;
      const id = Number(this.db.prepare("INSERT INTO trades (from_user, to_user, state, note, created) VALUES (?, ?, 'open', ?, ?)").run(user, to, typeof note === 'string' ? note.slice(0, 200) : '', Date.now()).lastInsertRowid);
      const link = this.db.prepare('INSERT INTO trade_items (trade, storage, side, item) VALUES (?, ?, ?, ?)');
      for (const s of g) {
        const r = row(s);
        if (!r || r.owner !== user) throw new VaultError(404, 'one of the items offered is not in your storage');
        if (r.state !== 'stored') throw new VaultError(409, 'one of the items offered is already in another trade');
        if (r.leaving) throw new VaultError(409, 'one of the items offered came out of a save that has not been taken back to your machine yet');
        this.db.prepare("UPDATE storage SET state = 'offered' WHERE id = ?").run(s);
        link.run(id, s, 'give', r.item);
      }
      for (const s of w) {
        const r = row(s);
        if (!r || r.owner !== to || r.state !== 'stored' || r.leaving) throw new VaultError(409, 'one of the items asked for is not available');
        link.run(id, s, 'want', r.item);
      }
      return id;
    });
  }

  /** Accept or decline a trade offered to one, or take back one's own. On accept everything changes hands at once, or nothing does. */
  answer(user: number, tradeId: unknown, what: unknown): Trade['state'] {
    if (!Number.isInteger(tradeId) || (what !== 'accept' && what !== 'decline' && what !== 'cancel')) throw new VaultError(400, 'answer a trade with accept, decline or cancel');
    return this.tx(() => {
      const t = this.db.prepare("SELECT from_user, to_user FROM trades WHERE id = ? AND state = 'open'").get(tradeId as number) as { from_user: number; to_user: number } | undefined;
      if (!t || (what === 'cancel' ? t.from_user !== user : t.to_user !== user)) throw new VaultError(404, 'no such open trade');
      const items = this.db.prepare('SELECT storage, side, item FROM trade_items WHERE trade = ?').all(tradeId as number) as { storage: number; side: string; item: string }[];
      const give = items.filter((i) => i.side === 'give').map((i) => i.storage);
      const want = items.filter((i) => i.side === 'want').map((i) => i.storage);
      let state: Trade['state'] = what === 'cancel' ? 'cancelled' : 'declined';
      if (what === 'accept') {
        // each has to be the very item the trade was made about, not another that has its number since
        for (const i of items) {
          const row = this.db.prepare('SELECT item FROM storage WHERE id = ?').get(i.storage) as { item: string } | undefined;
          if (!row || sameCopyKey(JSON.parse(row.item) as SaveItem) !== sameCopyKey(JSON.parse(i.item) as SaveItem)) throw new VaultError(409, 'one of the items in this trade is no longer there; decline the trade or ask for a new one');
        }
        const count = (u: number) => (this.db.prepare('SELECT COUNT(*) AS n FROM storage WHERE owner = ?').get(u) as { n: number }).n;
        if (count(t.to_user) + give.length - want.length > MAX_STORED || count(t.from_user) + want.length - give.length > MAX_STORED) throw new VaultError(409, 'a storage would be too full after this trade');
        for (const s of want) {
          // what was asked for has to be there still, and free
          if (this.db.prepare("UPDATE storage SET owner = ? WHERE id = ? AND owner = ? AND state = 'stored' AND leaving IS NULL").run(t.from_user, s, t.to_user).changes !== 1) throw new VaultError(409, 'one of the items asked for is no longer available; decline the trade or ask for a new one');
        }
        for (const s of give) {
          if (this.db.prepare("UPDATE storage SET owner = ?, state = 'stored' WHERE id = ? AND owner = ? AND state = 'offered'").run(t.to_user, s, t.from_user).changes !== 1) throw new VaultError(409, 'one of the items offered is no longer there');
        }
        state = 'done';
      } else for (const s of give) this.db.prepare("UPDATE storage SET state = 'stored' WHERE id = ? AND owner = ? AND state = 'offered'").run(s, t.from_user);
      this.db.prepare('UPDATE trades SET state = ?, closed = ? WHERE id = ?').run(state, Date.now(), tradeId as number);
      return state;
    });
  }
}
