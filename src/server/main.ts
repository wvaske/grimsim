import { movedOf, overCap, rebalance } from '../core/priority.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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
import { blankItem, type Place } from '../core/save/insert.ts';
import { texSize } from '../core/tex.ts';
import { str } from '../core/gamedb.ts';
import { addToSave, places } from './savewrite.ts';

let config = loadConfig();
let db: GameDB | undefined;
let dbError = '';
const REMOTE_MIRROR = resolve('.cache/remote-save');
/** Builds saved from the app. `data/` is not in git, like the saves and game files. */
const builds = new BuildStore(resolve(process.env.GRIMSIM_BUILDS ?? 'data/builds'));
/** What has been seen of each watched character's items, kept for good. Not in git either. */
const ledgers = new LedgerStore(resolve(process.env.GRIMSIM_RECORD ?? 'data/record'));
/** Items the player is after. */
const pins = new PinStore(resolve(process.env.GRIMSIM_PINS ?? 'data/pins.json'));
/** A copy of the record the watcher keeps on the game's machine, when there is one. */
const watcher = new WatcherMirror(resolve('.cache/remote-watch/items.jsonl'));
const WATCHER_EVERY = 60 * 1000;
const joined = new Map<string, { stamp: string; ledger: Ledger; watcher: number }>();
/**
 * A character's item record. For a save on the other machine with a watcher there: the app's own
 * record up to where the watcher's begins, then the watcher's, which misses no save.
 */
function recordOf(id: string): { ledger: Ledger; watcher: number } {
  const own = ledgers.get(id);
  if (id.startsWith('ssh:')) watcher.load();
  const entry = id.startsWith('ssh:') && watcher.lines.length ? listCharacters().find((c) => c.id === id) : undefined;
  if (!entry) return { ledger: own, watcher: 0 };
  const stamp = `${watcher.version}:${own.stamp}:${own.events.length}:${entry.name}:${entry.hardcore}`;
  let j = joined.get(id);
  if (j?.stamp !== stamp) {
    const theirs = ledgerFromWatcher(watcher.lines, entry);
    // the newest save the fetched record tells of: what the app saw after it stands until the record catches up
    const through = watcher.lines.reduce((a, l) => Math.max(a, l.t), 0);
    j = { stamp, ledger: joinLedgers(own, theirs, through), watcher: theirs.started };
    joined.set(id, j);
  }
  return { ledger: j.ledger, watcher: j.watcher };
}
const MAX_BODY = 2 * 1024 * 1024;
/** Copies of save files as they were before the app changed them. Not in git. */
const BACKUPS = resolve(process.env.GRIMSIM_BACKUPS ?? 'data/backups');

const sizes = new Map<string, [number, number] | undefined>();
/** How many inventory cells an item takes, from its picture (32 pixels a cell). */
function itemSize(base: string): [number, number] | undefined {
  const k = base.toLowerCase();
  if (!sizes.has(k)) {
    const r = db?.get(k);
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
          const c = parseCharacter(readFileSync(file));
          out.push({ id: `${source}:${group}/${d}`, source, file, name: c.name, level: c.bio?.level ?? c.level, className: db?.tag(c.classTag) ?? '', hardcore: !!c.hardcore, modified: statSync(file).mtimeMs });
        } catch (e) {
          console.warn(`cannot read ${file}: ${(e as Error).message}`);
        }
      }
    }
  };
  if (config.saveDir) scan(config.saveDir, 'local');
  if (existsSync(REMOTE_MIRROR)) scan(REMOTE_MIRROR, 'ssh');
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
const watches = new Map<string, Watch>();
const LIVE_EVERY = 5000;
/** How long the server keeps looking at a save by itself after the last page asked and the last write. */
const KEEP_WATCHING = 30 * 60 * 1000;

