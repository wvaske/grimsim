import { movedOf, overCap, rebalance } from '../core/priority.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { AccountError, Accounts, type User } from './accounts.ts';
import { MAX_SAVE, savePath, storeProblem, Vault, VaultError, type Stored } from './vault.ts';
import { copyKey } from '../core/seen.ts';
import type { SaveItem } from '../core/save/types.ts';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { GameDB } from '../core/gamedb.ts';
import { parseCharacter, parseStash } from '../core/save/parse.ts';
import type { StashSave } from '../core/save/types.ts';
import { candidates, equipSet, foundItems, setMembers, type FoundItem } from '../core/candidates.ts';
import { buildFromSave } from '../core/engine/build.ts';
import { simulate } from '../core/engine/sim.ts';
import { SLOTS, type Build, type Slot } from '../core/engine/types.ts';
import { attrOptions, buildItemIndex, queryProblem, searchItems, skillOptions, type ItemEntry, type ItemQuery } from '../core/items.ts';
import { factionStock, renown, type Faction } from '../core/sources.ts';
import { keyLabel } from '../core/engine/labels.ts';
import { Assets } from '../core/assets.ts';
import { devotionLayout, masteryLayouts, type DevotionLayout, type MasteryLayout } from '../core/layout.ts';
import { loadConfig, saveConfig, type Config, type SshSource } from './config.ts';
import { pullFiles, pullSaves, remoteInfo } from './ssh.ts';
import { sourcesChangeProblem } from './access.ts';
import { BuildStore, buildProblem } from './builds.ts';
import { LedgerStore } from './ledgers.ts';
import { describeSeen, sameCopyKey, seenCopies, type SeenCopy, type SeenLedger } from '../core/seen.ts';
import { PinStore } from './pins.ts';
import { goneItems, liveRecord, updateLedger, type Ledger } from '../core/ledger.ts';
import { joinLedgers, ledgerFromWatcher } from '../core/watcherlog.ts';
import { WatcherMirror } from './watchrecord.ts';
import { ascendInfo, rollDrop, rollInfo } from '../core/roll.ts';
import { bossFight, bossList } from '../core/engine/boss.ts';
import { addItem, blankItem, type Place } from '../core/save/insert.ts';
import { texSize } from '../core/tex.ts';
import { str } from '../core/gamedb.ts';
import { addToSave, places } from './savewrite.ts';

let config = loadConfig();
let db: GameDB | undefined;
/** What the character list shows of each save file, by its full path, kept while the file stays as it is. */
const charHeads = new Map<string, { stamp: string; name: string; level: number; className: string; hardcore: boolean }>();
let dbError = '';
const WATCHER_EVERY = 60 * 1000;

/**
 * Everything that belongs to one player: where their saves are, their saved builds, item records
 * and pins. Without accounts there is one, for whoever opens the app; with accounts each player
 * has their own folder under the data folder, and nothing of one is read for another.
 */
interface Tenant {
  user?: User;
  /** The save folder (the one that holds main/ and transfer.gst). */
  readonly saveDir: string;
  /** Copies of the saves on another machine, and how to reach it. Not used with accounts. */
  readonly mirror: string;
  readonly ssh: SshSource | undefined;
  /** Builds saved from the app. */
  builds: BuildStore;
  /** What has been seen of each watched character's items, kept for good. */
  ledgers: LedgerStore;
  /** Items the player is after. */
  pins: PinStore;
  /** A copy of the record the watcher keeps on the game's machine, when there is one. */
  watcher: WatcherMirror;
  joined: Map<string, { stamp: string; ledger: Ledger; watcher: number }>;
  /** Copies of save files as they were before the app changed them. */
  backups: string;
  watches: Map<string, Watch>;
  ownedCache?: { stamp: string; records: Map<string, Set<string>>; keys: Set<string>; failed: boolean };
  seenCache?: { stamp: string; records: Set<string>; copies: Map<string, SeenCopy[]> };
}
/** Where everything that is not in git is kept: saves, builds, records, and with accounts the players' folders. */
const DATA = resolve(process.env.GRIMSIM_DATA ?? 'data');
/** With accounts: players sign in, and each has their own saves and builds. Set in the config file or by GRIMSIM_MULTIUSER=1. */
const accounts = config.multiUser === true || process.env.GRIMSIM_MULTIUSER === '1' ? new Accounts(join(DATA, 'grimsim.db')) : undefined;
const solo: Tenant | undefined = accounts
  ? undefined
  : {
      get saveDir() {
        return config.saveDir;
      },
      mirror: resolve('.cache/remote-save'),
      get ssh() {
        return config.ssh;
      },
      builds: new BuildStore(resolve(process.env.GRIMSIM_BUILDS ?? join(DATA, 'builds'))),
      ledgers: new LedgerStore(resolve(process.env.GRIMSIM_RECORD ?? join(DATA, 'record'))),
      pins: new PinStore(resolve(process.env.GRIMSIM_PINS ?? join(DATA, 'pins.json'))),
      watcher: new WatcherMirror(resolve('.cache/remote-watch/items.jsonl')),
      joined: new Map(),
      backups: resolve(process.env.GRIMSIM_BACKUPS ?? join(DATA, 'backups')),
      watches: new Map(),
    };
/** Save files sent by players, the items they keep here, and trades. Only with accounts. */
const vault = accounts ? new Vault(accounts.db) : undefined;
const tenants = new Map<number, Tenant>();
/** The folder of one player. The id is a number from the accounts database, never text a player chose. */
const userDir = (u: User) => join(DATA, 'users', String(u.id));
function tenantOf(user: User): Tenant {
  let t = tenants.get(user.id);
  if (!t) {
    const dir = userDir(user);
    mkdirSync(join(dir, 'save'), { recursive: true });
    t = { user, saveDir: join(dir, 'save'), mirror: '', ssh: undefined, builds: new BuildStore(join(dir, 'builds')), ledgers: new LedgerStore(join(dir, 'record')), pins: new PinStore(join(dir, 'pins.json')), watcher: new WatcherMirror(join(dir, 'watch', 'items.jsonl')), joined: new Map(), backups: join(dir, 'backups'), watches: new Map() };
    tenants.set(user.id, t);
  }
  t.user = user;
  return t;
}
const current = new AsyncLocalStorage<Tenant>();
/** Whose request this is. */
function T(): Tenant {
  const t = current.getStore();
  if (!t) throw new Error('internal error: no player for this work');
  return t;
}
/**
 * A character's item record. For a save on the other machine with a watcher there: the app's own
 * record up to where the watcher's begins, then the watcher's, which misses no save.
 */
function recordOf(id: string): { ledger: Ledger; watcher: number } {
  const own = T().ledgers.get(id);
  if (id.startsWith('ssh:')) T().watcher.load();
  const entry = id.startsWith('ssh:') && T().watcher.lines.length ? listCharacters().find((c) => c.id === id) : undefined;
  if (!entry) return { ledger: own, watcher: 0 };
  const stamp = `${T().watcher.version}:${own.stamp}:${own.events.length}:${entry.name}:${entry.hardcore}`;
  let j = T().joined.get(id);
  if (j?.stamp !== stamp) {
    const theirs = ledgerFromWatcher(T().watcher.lines, entry);
    // the newest save the fetched record tells of: what the app saw after it stands until the record catches up
    const through = T().watcher.lines.reduce((a, l) => Math.max(a, l.t), 0);
    j = { stamp, ledger: joinLedgers(own, theirs, through), watcher: theirs.started };
    T().joined.set(id, j);
  }
  return { ledger: j.ledger, watcher: j.watcher };
}
const MAX_BODY = 2 * 1024 * 1024;

