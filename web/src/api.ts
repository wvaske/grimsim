import type { SimResult } from '../../src/core/engine/sim.ts';
import type { AttrOption, ItemEntry, ItemQuery, SkillOption } from '../../src/core/items.ts';
import type { DevotionLayout, MasteryLayout } from '../../src/core/layout.ts';
import type { Build } from '../../src/core/engine/types.ts';
import type { Candidates } from '../../src/core/candidates.ts';
import type { OverCap, SkillMove } from '../../src/core/priority.ts';
import type { LiveRecord } from '../../src/core/ledger.ts';
import type { Pin } from '../../src/server/pins.ts';
import type { Faction, Renown } from '../../src/core/sources.ts';
import type { AscendInfo, RollInfo } from '../../src/core/roll.ts';
import type { BossFight, BossOption } from '../../src/core/engine/boss.ts';
import type { SeenVariant } from '../../src/core/seen.ts';
import type { SetEquip, SetMember } from '../../src/core/candidates.ts';
import type { Place } from '../../src/core/save/insert.ts';

export interface SavePlace {
  place: Place;
  label: string;
  /** How many places in it the item could go. */
  room: number;
}
export interface SaveAdded {
  ok: boolean;
  name: string;
  x: number;
  y: number;
  seed: number;
  backup: string;
  remoteBackup?: string;
}

export interface SshSource {
  host: string;
  user: string;
  port?: number;
  saveDir: string;
  keyFile?: string;
}
export interface Status {
  ready: boolean;
  error: string;
  config: { gameDir: string; saveDir: string; ssh?: SshSource };
  databases: string[];
  /** Set on a server where players sign in: its sources are not shown or changed from the page. */
  accounts?: boolean;
}
export interface Me {
  name: string;
  admin: boolean;
}
export interface Invite {
  id: number;
  by: string;
  created: number;
  expires: number;
  note: string;
  usedBy?: string;
}
export interface SyncKey {
  id: number;
  name: string;
  created: number;
  used: number;
}
export interface SaveFile {
  path: string;
  hash: string;
  size: number;
  modified: number;
  /** The server changed it, and the player's machine does not have the change yet. */
  pending: boolean;
  changes: string[];
}
export interface Affix {
  record: string;
  name: string;
  rare: boolean;
}
/** An item as storage and trades show it. */
export interface ShownItem {
  base: string;
  name: string;
  rarity: string;
  prefix?: Affix;
  suffix?: Affix;
  stack: number;
}
export interface StoredItem extends ShownItem {
  id: number;
  owner: string;
  origin: 'found' | 'rolled';
  state: 'stored' | 'offered';
  /** The save it came out of has not been taken back to the player's machine: it cannot be used yet. */
  leaving?: string;
  /** The item is still in that save (worn, or it could not be taken out): it stays held back until a save without it is sent. */
  stuck?: boolean;
  from: string;
  added: number;
}
/** An item lying in a save, that could go to storage. */
export interface HeldItem extends ShownItem {
  place: Place;
  label: string;
  key: string;
  x: number;
  y: number;
  /** Why it cannot be stored. */
  problem?: string;
}
export interface Trade {
  id: number;
  from: string;
  to: string;
  state: 'open' | 'done' | 'declined' | 'cancelled';
  note: string;
  created: number;
  closed?: number;
  give: StoredItem[];
  want: StoredItem[];
}
export interface Sharing {
  everyone: boolean;
  users: string[];
}
export interface CharEntry {
  id: string;
  /** `shared` is another player's character: it can be looked at and copied, not changed. */
  source: 'local' | 'ssh' | 'saved' | 'shared';
  /** For a shared character: whose it is. */
  owner?: string;
  /** Set on one of the player's own that others may see. */
  shared?: boolean;
  /** For a saved build: the character it was made from. */
  from?: string;
  name: string;
  level: number;
  className: string;
  hardcore: boolean;
  modified: number;
}
export interface LiveState {
  id: string;
  /** When the character file was last written (ms). */
  modified: number;
  stashModified: number;
  /** When the other machine was last looked at (ms). */
  checked: number;
  error: string;
  /** Times the character file was seen to be written while it was being watched. */
  saves: number[];
  /** How often newer files have been copied over from the other machine. */
  copies: number;
  remote: boolean;
}
export interface CharacterResponse {
  build: Build;
  sim: SimResult;
  /** The numbers after the build's skill priority list has taken the points gear pushed past a cap; absent when nothing moves. */
  moved?: Moved;
  saveWarnings: string[];
}
export interface Moved {
  sim: SimResult;
  moves: SkillMove[];
  /** Points past a cap that nothing on the list had room for. */
  left: number;
}
/** The numbers to judge a build by: with its over-cap points moved, when any are. */
export const settled = (d: { sim: SimResult; moved?: Moved }): SimResult => d.moved?.sim ?? d.sim;