/** Note in the character's item record what a newly written save holds. A save that cannot be read just now is tried again at the next look. */
function record(id: string, file: string, stashFile: string, hardcore: boolean, modified: number, stashModified: number): void {
  try {
    const l = ledgers.get(id);
    const read = `${modified}:${stashModified}`;
    if (l.stamp === read) return;
    const save = parseCharacter(readFileSync(file));
    const stash = existsSync(stashFile) ? sharedStash(file, hardcore) : undefined;
    const changes = updateLedger(l, save, stash, Math.max(modified, stashModified));
    // a shared stash that is there but could not be read is tried again at every look, until it can
    const stamp = existsSync(stashFile) && !stash ? `${read}:stash unread` : read;
    if (changes === 0 && l.stamp === stamp) return;
    l.stamp = stamp;
    ledgers.save(id);
  } catch (e) {
    console.warn(`item record: cannot take in ${file}: ${(e as Error).message}`);
  }
}

setInterval(() => {
  for (const [id, w] of watches) {
    if (Date.now() - Math.max(w.asked, w.changed) > KEEP_WATCHING) continue;
    live(id, false).catch((e) => console.warn(`watching ${id}: ${(e as Error).message}`));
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
  const w = watches.get(id) ?? { checked: 0, error: '', saves: [], copies: 0, asked: 0, changed: 0 };
  watches.set(id, w);
  if (asked) w.asked = Date.now();
  const stashName = entry.hardcore ? 'transfer.gsh' : 'transfer.gst';
  const stashFile = join(dirname(dirname(dirname(file))), stashName);
  if (remote && config.ssh && Date.now() - w.checked >= LIVE_EVERY) {
    const ssh = config.ssh;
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
          await pullFiles(ssh, want, REMOTE_MIRROR);
          w.copies++;
        }
        // the watcher's record over there: when a save was written, and now and then besides
        if (want.length || Date.now() - watcher.checked >= WATCHER_EVERY) await watcher.refresh(ssh);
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

let ownedCache: { stamp: string; records: Map<string, Set<string>>; keys: Set<string>; failed: boolean } | undefined;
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
    return ownedCache?.records ?? new Map();
  }
}
function readOwned(): Map<string, Set<string>> {
  const files: { file: string; shared?: string }[] = [];
  for (const root of [config.saveDir, existsSync(REMOTE_MIRROR) ? REMOTE_MIRROR : '']) {
    if (!root) continue;
    for (const group of ['main', 'user']) {
      const dir = join(root, group);
      if (!existsSync(dir)) continue;
      for (const d of readdirSync(dir)) if (existsSync(join(dir, d, 'player.gdc'))) files.push({ file: join(dir, d, 'player.gdc') });
    }
    for (const [name, label] of [['transfer.gst', 'Shared stash'], ['transfer.gsh', 'Shared stash (hardcore)']]) if (existsSync(join(root, name))) files.push({ file: join(root, name), shared: label });
  }
  const stamp = files.map((f) => `${f.file}:${statSync(f.file).mtimeMs}:${statSync(f.file).size}`).join('|');
  if (ownedCache?.stamp === stamp) return ownedCache.records;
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
  ownedCache = { stamp: failed ? '' : stamp, records, keys, failed };
  return records;
}

let seenCache: { stamp: string; records: Set<string>; copies: Map<string, SeenCopy[]> } | undefined;
/** Every copy the item records hold, by base record. */
function seenByBase(): Map<string, SeenCopy[]> {
  seenRecords();
  return seenCache?.copies ?? new Map();
}
/** Whether a save holds this very copy now, whatever has since been attached to it or taken off. */
function heldNow(item: SaveItem): boolean {
  ownedRecords();
  return ownedCache?.keys.has(sameCopyKey(item)) ?? false;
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
      watcher.load();
    } catch (e) {
      console.warn(`seen items: the watcher's record: ${(e as Error).message}`);
    }
    const files = existsSync(ledgers.dir) ? readdirSync(ledgers.dir).filter((f) => f.endsWith('.json')).map((f) => join(ledgers.dir, f)) : [];
    const stat = (f: string) => {
      try {
        const s = statSync(f);
        return `${s.mtimeMs}:${s.size}`;
      } catch {
        return 'gone';
      }
    };
    const stamp = `${watcher.version}:${watcher.lines.length}|` + files.map((f) => `${f}:${stat(f)}`).join('|');
    if (seenCache?.stamp === stamp) return seenCache.records;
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
    for (const line of watcher.lines) add(line.item);
    seenCache = { stamp, records, copies: seenCopies(read, watcher.lines) };
    return records;
  } catch (e) {
    console.warn(`seen items: ${(e as Error).message}`);
    return seenCache?.records ?? new Set();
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
    return s ? JSON.parse(s) : {};
  } catch {
    throw new HttpError(400, 'request body is not JSON');
  }
}