const sizes = new Map<string, [number, number] | undefined>();
/** How many inventory cells an item takes, from its picture (32 pixels a cell). */
function itemSize(base: string): [number, number] | undefined {
  const k = base.toLowerCase();
  if (!sizes.has(k)) {
    const r = db?.get(k);
    // only what the game database knows is remembered: made-up names would fill the memory
    if (!r) return undefined;
    const bitmap = r && ['bitmap', 'relicBitmap', 'artifactBitmap', 'artifactFormulaBitmapName', 'noteBitmap', 'emptyBitmap'].map((f) => str(r[f])).find(Boolean);
    let size: [number, number] | undefined;
    try {
      const d = bitmap ? assets?.read(bitmap) : undefined;
      if (d) {
        const t = texSize(d);
        size = [Math.max(1, Math.round(t.width / 32)), Math.max(1, Math.round(t.height / 32))];
      }
    } catch {
      // no readable picture: the size stays unknown
    }
    sizes.set(k, size);
  }
  return sizes.get(k);
}

/** Why this caller may not write to game saves, or undefined when it may. */
function saveEditProblem(req: IncomingMessage): string | undefined {
  // with accounts a player's saves are their own copies here: writing to them is theirs to decide
  if (accounts) return undefined;
  if (config.saveEdits !== true) return 'Writing to game saves is off. To allow it, set "saveEdits": true in grimsim.config.json and restart.';
  return sourcesChangeProblem({ from: req.socket.remoteAddress ?? '', host: req.headers.host ?? '', origin: req.headers.origin }, config)?.replace(/Sources can(not)? (only )?be changed/, 'Game saves can$1 $2be written');
}


let itemIndex: ItemEntry[] | undefined;
let assets: Assets | undefined;
let layouts: { masteries: MasteryLayout[]; devotions: DevotionLayout } | undefined;

function layout() {
  if (!layouts) {
    const d = needDb();
    layouts = { masteries: masteryLayouts(d), devotions: devotionLayout(d) };
  }
  return layouts;
}

function items(): ItemEntry[] {
  if (!itemIndex) {
    const t = Date.now();
    itemIndex = buildItemIndex(needDb());
    console.log(`item index: ${itemIndex.length} entries in ${Date.now() - t} ms`);
  }
  return itemIndex;
}

function openDb(): void {
  db = undefined;
  charHeads.clear();
  itemIndex = undefined;
  layouts = undefined;
  assets?.close();
  assets = config.gameDir ? new Assets(config.gameDir) : undefined;
  dbError = '';
  if (!config.gameDir) {
    dbError = 'No game directory configured.';
    return;
  }
  try {
    const t = Date.now();
    db = new GameDB(config.gameDir);
    console.log(`game database loaded from ${config.gameDir} in ${Date.now() - t} ms`);
  } catch (e) {
    dbError = (e as Error).message;
  }
}
openDb();

interface CharEntry {
  id: string;
  source: 'local' | 'ssh';
  file: string;
  name: string;
  level: number;
  className: string;
  hardcore: boolean;
  modified: number;
}

function listCharacters(): CharEntry[] {
  const out: CharEntry[] = [];
  const scan = (root: string, source: 'local' | 'ssh') => {
    for (const group of ['main', 'user']) {
      const dir = join(root, group);
      if (!existsSync(dir)) continue;
      for (const d of readdirSync(dir)) {
        const file = join(dir, d, 'player.gdc');
        if (!existsSync(file)) continue;
        try {
          // read again only when the file has been written
          const st = statSync(file);
          const stamp = `${st.mtimeMs}:${st.size}:${db ? 1 : 0}`;
          let head = charHeads.get(file);
          if (head?.stamp !== stamp) {
            const c = parseCharacter(readFileSync(file));
            head = { stamp, name: c.name, level: c.bio?.level ?? c.level, className: db?.tag(c.classTag) ?? '', hardcore: !!c.hardcore };
            charHeads.set(file, head);
          }
          out.push({ id: `${source}:${group}/${d}`, source, file, name: head.name, level: head.level, className: head.className, hardcore: head.hardcore, modified: st.mtimeMs });
        } catch (e) {
          console.warn(`cannot read ${file}: ${(e as Error).message}`);
        }
      }
    }
  };
  if (T().saveDir) scan(T().saveDir, 'local');
  if (existsSync(T().mirror)) scan(T().mirror, 'ssh');
  return out.sort((a, b) => b.level - a.level);
}

/** What watching a game save has seen so far. */
interface Watch {
  checked: number;
  error: string;
  /** Times the character file was seen to have been written while watching, oldest first. */
  saves: number[];
  /** The file's time at the last look. */
  last?: number;
  lastStash?: number;
  /** How often newer files were copied over from the other machine. */
  copies: number;
  running?: Promise<void>;
  /** When a page last asked, and when the save was last seen to change: watching goes on by itself for a while after both. */
  asked: number;
  changed: number;
}
const LIVE_EVERY = 5000;
/** How long the server keeps looking at a save by itself after the last page asked and the last write. */
const KEEP_WATCHING = 30 * 60 * 1000;

/** Note in the character's item record what a newly written save holds. A save that cannot be read just now is tried again at the next look. */
function record(id: string, file: string, stashFile: string, hardcore: boolean, modified: number, stashModified: number): void {
  try {
    const l = T().ledgers.get(id);
    const read = `${modified}:${stashModified}`;
    if (l.stamp === read) return;
    const save = parseCharacter(readFileSync(file));
    const stash = existsSync(stashFile) ? sharedStash(file, hardcore) : undefined;
    const changes = updateLedger(l, save, stash, Math.max(modified, stashModified));
    // a shared stash that is there but could not be read is tried again at every look, until it can
    const stamp = existsSync(stashFile) && !stash ? `${read}:stash unread` : read;
    if (changes === 0 && l.stamp === stamp) return;
    l.stamp = stamp;
    T().ledgers.save(id);
  } catch (e) {
    console.warn(`item record: cannot take in ${file}: ${(e as Error).message}`);
  }
}

setInterval(() => {
  for (const t of solo ? [solo] : tenants.values()) {
    for (const [id, w] of t.watches) {
      if (Date.now() - Math.max(w.asked, w.changed) > KEEP_WATCHING) continue;
      current.run(t, () => live(id, false)).catch((e) => console.warn(`watching ${id}: ${(e as Error).message}`));
    }
  }
}, LIVE_EVERY).unref();

/**
 * The state of a game save for the Live page. For a save on another machine this looks there
 * (at most every few seconds, however many pages ask) and copies the character and the shared
 * stash over when they have been written.
 */
async function live(id: string, asked = true): Promise<{ id: string; modified: number; stashModified: number; checked: number; error: string; saves: number[]; copies: number; remote: boolean }> {
  // only a character from the list: the id never reaches a path or a command otherwise
  const entry = listCharacters().find((c) => c.id === id);
  if (!entry) throw new HttpError(404, `unknown character ${id}`);
  const file = entry.file;
  const remote = entry.source === 'ssh';
  const w = T().watches.get(id) ?? { checked: 0, error: '', saves: [], copies: 0, asked: 0, changed: 0 };
  T().watches.set(id, w);
  if (asked) w.asked = Date.now();
  const stashName = entry.hardcore ? 'transfer.gsh' : 'transfer.gst';
  const stashFile = join(dirname(dirname(dirname(file))), stashName);
  const ssh = T().ssh;
  const mirror = T().mirror;
  const theirs = T().watcher;
  if (remote && ssh && Date.now() - w.checked >= LIVE_EVERY) {
    w.running ??= (async () => {
      try {
        const rel = id.slice(4) + '/player.gdc';
        // the path goes to a shell on the other machine: plain names only, and nothing that climbs out of the save folder
        if (!/^[\w .()\/-]+$/.test(rel) || rel.split('/').includes('..')) throw new Error('this character\'s folder name cannot be watched');
        const [char, stash] = await remoteInfo(ssh, [rel, stashName]);
        // times come in whole seconds, so the size is compared too
        const stale = (r: { time: number; size: number } | undefined, local: string) => r !== undefined && (!existsSync(local) || Math.floor(statSync(local).mtimeMs / 1000) !== r.time || statSync(local).size !== r.size);
        const want = [...(stale(char, file) ? [rel] : []), ...(stale(stash, stashFile) ? [stashName] : [])];
        if (want.length) {
          await pullFiles(ssh, want, mirror);
          w.copies++;
        }
        // the watcher's record over there: when a save was written, and now and then besides
        if (want.length || Date.now() - theirs.checked >= WATCHER_EVERY) await theirs.refresh(ssh);
        w.error = '';
      } catch (e) {
        w.error = (e as Error).message;
      }
      w.checked = Date.now();
    })().finally(() => (w.running = undefined));
    await w.running;
  } else if (w.running) await w.running;
  else if (!remote) w.checked = Date.now();
  const modified = statSync(file).mtimeMs;
  // the time it already had at the first look is not a write that was seen
  if (w.last !== undefined && w.last !== modified) {
    w.saves = [...w.saves, modified].slice(-200);
    w.changed = Date.now();
  }
  w.last = modified;
  const stashModified = existsSync(stashFile) ? statSync(stashFile).mtimeMs : 0;
  // a change to the shared stash alone also keeps the watching going
  if (w.lastStash !== undefined && w.lastStash !== stashModified) w.changed = Date.now();
  w.lastStash = stashModified;
  record(id, file, stashFile, entry.hardcore, modified, stashModified);
  return { id, modified, stashModified, checked: w.checked, error: w.error, saves: w.saves, copies: w.copies, remote };
}