/** The player this page is for: sent with every request, so one made after another player signed in (in another tab) is refused. */
let acting = '';
export const actAs = (name: string) => void (acting = name);

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, acting && !path.startsWith('/api/auth/') ? { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), 'x-grimsim-user': acting } } : init);
  const j = await r.json();
  // someone else is signed in in this browser now: the page starts over as theirs
  if (r.status === 412) window.dispatchEvent(new Event('grimsim-other-user'));
  // the sign-in ran out, or was ended somewhere else: back to the sign-in page
  if (r.status === 401 && !path.startsWith('/api/auth/')) window.dispatchEvent(new Event('grimsim-signed-out'));
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
}
const post = (path: string, data?: unknown) => call<never>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data ?? {}) });

export const api = {
  status: () => call<Status>('/api/status'),
  characters: () => call<CharEntry[]>('/api/characters'),
  character: (id: string, difficulty?: number) => call<CharacterResponse>(`/api/character?id=${encodeURIComponent(id)}${difficulty === undefined ? '' : `&difficulty=${difficulty}`}`),
  equipSet: (build: Build, set: string, keep: boolean) => post('/api/set/equip', { build, set, keep }) as Promise<SetEquip>,
  setMembers: (set: string) => call<SetMember[]>(`/api/set?record=${encodeURIComponent(set)}`),
  bosses: () => call<BossOption[]>('/api/bosses'),
  boss: (build: Build, record: string, level: number) => post('/api/boss', { build, record, level }) as Promise<BossFight>,
  simulate: (build: Build) => post('/api/simulate', build) as Promise<SimResult>,
  simulateMoved: (build: Build) => post('/api/simulate?moved=1', build) as Promise<{ sim: SimResult; moved?: Moved }>,
  priority: (build: Build) => post('/api/priority', build) as Promise<{ over: OverCap[]; moves: SkillMove[]; left: number; skills?: Record<string, number> }>,
  masteries: () => call<MasteryLayout[]>('/api/layout/masteries'),
  devotions: () => call<DevotionLayout>('/api/layout/devotions'),
  itemSkills: () => call<SkillOption[]>('/api/items/skills'),
  factions: (id?: string) => call<{ factions: Faction[]; character?: string; renown?: Renown[] }>(`/api/factions${id ? `?id=${encodeURIComponent(id)}` : ''}`),
  itemAttrs: () => call<AttrOption[]>('/api/items/attrs'),
  searchItems: (q: ItemQuery) => post('/api/items/search', q) as Promise<{ total: number; items: ItemEntry[]; owned?: Record<string, string[]>; seen?: string[]; seenCount?: Record<string, number> }>,
  seenItems: (record: string) => call<SeenVariant[]>(`/api/items/seen?record=${encodeURIComponent(record)}`),
  saveConfig: (c: Partial<Status['config']>) => post('/api/config', c) as Promise<{ ok: boolean; ready: boolean; error: string }>,
  /** `unique` lets the server add a number to a new build's name when it is taken. */
  saveBuild: (name: string, build: Build, from?: string, id?: string, unique?: boolean) => post('/api/builds', { name, build, from, id, unique }) as Promise<{ id: string; name: string }>,
  compareColumns: () => call<{ columns: string[] }>('/api/compare'),
  setCompareColumns: (columns: string[]) => post('/api/compare', { columns }) as Promise<{ ok: boolean }>,
  deleteBuild: (id: string) => call<{ ok: boolean }>(`/api/builds?id=${encodeURIComponent(id)}`, { method: 'DELETE' }),
  candidates: (build: Build, source: string, keepAttachments: boolean, slot?: string, gone?: number) => post('/api/candidates', { build, source, keepAttachments, slot, gone }) as Promise<Candidates & { source: string; modified: number }>,
  live: (id: string) => call<LiveState>(`/api/live?id=${encodeURIComponent(id)}`),
  liveRecord: (id: string, since: number) => call<LiveRecord>(`/api/live/record?id=${encodeURIComponent(id)}&since=${Math.floor(since)}`),
  pins: () => call<{ pins: Pin[] }>('/api/pins'),
  setPin: (record: string, on: boolean) => post('/api/pins', { record, on }) as Promise<{ pins: Pin[] }>,
  ascendInfo: (record: string, classes: string[]) => call<AscendInfo>(`/api/ascend/info?record=${encodeURIComponent(record)}&classes=${encodeURIComponent(classes.join('|'))}`),
  rollInfo: (record: string) => call<RollInfo>(`/api/roll/info?record=${encodeURIComponent(record)}`),
  /** One drop of the item; a wish is an affix's record, or 'none'. */
  roll: (record: string, prefix?: string, suffix?: string) => post('/api/roll', { record, prefix, suffix }) as Promise<{ prefix: string; suffix: string }>,
  savePlaces: (id: string, record: string) => call<{ places: SavePlace[]; problem?: string }>(`/api/save/places?id=${encodeURIComponent(id)}&record=${encodeURIComponent(record)}`),
  saveAdd: (id: string, place: Place, item: { base: string; prefix?: string; suffix?: string; stack?: number; seenKey?: string }) => post('/api/save/add', { id, place, item }) as Promise<SaveAdded>,
  pull: () => post('/api/ssh/pull') as Promise<{ files: number }>,
  me: () => call<{ accounts: boolean; user?: Me }>('/api/auth/me'),
  saveFiles: () => call<{ files: SaveFile[] }>('/api/sync/files'),
  sendSave: (path: string, data: ArrayBuffer) => call<{ state: 'same' | 'waiting' | 'taken'; pending: boolean; notes: string[] }>(`/api/sync/file?path=${encodeURIComponent(path)}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: data }),
  getSave: async (path: string) => {
    const r = await fetch(saveUrl(path));
    if (!r.ok) throw new Error(((await r.json()) as { error?: string }).error ?? r.statusText);
    return r.arrayBuffer();
  },
  saveTaken: (path: string, hash: string) => post('/api/sync/taken', { path, hash }) as Promise<{ ok: boolean }>,
  forgetSave: (path: string) => call<{ ok: boolean }>(`/api/sync/file?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),
  storage: () => call<{ mine: StoredItem[]; others: StoredItem[] }>('/api/storage'),
  heldItems: (id: string) => call<{ items: HeldItem[] }>(`/api/storage/items?id=${encodeURIComponent(id)}`),
  store: (id: string, it: HeldItem) => post('/api/storage/put', { id, place: it.place, key: it.key, x: it.x, y: it.y }) as Promise<{ id: number }>,
  unstore: (item: number, id: string, place: Place) => post('/api/storage/take', { item, id, place }) as Promise<{ ok: boolean }>,
  trades: () => call<{ trades: Trade[] }>('/api/trades'),
  offerTrade: (to: string, give: number[], want: number[], note: string) => post('/api/trades', { to, give, want, note }) as Promise<{ id: number }>,
  answerTrade: (id: number, answer: 'accept' | 'decline' | 'cancel') => post('/api/trades/answer', { id, answer }) as Promise<{ state: string }>,
  login: (name: string, password: string) => post('/api/auth/login', { name, password }) as Promise<{ user: Me }>,
  signup: (name: string, password: string, invite: string) => post('/api/auth/signup', { name, password, invite }) as Promise<{ user: Me }>,
  logout: () => post('/api/auth/logout') as Promise<{ ok: boolean }>,
  setPassword: (old: string, next: string) => post('/api/auth/password', { old, next }) as Promise<{ ok: boolean }>,
  users: () => call<{ name: string; admin?: boolean; created?: number }[]>('/api/account/users'),
  invites: () => call<{ invites: Invite[] }>('/api/account/invites'),
  invite: (note: string) => post('/api/account/invites', { note }) as Promise<{ code: string; invites: Invite[] }>,
  revokeInvite: (id: number) => call<{ invites: Invite[] }>(`/api/account/invites?id=${id}`, { method: 'DELETE' }),
  syncKeys: () => call<{ keys: SyncKey[] }>('/api/account/keys'),
  newSyncKey: (name: string) => post('/api/account/keys', { name }) as Promise<{ key: string; keys: SyncKey[] }>,
  dropSyncKey: (id: number) => call<{ keys: SyncKey[] }>(`/api/account/keys?id=${id}`, { method: 'DELETE' }),
  sharing: (id: string) => call<Sharing>(`/api/shares?id=${encodeURIComponent(id)}`),
  setSharing: (id: string, everyone: boolean, users: string[]) => post('/api/shares', { id, everyone, users }) as Promise<Sharing>,
};

/** Where a save file is fetched from, as it is on the server. */
export const saveUrl = (path: string) => `/api/sync/file?path=${encodeURIComponent(path)}`;

/** URL of a game texture, served as PNG. */
export const tex = (path: string) => `/api/tex?p=${encodeURIComponent(path)}`;