async function api(req: IncomingMessage, url: URL): Promise<unknown> {
  const p = url.pathname;
  if (p === '/api/status') {
    return { ready: !!db, error: dbError, config: { ...config, ssh: config.ssh ? { ...config.ssh } : undefined }, databases: db?.sources ?? [] };
  }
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
    const saved = builds.list().map((e) => ({ id: `saved:${e.id}`, source: 'saved' as const, name: e.name, level: e.build.level, className: db?.tag(e.build.classTag) ?? '', hardcore: !!e.build.hardcore, modified: e.saved, from: e.from }));
    return [...saved, ...listCharacters().map(({ file: _f, ...c }) => c)];
  }
  if (p === '/api/builds' && req.method === 'POST') {
    const raw = await body(req);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new HttpError(400, 'expected { name, build }');
    const sent = raw as { name?: unknown; build?: unknown; from?: unknown; id?: unknown; unique?: unknown };
    let name = typeof sent.name === 'string' ? sent.name.trim() : '';
    if (!name || name.length > 80) throw new HttpError(400, 'name must be 1 to 80 characters');
    // a copy made by the app itself (autosave, duplicate) gets a number when the name is taken
    if (sent.unique === true && sent.id === undefined) name = builds.freeName(name);
    const problem = buildProblem(sent.build);
    if (problem) throw new HttpError(400, problem);
    if (sent.id !== undefined && (typeof sent.id !== 'string' || !builds.get(sent.id.replace(/^saved:/, '')))) throw new HttpError(404, 'unknown saved build');
    const e = builds.put(name, sent.build as Build, typeof sent.from === 'string' ? sent.from.slice(0, 80) : undefined, typeof sent.id === 'string' ? sent.id.replace(/^saved:/, '') : undefined);
    return { id: `saved:${e.id}`, name: e.name };
  }
  if (p === '/api/compare' && req.method === 'POST') {
    const sent = (await body(req)) as { columns?: unknown } | null;
    const cols = sent?.columns;
    if (!Array.isArray(cols) || cols.length > 24 || cols.some((c) => typeof c !== 'string' || c.length > 300)) throw new HttpError(400, 'columns must be a list of at most 24 character ids');
    builds.setColumns(cols as string[]);
    return { ok: true };
  }
  if (p === '/api/compare') return { columns: builds.columns() };
  if (p === '/api/pins' && req.method === 'POST') {
    const sent = (await body(req)) as { record?: unknown; on?: unknown } | null;
    if (typeof sent?.record !== 'string' || typeof sent.on !== 'boolean') throw new HttpError(400, 'record must be an item record and on true or false');
    const wanted = sent.record.toLowerCase();
    // only what the item database knows; unpinning also works for a record a game update took away
    const e = items().find((i) => i.record.toLowerCase() === wanted);
    if (!e && sent.on) throw new HttpError(404, 'unknown item record');
    return { pins: pins.set(e ? { record: e.record, name: e.name, type: e.subtype || e.type, rarity: e.rarity, level: e.level } : { record: sent.record.slice(0, 300), name: '', type: '', rarity: '', level: 0 }, sent.on) };
  }
  if (p === '/api/pins') return { pins: pins.list() };
  if (p === '/api/builds' && req.method === 'DELETE') {
    if (!builds.remove((url.searchParams.get('id') ?? '').replace(/^saved:/, ''))) throw new HttpError(404, 'unknown saved build');
    return { ok: true };
  }
  if (p === '/api/character') {
    const d = needDb();
    const cid = url.searchParams.get('id') ?? '';
    let build: Build;
    let saveWarnings: string[] = [];
    if (cid.startsWith('saved:')) {
      const e = builds.get(cid.slice(6));
      if (!e) throw new HttpError(404, `unknown character ${cid}`);
      build = e.build;
    } else {
      const save = parseCharacter(readFileSync(characterFile(cid)));
      build = buildFromSave(save);
      saveWarnings = save.warnings;
    }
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
    return { ...liveRecord(needDb(), r.ledger, since), watcher: r.watcher || undefined, watcherError: (id.startsWith('ssh:') && watcher.error) || undefined };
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
    if (id.startsWith('saved:')) id = builds.list().find((e) => `saved:${e.id}` === id)?.from ?? '';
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
      // a save that could not be read may be the one that holds it
      if (!ownedCache || ownedCache.failed) throw new HttpError(409, 'not every save could be read just now, so it is not known that no save holds that copy; try again');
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
    const root = entry.source === 'ssh' ? REMOTE_MIRROR : config.saveDir;
    if (entry.source === 'ssh' && !config.ssh) throw new HttpError(400, 'No SSH source configured.');
    const rel = kind === 'shared' ? (entry.hardcore ? 'transfer.gsh' : 'transfer.gst') : entry.id.replace(/^\w+:/, '') + '/player.gdc';
    try {
      const done = await addToSave({ root, rel, ssh: entry.source === 'ssh' ? config.ssh : undefined }, { kind, index } as Place, blankItem(str(d.get(known.record)?._path) || known.record, { prefix, suffix, stack: stack as number, ...(again ? { seed: again.item.seed, modifier: again.item.modifier, transmute: again.item.transmute } : {}) }), itemSize, BACKUPS, !!again);
      console.log(`save edit: added ${known.record} to ${entry.id} ${kind} ${index}; old file kept at ${done.backup}`);
      return { ok: true, name: known.name, x: done.item.x, y: done.item.y, seed: done.item.seed, backup: done.backup, remoteBackup: done.remoteBackup };
    } catch (e) {
      throw new HttpError(409, (e as Error).message);
    }
  }
  if (p === '/api/items/skills') return skillOptions(items());
  if (p === '/api/items/attrs') return attrOptions(items());
  if (p === '/api/ssh/pull' && req.method === 'POST') {
    if (!config.ssh) throw new HttpError(400, 'No SSH source configured.');
    return pullSaves(config.ssh, REMOTE_MIRROR);
  }
  throw new HttpError(404, 'not found');
}

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };
const DIST = resolve('dist');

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
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return serveStatic(url, res);
    if (url.pathname === '/api/tex') {
      // game art, converted to PNG on first use
      let png: Buffer | undefined;
      try {
        png = assets?.png(url.searchParams.get('p') ?? '');
      } catch (e) {
        console.error(`texture ${url.searchParams.get('p')}: ${(e as Error).message}`);
      }
      if (!png) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('no such texture');
      return void res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' }).end(png);
    }
    const out = await api(req, url);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: (e as Error).message }));
  }
});

// Loopback unless the config or HOST says otherwise. There is no sign-in, so only open it to a network you trust.
server.on('error', (e) => {
  console.error(`grimsim could not listen on ${config.host}:${config.port}: ${e.message}`);
  process.exit(1);
});
server.listen(config.port, config.host, () => console.log(`grimsim listening on http://${config.host}:${config.port}`));