/**
 * Every database record the player's characters hold, lower case, with who holds it: items worn,
 * in bags and stashes, and the affixes, components and augments on them. Read again when a save changes.
 */
function ownedRecords(): Map<string, Set<string>> {
  try {
    return readOwned();
  } catch (e) {
    // a save that went away between two looks, a folder that cannot be listed: the search itself goes on
    console.warn(`owned items: ${(e as Error).message}`);
    return T().ownedCache?.records ?? new Map();
  }
}
function readOwned(): Map<string, Set<string>> {
  const files: { file: string; shared?: string }[] = [];
  for (const root of [T().saveDir, existsSync(T().mirror) ? T().mirror : '']) {
    if (!root) continue;
    for (const group of ['main', 'user']) {
      const dir = join(root, group);
      if (!existsSync(dir)) continue;
      for (const d of readdirSync(dir)) if (existsSync(join(dir, d, 'player.gdc'))) files.push({ file: join(dir, d, 'player.gdc') });
    }
    for (const [name, label] of [['transfer.gst', 'Shared stash'], ['transfer.gsh', 'Shared stash (hardcore)']]) if (existsSync(join(root, name))) files.push({ file: join(root, name), shared: label });
  }
  const stamp = files.map((f) => `${f.file}:${statSync(f.file).mtimeMs}:${statSync(f.file).size}`).join('|');
  const had = T().ownedCache;
  if (had?.stamp === stamp) return had.records;
  const records = new Map<string, Set<string>>();
  // every copy a save holds now, by the key the item records use
  const keys = new Set<string>();
  let failed = false;
  const add = (who: string, it: SaveItem | undefined) => {
    if (!it?.base) return;
    keys.add(sameCopyKey(it));
    for (const r of [it.base, it.prefix, it.suffix, it.component, it.augment, it.relicBonus]) {
      if (!r) continue;
      const k = r.toLowerCase();
      records.set(k, (records.get(k) ?? new Set()).add(who));
    }
  };
  for (const f of files) {
    try {
      if (f.shared) {
        for (const t of parseStash(readFileSync(f.file)).tabs) for (const it of t.items) add(f.shared, it);
        continue;
      }
      const c = parseCharacter(readFileSync(f.file));
      const inv = c.inventory;
      for (const it of [...(inv ? [...inv.equipment, ...inv.weapon1, ...inv.weapon2, ...inv.sacks.flat()] : []), ...(c.stash ?? []).flatMap((t) => t.items)]) add(c.name, it);
    } catch (e) {
      console.warn(`owned items: cannot read ${f.file}: ${(e as Error).message}`);
      failed = true;
    }
  }
  // a save that could not be read just now (being written) is tried again at the next search
  T().ownedCache = { stamp: failed ? '' : stamp, records, keys, failed };
  return records;
}

/** Every copy the item records hold, by base record. */
function seenByBase(): Map<string, SeenCopy[]> {
  seenRecords();
  return T().seenCache?.copies ?? new Map();
}
/** Whether a save holds this very copy now, whatever has since been attached to it or taken off. */
function heldNow(item: SaveItem): boolean {
  ownedRecords();
  return T().ownedCache?.keys.has(sameCopyKey(item)) ?? false;
}
/**
 * Every database record a save has held since the item records began, lower case: from the app's own
 * record of each watched character and from the watcher's record on the game machine. What is held
 * now is not in it unless a record saw it; the search counts that as seen as well.
 */
function seenRecords(): Set<string> {
  try {
    // one record that cannot be read does not hide the other
    try {
      T().watcher.load();
    } catch (e) {
      console.warn(`seen items: the watcher's record: ${(e as Error).message}`);
    }
    const files = existsSync(T().ledgers.dir) ? readdirSync(T().ledgers.dir).filter((f) => f.endsWith('.json')).map((f) => join(T().ledgers.dir, f)) : [];
    const stat = (f: string) => {
      try {
        const s = statSync(f);
        return `${s.mtimeMs}:${s.size}`;
      } catch {
        return 'gone';
      }
    };
    const stamp = `${T().watcher.version}:${T().watcher.lines.length}|` + files.map((f) => `${f}:${stat(f)}`).join('|');
    const had = T().seenCache;
    if (had?.stamp === stamp) return had.records;
    const records = new Set<string>();
    const read: SeenLedger[] = [];
    const add = (it: Partial<SaveItem> | null | undefined) => {
      for (const r of [it?.base, it?.prefix, it?.suffix, it?.component, it?.augment, it?.relicBonus]) if (typeof r === 'string' && r) records.add(r.toLowerCase());
    };
    for (const f of files) {
      try {
        const l = JSON.parse(readFileSync(f, 'utf8')) as SeenLedger;
        read.push(l);
        for (const it of Object.values(l.items ?? {})) add(it?.item);
      } catch (e) {
        console.warn(`seen items: cannot read ${f}: ${(e as Error).message}`);
      }
    }
    for (const line of T().watcher.lines) add(line.item);
    T().seenCache = { stamp, records, copies: seenCopies(read, T().watcher.lines) };
    return records;
  } catch (e) {
    console.warn(`seen items: ${(e as Error).message}`);
    return T().seenCache?.records ?? new Set();
  }
}

/** The shared stash that goes with a character file (softcore or hardcore), when there is one. */
function sharedStash(characterFile: string, hardcore: boolean): StashSave | undefined {
  // <save>/main/_Name/player.gdc -> <save>/transfer.gst
  const file = join(dirname(dirname(dirname(characterFile))), hardcore ? 'transfer.gsh' : 'transfer.gst');
  if (!existsSync(file)) return undefined;
  try {
    return parseStash(readFileSync(file));
  } catch (e) {
    console.warn(`cannot read ${file}: ${(e as Error).message}`);
    return undefined;
  }
}

/** A saved build or a game save of the player whose request this is. */
function loadBuild(cid: string): { build: Build; saveWarnings: string[] } {
  if (cid.startsWith('saved:')) {
    const e = T().builds.get(cid.slice(6));
    if (!e) throw new HttpError(404, `unknown character ${cid}`);
    // a copy: the request may change it (the difficulty)
    return { build: structuredClone(e.build), saveWarnings: [] };
  }
  const save = parseCharacter(readFileSync(characterFile(cid)));
  return { build: buildFromSave(save), saveWarnings: save.warnings };
}
/** The saved builds and game saves of the player whose request this is, as the character list shows them. */
function ownCharacters() {
  const saved = T().builds.list().map((e) => ({ id: `saved:${e.id}`, source: 'saved' as const, name: e.name, level: e.build.level, className: db?.tag(e.build.classTag) ?? '', hardcore: !!e.build.hardcore, modified: e.saved, from: e.from }));
  return [...saved, ...listCharacters().map(({ file: _f, ...c }) => c)];
}

let factionCache: { db: GameDB; factions: Faction[] } | undefined;

function characterFile(id: string): string {
  const e = listCharacters().find((c) => c.id === id);
  if (!e) throw new HttpError(404, `unknown character ${id}`);
  return e.file;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function needDb(): GameDB {
  if (!db) throw new HttpError(409, dbError || 'Game database not loaded.');
  return db;
}

async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  // read an oversized body to its end without keeping it: leaving the loop early would close the connection before the answer
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size <= MAX_BODY) chunks.push(c as Buffer);
  }
  if (size > MAX_BODY) throw new HttpError(413, 'request too large');
  const s = Buffer.concat(chunks).toString('utf8');
  try {
    // anything but an object (null, a number) is read as nothing sent
    const j: unknown = s ? JSON.parse(s) : {};
    return j !== null && typeof j === 'object' ? j : {};
  } catch {
    throw new HttpError(400, 'request body is not JSON');
  }
}

/** A request body as it is, for a save file. */
async function rawBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size <= max) chunks.push(c as Buffer);
  }
  if (size > max) throw new HttpError(413, 'the file is too large');
  return Buffer.concat(chunks);
}

/** The save file of one of the player's characters, or their shared stash, as a path below their save folder. */
function pathOf(entry: CharEntry, place: Place): string {
  return place.kind === 'shared' ? (entry.hardcore ? 'transfer.gsh' : 'transfer.gst') : entry.id.replace(/^\w+:/, '') + '/player.gdc';
}
function placeOf(v: unknown): Place {
  const pl = v as { kind?: unknown; index?: unknown } | undefined;
  if ((pl?.kind !== 'bag' && pl?.kind !== 'stash' && pl?.kind !== 'shared') || !Number.isInteger(pl.index) || (pl.index as number) < 0) throw new HttpError(400, 'no such place');
  return { kind: pl.kind, index: pl.index as number };
}
/** A stored item as the page shows it: what it is called, its affixes, where it came from. */
function describeStored(d: GameDB, s: Stored) {
  const v = describeSeen(d, { key: copyKey(s.item), item: s.item, first: s.added, last: s.added, places: [] }, () => false);
  return { id: s.id, owner: s.ownerName, origin: s.origin, state: s.state, leaving: s.leaving, stuck: s.stuck, from: s.from, added: s.added, base: s.item.base, name: v.name, rarity: v.rarity, prefix: v.prefix, suffix: v.suffix, stack: v.stack, ref: v.ref };
}

/** Save files, storage and trades: what a server with accounts adds. */
async function vaultApi(v: Vault, a: Accounts, req: IncomingMessage, url: URL): Promise<unknown> {
  const p = url.pathname;
  const me = T().user!;
  const { saveDir, backups } = T();
  const post = req.method === 'POST';
  if (p === '/api/sync/files') return { files: v.files(me.id, saveDir) };
  if (p === '/api/sync/file' && req.method === 'PUT') {
    const out = v.receive(me.id, saveDir, backups, url.searchParams.get('path'), await rawBody(req, MAX_SAVE), itemSize);
    // what the newer save holds goes into the item records, as it does when a save is watched
    if (out.state === 'taken') {
      for (const c of listCharacters()) {
        const stash = join(saveDir, c.hardcore ? 'transfer.gsh' : 'transfer.gst');
        record(c.id, c.file, stash, c.hardcore, statSync(c.file).mtimeMs, existsSync(stash) ? statSync(stash).mtimeMs : 0);
      }
    }
    return out;
  }
  if (p === '/api/sync/file' && req.method === 'DELETE') {
    const path = url.searchParams.get('path') ?? '';
    v.forget(me.id, saveDir, backups, path);
    // a character that is gone is shared with nobody: one sent later under the same name is a new one
    a.dropSharing(me, `local:${path.replace(/\/player\.gdc$/, '')}`);
    return { ok: true };
  }
  if (p === '/api/sync/taken' && post) {
    const sent = (await body(req)) as { path?: unknown; hash?: unknown };
    if (!savePath(sent.path)) throw new HttpError(400, 'that is not a save file this server keeps');
    return { ok: v.taken(me.id, saveDir, sent.path as string, sent.hash) };
  }
  const d = needDb();
  if (p === '/api/storage') return { mine: v.storageOf(me.id).map((s) => describeStored(d, s)), others: v.othersStorage(me.id).map((s) => describeStored(d, s)) };
  if (p === '/api/storage/items') {
    // what lies in one character's bags and stash and in the shared stash, and whether each can be stored
    const entry = listCharacters().find((c) => c.id === url.searchParams.get('id'));
    if (!entry) throw new HttpError(404, 'unknown character');
    const save = parseCharacter(readFileSync(entry.file));
    const out: unknown[] = [];
    const add = (place: Place, label: string, list: SaveItem[]) => {
      for (const it of list) {
        if (!it.base) continue;
        const seen = describeSeen(d, { key: copyKey(it), item: it, first: 0, last: 0, places: [] }, () => false);
        out.push({ place, label, key: sameCopyKey(it), x: it.x ?? 0, y: it.y ?? 0, base: it.base, name: seen.name, rarity: seen.rarity, prefix: seen.prefix, suffix: seen.suffix, stack: seen.stack, ref: seen.ref, problem: storeProblem(it) });
      }
    };
    save.inventory?.sacks.forEach((list, index) => add({ kind: 'bag', index }, `Bag ${index + 1}`, list));
    save.stash?.forEach((t, index) => add({ kind: 'stash', index }, `Stash, tab ${index + 1}`, t.items));
    sharedStash(entry.file, entry.hardcore)?.tabs.forEach((t, index) => add({ kind: 'shared', index }, `Shared stash, tab ${index + 1}`, t.items));
    return { items: out };
  }
  if (p === '/api/storage/put' && post) {
    const sent = (await body(req)) as { id?: unknown; place?: unknown; key?: unknown; x?: unknown; y?: unknown };
    const entry = listCharacters().find((c) => c.id === sent.id);
    if (!entry) throw new HttpError(404, 'unknown character');
    if (typeof sent.key !== 'string' || typeof sent.x !== 'number' || typeof sent.y !== 'number') throw new HttpError(400, 'which item is not well formed');
    const place = placeOf(sent.place);
    return { id: v.put(me.id, saveDir, backups, pathOf(entry, place), place, { key: sent.key, x: sent.x, y: sent.y }, entry.name, itemSize) };
  }
  if (p === '/api/storage/take' && post) {
    const sent = (await body(req)) as { item?: unknown; id?: unknown; place?: unknown };
    const entry = listCharacters().find((c) => c.id === sent.id);
    if (!entry) throw new HttpError(404, 'unknown character');
    if (!Number.isInteger(sent.item)) throw new HttpError(400, 'which stored item is not well formed');
    const place = placeOf(sent.place);
    const it = v.take(me.id, saveDir, backups, sent.item as number, pathOf(entry, place), place, itemSize);
    return { ok: true, x: it.x, y: it.y };
  }
  if (p === '/api/trades' && post) {
    const sent = (await body(req)) as { to?: unknown; give?: unknown; want?: unknown; note?: unknown };
    const to = typeof sent.to === 'string' ? a.userNamed(sent.to) : undefined;
    if (!to) throw new HttpError(404, 'no such player');
    return { id: v.offer(me.id, to.id, sent.give ?? [], sent.want ?? [], sent.note) };
  }
  if (p === '/api/trades/answer' && post) {
    const sent = (await body(req)) as { id?: unknown; answer?: unknown };
    return { state: v.answer(me.id, sent.id, sent.answer) };
  }
  if (p === '/api/trades') return { trades: v.trades(me.id).map((t) => ({ ...t, give: t.give.map((s) => describeStored(d, s)), want: t.want.map((s) => describeStored(d, s)) })) };
  throw new HttpError(404, 'not found');
}

async function api(req: IncomingMessage, url: URL): Promise<unknown> {
  const p = url.pathname;
  if (/^\/api\/(sync|storage|trades)(\/|$)/.test(p)) {
    if (!vault || !accounts || !T().user) throw new HttpError(404, 'this server has no accounts');
    return vaultApi(vault, accounts, req, url);
  }
  if (p === '/api/status') {
    // with accounts the server's own folders are nobody's business but the admin's at the machine
    if (accounts) return { ready: !!db, error: dbError, config: { gameDir: '', saveDir: '' }, databases: [], accounts: true };
    return { ready: !!db, error: dbError, config: { ...config, ssh: config.ssh ? { ...config.ssh } : undefined }, databases: db?.sources ?? [] };
  }
  if (accounts && (p === '/api/config' || p === '/api/ssh/pull')) throw new HttpError(403, 'On a server with accounts the sources are set in its config file.');
  if (p === '/api/config' && req.method === 'POST') {
    // Sources decide which files this machine reads and which host it copies saves from: see access.ts for who may change them.
    const problem = sourcesChangeProblem({ from: req.socket.remoteAddress ?? '', host: req.headers.host ?? '', origin: req.headers.origin }, config);
    if (problem) throw new HttpError(403, problem);
    const sent = (await body(req)) as Partial<Config>;
    const next: Partial<Config> = {};
    if (sent.gameDir !== undefined) next.gameDir = sent.gameDir;
    if (sent.saveDir !== undefined) next.saveDir = sent.saveDir;
    for (const k of ['gameDir', 'saveDir'] as const) if (sent[k] !== undefined && typeof sent[k] !== 'string') throw new HttpError(400, `${k} must be a string`);
    if (sent.ssh !== undefined) {
      const h = sent.ssh as unknown;
      // null clears the SSH source
      if (h !== null && (typeof h !== 'object' || typeof (h as SshSource).host !== 'string' || typeof (h as SshSource).user !== 'string' || typeof (h as SshSource).saveDir !== 'string')) throw new HttpError(400, 'ssh must be { host, user, saveDir } or null');
      if (h !== null) {
        const s = h as SshSource;
        if (s.port !== undefined && !(Number.isInteger(s.port) && s.port > 0 && s.port < 65536)) throw new HttpError(400, 'ssh.port must be a port number');
        if (s.keyFile !== undefined && (typeof s.keyFile !== 'string' || s.keyFile.startsWith('-'))) throw new HttpError(400, 'ssh.keyFile must be a file path');
        if (!/^\w[\w.-]*$/.test(s.host) || (s.user && !/^\w[\w.@-]*$/.test(s.user))) throw new HttpError(400, 'ssh host or user has characters that are not allowed');
      }
      next.ssh = (h as SshSource | null) ?? undefined;
    }
    const gameChanged = next.gameDir !== undefined && next.gameDir !== config.gameDir;
    config = { ...config, ...next };
    saveConfig(config);
    if (gameChanged) openDb();
    return { ok: true, ready: !!db, error: dbError };
  }
  if (p === '/api/layout/masteries') return layout().masteries;
  if (p === '/api/layout/devotions') return layout().devotions;
  if (p === '/api/characters') {
    const own = ownCharacters();
    if (!accounts || !T().user) return own;
    // what others let this player see: read from their folder, shown with their name
    const me = T().user!;
    const mine = new Set(accounts.sharedBy(me));
    const theirs: unknown[] = [];
    const lists = new Map<number, ReturnType<typeof ownCharacters>>();
    for (const sh of accounts.sharedWith(me)) {
      const owner = accounts.user(sh.owner);
      if (!owner) continue;
      if (!lists.has(owner.id)) lists.set(owner.id, current.run(tenantOf(owner), ownCharacters));
      const c = lists.get(owner.id)!.find((x) => x.id === sh.char);
      if (c) theirs.push({ ...c, id: `shared:${owner.id}:${c.id}`, name: `${c.name} (${owner.name})`, source: 'shared', owner: owner.name, from: undefined });
    }
    return [...own.map((c) => (mine.has(c.id) ? { ...c, shared: true } : c)), ...theirs];
  }
  if (p === '/api/shares') {
    if (!accounts || !T().user) throw new HttpError(404, 'this server has no accounts');
    const me = T().user!;
    if (req.method === 'POST') {
      const sent = (await body(req)) as { id?: unknown; everyone?: unknown; users?: unknown };
      if (typeof sent.id !== 'string' || !ownCharacters().some((c) => c.id === sent.id)) throw new HttpError(404, 'unknown character');
      if (sent.users !== undefined && (!Array.isArray(sent.users) || sent.users.length > 200 || sent.users.some((u) => typeof u !== 'string'))) throw new HttpError(400, 'users must be a list of names');
      accounts.setSharing(me, sent.id, sent.everyone === true, (sent.users as string[] | undefined) ?? []);
      return accounts.sharing(me, sent.id);
    }
    return accounts.sharing(me, url.searchParams.get('id') ?? '');
  }
  if (p === '/api/builds' && req.method === 'POST') {
    const raw = await body(req);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new HttpError(400, 'expected { name, build }');
    const sent = raw as { name?: unknown; build?: unknown; from?: unknown; id?: unknown; unique?: unknown };
    let name = typeof sent.name === 'string' ? sent.name.trim() : '';
    if (!name || name.length > 80) throw new HttpError(400, 'name must be 1 to 80 characters');
    // a copy made by the app itself (autosave, duplicate) gets a number when the name is taken
    if (sent.unique === true && sent.id === undefined) name = T().builds.freeName(name);
    const problem = buildProblem(sent.build);
    if (problem) throw new HttpError(400, problem);
    if (sent.id !== undefined && (typeof sent.id !== 'string' || !T().builds.get(sent.id.replace(/^saved:/, '')))) throw new HttpError(404, 'unknown saved build');
    if (accounts && sent.id === undefined && T().builds.list().length >= 500) throw new HttpError(409, 'there are 500 saved builds here already; delete some first');
    const e = T().builds.put(name, sent.build as Build, typeof sent.from === 'string' ? sent.from.slice(0, 80) : undefined, typeof sent.id === 'string' ? sent.id.replace(/^saved:/, '') : undefined);
    return { id: `saved:${e.id}`, name: e.name };
  }
  if (p === '/api/compare' && req.method === 'POST') {
    const sent = (await body(req)) as { columns?: unknown } | null;
    const cols = sent?.columns;
    if (!Array.isArray(cols) || cols.length > 24 || cols.some((c) => typeof c !== 'string' || c.length > 300)) throw new HttpError(400, 'columns must be a list of at most 24 character ids');
    T().builds.setColumns(cols as string[]);
    return { ok: true };
  }
  if (p === '/api/compare') return { columns: T().builds.columns() };
  if (p === '/api/pins' && req.method === 'POST') {
    const sent = (await body(req)) as { record?: unknown; on?: unknown } | null;
    if (typeof sent?.record !== 'string' || typeof sent.on !== 'boolean') throw new HttpError(400, 'record must be an item record and on true or false');
    const wanted = sent.record.toLowerCase();
    // only what the item database knows; unpinning also works for a record a game update took away
    const e = items().find((i) => i.record.toLowerCase() === wanted);
    if (!e && sent.on) throw new HttpError(404, 'unknown item record');
    return { pins: T().pins.set(e ? { record: e.record, name: e.name, type: e.subtype || e.type, rarity: e.rarity, level: e.level } : { record: sent.record.slice(0, 300), name: '', type: '', rarity: '', level: 0 }, sent.on) };
  }
  if (p === '/api/pins') return { pins: T().pins.list() };
  if (p === '/api/builds' && req.method === 'DELETE') {
    const bid = (url.searchParams.get('id') ?? '').replace(/^saved:/, '');
    if (!T().builds.remove(bid)) throw new HttpError(404, 'unknown saved build');
    if (accounts && T().user) accounts.dropSharing(T().user!, `saved:${bid}`);
    return { ok: true };
  }
  if (p === '/api/character') {
    const d = needDb();
    const cid = url.searchParams.get('id') ?? '';
    const shared = /^shared:(\d+):(.+)$/s.exec(cid);
    let loaded: { build: Build; saveWarnings: string[] };
    if (shared) {
      // another player's character: only when they share it with this one, and only to look at
      const owner = accounts?.user(Number(shared[1]));
      if (!accounts || !owner || !T().user || !accounts.maySee(T().user!, owner.id, shared[2])) throw new HttpError(404, `unknown character ${cid}`);
      loaded = current.run(tenantOf(owner), () => loadBuild(shared[2]));
    } else loaded = loadBuild(cid);
    const { build, saveWarnings } = loaded;
    const diff = url.searchParams.get('difficulty');
    if (diff !== null) {
      const d = Number(diff);
      if (![0, 1, 2].includes(d)) throw new HttpError(400, 'difficulty must be 0, 1 or 2');
      build.difficulty = d;
    }
    const sim = simulate(d, build);
    return { build, sim, moved: movedOf(d, build, sim), saveWarnings };
  }
  if (p === '/api/simulate' && req.method === 'POST') {
    const b = await body(req);
    const problem = buildProblem(b);
    if (problem) throw new HttpError(400, problem);
    const d = needDb();
    const sim = simulate(d, b as Build);
    // with `moved`, also the numbers after the build's priority list has taken the points past a cap
    return url.searchParams.get('moved') === '1' ? { sim, moved: movedOf(d, b as Build, sim) } : sim;
  }
  if (p === '/api/set/equip' && req.method === 'POST') {
    // every item of a set on a build: which slots change, and what of the old attachments does not fit
    const sent = (await body(req)) as { build?: unknown; set?: unknown; keep?: unknown };
    const problem = buildProblem(sent?.build);
    if (problem) throw new HttpError(400, problem);
    const d = needDb();
    if (typeof sent.set !== 'string' || !d.get(sent.set)?.setMembers) throw new HttpError(404, 'unknown set');
    return equipSet(d, sent.build as Build, sent.set, sent.keep !== false);
  }
  if (p === '/api/set') {
    const d = needDb();
    const set = url.searchParams.get('record') ?? '';
    if (!d.get(set)?.setMembers) throw new HttpError(404, 'unknown set');
    return setMembers(d, set);
  }
  if (p === '/api/bosses') return bossList(needDb());
  if (p === '/api/boss' && req.method === 'POST') {
    const sent = (await body(req)) as { build?: unknown; record?: unknown; level?: unknown };
    const problem = buildProblem(sent?.build);
    if (problem) throw new HttpError(400, problem);
    if (typeof sent.record !== 'string' || typeof sent.level !== 'number' || !Number.isFinite(sent.level)) throw new HttpError(400, 'record must be a string and level a number');
    const d = needDb();
    if (d.classOf(sent.record) !== 'Monster') throw new HttpError(404, 'unknown boss');
    // the numbers the rest of the app shows: after the build's priority list has taken the points past a cap
    const plain = simulate(d, sent.build as Build);
    return bossFight(d, movedOf(d, sent.build as Build, plain)?.sim ?? plain, sent.record, sent.level);
  }
  if (p === '/api/priority' && req.method === 'POST') {
    // what the build's priority list would do with the points gear has pushed past a cap
    const b = await body(req);
    const problem = buildProblem(b);
    if (problem) throw new HttpError(400, problem);
    const d = needDb();
    const sim = simulate(d, b as Build);
    const moved = rebalance(d, b as Build, sim);
    return { over: overCap(sim), moves: moved?.moves ?? [], left: moved?.left ?? 0, skills: moved?.build.skills };
  }
  if (p === '/api/live') return live(url.searchParams.get('id') ?? '');
  if (p === '/api/live/record') {
    const id = url.searchParams.get('id') ?? '';
    characterFile(id);
    const since = Number(url.searchParams.get('since') ?? 0);
    if (!Number.isFinite(since)) throw new HttpError(400, 'since must be a time in ms');
    const r = recordOf(id);
    return { ...liveRecord(needDb(), r.ledger, since), watcher: r.watcher || undefined, watcherError: (id.startsWith('ssh:') && T().watcher.error) || undefined };
  }
  if (p === '/api/candidates' && req.method === 'POST') {
    const sent = (await body(req)) as { build?: unknown; source?: unknown; keepAttachments?: unknown; slot?: unknown; gone?: unknown } | null;
    const problem = buildProblem(sent?.build);
    if (problem) throw new HttpError(400, problem);
    if (typeof sent?.source !== 'string') throw new HttpError(400, 'source must be the id of a game save');
    if (sent.slot !== undefined && !(SLOTS as readonly unknown[]).includes(sent.slot)) throw new HttpError(400, 'slot must be an equipment slot');
    if (sent.gone !== undefined && (typeof sent.gone !== 'number' || !Number.isFinite(sent.gone))) throw new HttpError(400, 'gone must be a time in ms');
    const file = characterFile(sent.source);
    // the time of the bytes that are read, taken before the long scan
    const modified = statSync(file).mtimeMs;
    const save = parseCharacter(readFileSync(file));
    // with `gone`, also what the record saw leave since then: found and sold again, or let go
    const left: FoundItem[] = sent.gone === undefined ? [] : goneItems(recordOf(sent.source).ledger, sent.gone).map((g) => ({ where: 'gone', tab: 0, ref: g.ref, place: g.place }));
    return { ...(await candidates(needDb(), sent.build as Build, [...foundItems(save, sharedStash(file, !!save.hardcore)), ...left], { keepAttachments: sent.keepAttachments === true, slot: sent.slot as Slot | undefined })), source: sent.source, modified };
  }
  if (p === '/api/items/search' && req.method === 'POST') {
    const q = await body(req);
    const problem = queryProblem(q);
    if (problem) throw new HttpError(400, problem);
    const mine = ownedRecords();
    const before = seenRecords();
    const r = searchItems(items(), q as ItemQuery, mine, before);
    // who holds each of the items shown, and which were held once and are not now
    const owned: Record<string, string[]> = {};
    const seen: string[] = [];
    // how many copies of each shown item the records hold
    const seenCount: Record<string, number> = {};
    const copies = seenByBase();
    for (const e of r.items) {
      const by = mine.get(e.record.toLowerCase());
      if (by) owned[e.record] = [...by];
      else if (before.has(e.record.toLowerCase())) seen.push(e.record);
      const n = copies.get(e.record.toLowerCase())?.length;
      if (n) seenCount[e.record] = n;
    }
    return { ...r, owned, seen, seenCount };
  }
  if (p === '/api/items/seen') {
    // every copy of one item the records hold, as it was: affixes, what was on it, when, and whether a save holds it now
    const d = needDb();
    return (seenByBase().get((url.searchParams.get('record') ?? '').toLowerCase()) ?? []).map((c) => describeSeen(d, c, heldNow));
  }
  if (p === '/api/factions') {
    // the factions that sell something, and with `id` that character's standing with each
    const d = needDb();
    if (factionCache?.db !== d) factionCache = { db: d, factions: factionStock(d).factions };
    const { factions } = factionCache;
    let id = url.searchParams.get('id') ?? '';
    // a saved build stands where the save it was made from stands
    if (id.startsWith('saved:')) id = T().builds.list().find((e) => `saved:${e.id}` === id)?.from ?? '';
    const entry = id ? listCharacters().find((c) => c.id === id) : undefined;
    if (!entry) return { factions };
    const save = parseCharacter(readFileSync(entry.file));
    return { factions, character: save.name, renown: save.factions ? renown(d, save.factions, factions) : undefined };
  }
  if (p === '/api/ascend/info') {
    const classes = (url.searchParams.get('classes') ?? '').split('|').filter(Boolean);
    return ascendInfo(needDb(), url.searchParams.get('record') ?? '', classes);
  }
  if (p === '/api/roll/info') return rollInfo(needDb(), url.searchParams.get('record') ?? '');
  if (p === '/api/roll' && req.method === 'POST') {
    const sent = (await body(req)) as { record?: unknown; prefix?: unknown; suffix?: unknown };
    for (const k of ['prefix', 'suffix'] as const) if (sent[k] !== undefined && typeof sent[k] !== 'string') throw new HttpError(400, `${k} must be a string`);
    if (typeof sent.record !== 'string') throw new HttpError(400, 'record must be a string');
    try {
      return rollDrop(needDb(), sent.record, { prefix: sent.prefix as string | undefined, suffix: sent.suffix as string | undefined });
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  }
  if (p === '/api/save/places') {
    const entry = listCharacters().find((c) => c.id === url.searchParams.get('id'));
    if (!entry) throw new HttpError(404, 'unknown character');
    const size = itemSize(url.searchParams.get('record') ?? '');
    if (!size) throw new HttpError(400, 'the size of that item is not known');
    return { places: places(entry.file, join(dirname(dirname(dirname(entry.file))), entry.hardcore ? 'transfer.gsh' : 'transfer.gst'), size, itemSize), problem: saveEditProblem(req) };
  }
  if (p === '/api/save/add' && req.method === 'POST') {
    const problem = saveEditProblem(req);
    if (problem) throw new HttpError(403, problem);
    const sent = (await body(req)) as { id?: unknown; place?: { kind?: unknown; index?: unknown }; item?: { base?: unknown; prefix?: unknown; suffix?: unknown; stack?: unknown; seenKey?: unknown } };
    const entry = listCharacters().find((c) => c.id === sent.id);
    if (!entry) throw new HttpError(404, 'unknown character');
    const kind = sent.place?.kind;
    const index = sent.place?.index;
    if ((kind !== 'bag' && kind !== 'stash' && kind !== 'shared') || !Number.isInteger(index) || (index as number) < 0) throw new HttpError(400, 'no such place');
    const it = sent.item ?? {};
    if (typeof it.base !== 'string' || (it.prefix !== undefined && typeof it.prefix !== 'string') || (it.suffix !== undefined && typeof it.suffix !== 'string')) throw new HttpError(400, 'the item is not well formed');
    const d = needDb();
    // only what the game itself hands out: an item of the item list, with affixes a drop of it can have
    const known = items().find((e) => e.record.toLowerCase() === (it.base as string).toLowerCase());
    if (!known || known.type === 'prefix' || known.type === 'suffix' || known.type === 'augment') throw new HttpError(400, 'that is not an item that can be added');
    const info = rollInfo(d, known.record);
    // a copy the records have seen comes back as it was: its own affixes and its own rolls, and only when no save holds it
    let again: SeenCopy | undefined;
    if (it.seenKey !== undefined) {
      again = typeof it.seenKey === 'string' ? seenByBase().get(known.record.toLowerCase())?.find((c) => c.key === it.seenKey) : undefined;
      if (!again) throw new HttpError(404, 'the records have no such copy of this item');
      if (heldNow(again.item)) throw new HttpError(409, 'a save still holds that copy');
      if (vault && T().user && vault.movedOut(T().user!.id, again.item)) throw new HttpError(409, 'that copy went into storage or a trade: it is not lost, so it is not made again');
      // a save that could not be read may be the one that holds it
      if (T().ownedCache?.failed !== false) throw new HttpError(409, 'not every save could be read just now, so it is not known that no save holds that copy; try again');
    }
    const prefix = again ? again.item.prefix : ((it.prefix as string | undefined) ?? '').toLowerCase();
    const suffix = again ? again.item.suffix : ((it.suffix as string | undefined) ?? '').toLowerCase();
    // what a save once held needs no drop table to allow it
    if (!again) {
      if (prefix && !info.prefixes.some((a) => a.record === prefix)) throw new HttpError(400, 'no drop of this item has that prefix');
      if (suffix && !info.suffixes.some((a) => a.record === suffix)) throw new HttpError(400, 'no drop of this item has that suffix');
    }
    try {
      if (!again) rollDrop(d, known.record, { prefix: prefix || 'none', suffix: suffix || 'none' });
    } catch {
      throw new HttpError(400, prefix || suffix ? 'no drop of this item has that prefix and suffix together' : 'no drop of this item comes without a prefix or suffix: roll it first');
    }
    const stack = again ? Math.min(again.item.stack || 1, info.maxStack) : it.stack === undefined ? 1 : it.stack;
    if (!Number.isInteger(stack) || (stack as number) < 1 || (stack as number) > info.maxStack) throw new HttpError(400, `the stack has to be from 1 to ${info.maxStack}`);
    const root = entry.source === 'ssh' ? T().mirror : T().saveDir;
    if (entry.source === 'ssh' && !T().ssh) throw new HttpError(400, 'No SSH source configured.');
    const rel = kind === 'shared' ? (entry.hardcore ? 'transfer.gsh' : 'transfer.gst') : entry.id.replace(/^\w+:/, '') + '/player.gdc';
    if (vault && T().user) {
      // with accounts the save here is a copy: it is changed here, and the change waits to be taken to the player's machine
      try {
        const file = join(root, rel);
        const added = addItem(readFileSync(file), { kind, index } as Place, blankItem(str(d.get(known.record)?._path) || known.record, { prefix, suffix, stack: stack as number, ...(again ? { seed: again.item.seed, modifier: again.item.modifier, transmute: again.item.transmute } : {}) }), itemSize, undefined, !!again);
        const backup = join(T().backups, new Date().toISOString().replace(/[:.]/g, '-'), rel);
        mkdirSync(dirname(backup), { recursive: true });
        writeFileSync(backup, readFileSync(file));
        writeFileSync(`${file}.new`, added.data);
        renameSync(`${file}.new`, file);
        vault.noteAdded(T().user!.id, rel, added.item, { kind, index } as Place, !again);
        return { ok: true, name: known.name, x: added.item.x, y: added.item.y, seed: added.item.seed, backup: '' };
      } catch (e) {
        throw new HttpError(409, (e as Error).message);
      }
    }
    try {
      const done = await addToSave({ root, rel, ssh: entry.source === 'ssh' ? T().ssh : undefined }, { kind, index } as Place, blankItem(str(d.get(known.record)?._path) || known.record, { prefix, suffix, stack: stack as number, ...(again ? { seed: again.item.seed, modifier: again.item.modifier, transmute: again.item.transmute } : {}) }), itemSize, T().backups, !!again);
      console.log(`save edit: added ${known.record} to ${entry.id} ${kind} ${index}; old file kept at ${done.backup}`);
      return { ok: true, name: known.name, x: done.item.x, y: done.item.y, seed: done.item.seed, backup: done.backup, remoteBackup: done.remoteBackup };
    } catch (e) {
      throw new HttpError(409, (e as Error).message);
    }
  }
  if (p === '/api/items/skills') return skillOptions(items());
  if (p === '/api/items/attrs') return attrOptions(items());
  if (p === '/api/ssh/pull' && req.method === 'POST') {
    const ssh = T().ssh;
    if (!ssh) throw new HttpError(400, 'No SSH source configured.');
    return pullSaves(ssh, T().mirror);
  }
  throw new HttpError(404, 'not found');
}

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };
const DIST = resolve('dist');

/**
 * The sync program and its installers, for the machine a player's game runs on. They hold nothing secret and are
 * fetched by curl and PowerShell on a machine that is not signed in, so no sign-in is asked: only these names are served.
 */
const DOWNLOADS = new Set(['grimsim_sync.py', 'grimsim-sync.service', 'install.sh', 'install.ps1']);
const DOWNLOAD_DIR = resolve(process.env.GRIMSIM_SYNC_DIR ?? 'tools/sync');
function serveDownload(url: URL, res: ServerResponse): void {
  const name = url.pathname.slice('/download/'.length);
  const file = join(DOWNLOAD_DIR, name);
  if (!DOWNLOADS.has(name) || !existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache' }).end(readFileSync(file));
}

function serveStatic(url: URL, res: ServerResponse): void {
  let path = '/';
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    // malformed escape: serve the app shell
  }
  let rel = normalize(path).replace(/^([/\\])+/, '');
  if (!rel || !existsSync(join(DIST, rel)) || statSync(join(DIST, rel)).isDirectory()) rel = 'index.html';
  const file = join(DIST, rel);
  if (!file.startsWith(DIST) || !existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('UI not built. Run: npm run build');
    return;
  }
  const html = extname(file) === '.html';
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    // the page loads nothing from anywhere else, and no other page can frame it
    ...(html ? { 'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'", 'cache-control': 'no-cache' } : {}),
  }).end(readFileSync(file));
}

/** The address a request comes from: behind a proxy that is trusted (GRIMSIM_TRUST_PROXY=1, e.g. a Cloudflare tunnel) the one it reports. */
function addressOf(req: IncomingMessage): string {
  const told = process.env.GRIMSIM_TRUST_PROXY === '1' ? req.headers['cf-connecting-ip'] ?? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '';
  return (typeof told === 'string' && told) || req.socket.remoteAddress || '';
}
const COOKIE = 'grimsim';
function cookieOf(req: IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return undefined;
}
function setCookie(req: IncomingMessage, res: ServerResponse, token: string, expires: number): void {
  // over https (the tunnel says so) the cookie is only ever sent over https
  const secure = process.env.GRIMSIM_TRUST_PROXY === '1' || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('set-cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor((expires - Date.now()) / 1000))}${secure}`);
}
/** A request that changes something has to come from the app's own page: a browser says which page is asking. */
function ownPage(req: IncomingMessage): boolean {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  try {
    return new URL(req.headers.origin ?? '').host.toLowerCase() === (req.headers.host ?? '').trim().toLowerCase();
  } catch {
    return false;
  }
}
/** Who is asking, on a server with accounts: a signed-in browser, or the sync program with its key. */
function signedIn(req: IncomingMessage): User | undefined {
  if (!accounts) return undefined;
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return accounts.byKey(auth.slice(7).trim());
  const user = accounts.session(cookieOf(req));
  if (user && !ownPage(req)) throw new HttpError(403, 'this request did not come from the grimsim page');
  // the page says whose it is: when another player has since signed in in this browser (another tab), nothing of theirs is touched
  const page = req.headers['x-grimsim-user'];
  if (user && typeof page === 'string' && page.toLowerCase() !== user.name.toLowerCase()) throw new HttpError(412, 'another player has signed in in this browser');
  return user;
}
const publicUser = (u: User) => ({ name: u.name, admin: u.admin });

/** Signing in and out, and what an account holds besides characters. Only on a server with accounts. */
async function accountApi(a: Accounts, req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
  const p = url.pathname;
  const post = req.method === 'POST';
  if (p === '/api/auth/login' && post) {
    if (!ownPage(req)) throw new HttpError(403, 'this request did not come from the grimsim page');
    const sent = (await body(req)) as { name?: unknown; password?: unknown };
    const user = await a.login(sent.name, sent.password, addressOf(req));
    const s = a.startSession(user);
    setCookie(req, res, s.token, s.expires);
    return { user: publicUser(user) };
  }
  if (p === '/api/auth/signup' && post) {
    if (!ownPage(req)) throw new HttpError(403, 'this request did not come from the grimsim page');
    const sent = (await body(req)) as { name?: unknown; password?: unknown; invite?: unknown };
    const user = await a.signup(sent.name, sent.password, sent.invite, addressOf(req));
    console.log(`accounts: ${user.name} signed up${user.admin ? ' (admin)' : ''}`);
    const s = a.startSession(user);
    setCookie(req, res, s.token, s.expires);
    return { user: publicUser(user) };
  }
  if (p === '/api/auth/logout' && post) {
    if (!ownPage(req)) throw new HttpError(403, 'this request did not come from the grimsim page');
    a.endSession(cookieOf(req));
    setCookie(req, res, '', 0);
    return { ok: true };
  }
  const user = signedIn(req);
  if (!user) throw new HttpError(401, 'sign in first');
  // the sync program's key is for saves only: the account itself is managed from a signed-in page
  if (req.headers.authorization) throw new HttpError(403, 'a sync key cannot manage the account');
  if (p === '/api/auth/password' && post) {
    const sent = (await body(req)) as { old?: unknown; next?: unknown };
    await a.setPassword(user, sent.old, sent.next);
    const s = a.startSession(user);
    setCookie(req, res, s.token, s.expires);
    return { ok: true };
  }
  if (p === '/api/account/users') return a.users().map((u) => (user.admin ? { name: u.name, admin: u.admin, created: u.created } : { name: u.name }));
  if (p === '/api/account/invites') {
    if (!user.admin) throw new HttpError(403, 'only an admin can invite');
    if (post) {
      const sent = (await body(req)) as { note?: unknown };
      return { code: a.invite(user, typeof sent.note === 'string' ? sent.note : ''), invites: a.invites() };
    }
    if (req.method === 'DELETE') {
      if (!a.revokeInvite(Number(url.searchParams.get('id')))) throw new HttpError(404, 'no unused invite with that number');
      return { invites: a.invites() };
    }
    return { invites: a.invites() };
  }
  if (p === '/api/account/keys') {
    if (post) {
      const sent = (await body(req)) as { name?: unknown };
      return { key: a.syncKey(user, sent.name), keys: a.syncKeys(user) };
    }
    if (req.method === 'DELETE' && !a.dropSyncKey(user, Number(url.searchParams.get('id')))) throw new HttpError(404, 'no such key');
    return { keys: a.syncKeys(user) };
  }
  throw new HttpError(404, 'not found');
}

if (accounts && accounts.count() === 0) {
  // nobody yet: one invite for whoever sets the server up, shown here and nowhere else
  accounts.db.prepare('DELETE FROM invites WHERE by IS NULL AND used_by IS NULL').run();
  console.log(`accounts: no players yet. Sign up as the admin with this invite code: ${accounts.invite(undefined, 'first account')}`);
}

const server = createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('x-frame-options', 'DENY');
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname.startsWith('/download/')) return serveDownload(url, res);
    if (!url.pathname.startsWith('/api/')) return serveStatic(url, res);
    res.setHeader('cache-control', 'no-store');
    if (url.pathname === '/api/auth/me') {
      const user = signedIn(req);
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ accounts: !!accounts, user: user && publicUser(user) }));
    }
    let tenant = solo;
    if (accounts) {
      if (url.pathname.startsWith('/api/auth/') || url.pathname.startsWith('/api/account/')) {
        const out = await accountApi(accounts, req, res, url);
        return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
      }
      const user = signedIn(req);
      if (!user) throw new HttpError(401, 'sign in first');
      // the sync program's key reaches the save sync and nothing else
      if (req.headers.authorization && !url.pathname.startsWith('/api/sync/')) throw new HttpError(403, 'a sync key is for syncing saves only');
      tenant = tenantOf(user);
    }
    await current.run(tenant!, () => handle(req, res, url));
  } catch (e) {
    const status = e instanceof HttpError || e instanceof AccountError || e instanceof VaultError ? e.status : 500;
    if (status === 500) console.error(e);
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: status === 500 && accounts ? 'something went wrong on the server' : (e as Error).message }));
  }
});

async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  {
    if (url.pathname === '/api/tex') {
      // game art, converted to PNG on first use
      let png: Buffer | undefined;
      try {
        png = assets?.png(url.searchParams.get('p') ?? '');
      } catch (e) {
        console.error(`texture ${url.searchParams.get('p')}: ${(e as Error).message}`);
      }
      if (!png) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('no such texture');
      return void res.writeHead(200, { 'content-type': 'image/png', 'cache-control': `${accounts ? 'private' : 'public'}, max-age=86400` }).end(png);
    }
    if (url.pathname === '/api/sync/file' && req.method === 'GET' && vault) {
      // a save file as it is here, to be put on the player's machine
      const data = vault.read(T().saveDir, url.searchParams.get('path') ?? '');
      return void res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment' }).end(data);
    }
    const out = await api(req, url);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  }
}

// Loopback unless the config or HOST says otherwise. Without accounts there is no sign-in, so only open it to a network you trust.
server.on('error', (e) => {
  console.error(`grimsim could not listen on ${config.host}:${config.port}: ${e.message}`);
  process.exit(1);
});
server.listen(config.port, config.host, () => console.log(`grimsim listening on http://${config.host}:${config.port}`));
