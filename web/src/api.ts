import type { SimResult } from '../../src/core/engine/sim.ts';
import type { ItemEntry, ItemQuery } from '../../src/core/items.ts';
import type { DevotionLayout, MasteryLayout } from '../../src/core/layout.ts';
import type { Build } from '../../src/core/engine/types.ts';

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
}
export interface StatOption {
  key: string;
  pet: boolean;
  label: string;
  count: number;
}
export interface CharEntry {
  id: string;
  source: 'local' | 'ssh' | 'saved';
  /** For a saved build: the character it was made from. */
  from?: string;
  name: string;
  level: number;
  className: string;
  hardcore: boolean;
  modified: number;
}
export interface CharacterResponse {
  build: Build;
  sim: SimResult;
  saveWarnings: string[];
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
}
const post = (path: string, data?: unknown) => call<never>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data ?? {}) });

export const api = {
  status: () => call<Status>('/api/status'),
  characters: () => call<CharEntry[]>('/api/characters'),
  character: (id: string, difficulty?: number) => call<CharacterResponse>(`/api/character?id=${encodeURIComponent(id)}${difficulty === undefined ? '' : `&difficulty=${difficulty}`}`),
  simulate: (build: Build) => post('/api/simulate', build) as Promise<SimResult>,
  masteries: () => call<MasteryLayout[]>('/api/layout/masteries'),
  devotions: () => call<DevotionLayout>('/api/layout/devotions'),
  itemStats: () => call<StatOption[]>('/api/items/stats'),
  searchItems: (q: ItemQuery) => post('/api/items/search', q) as Promise<{ total: number; items: ItemEntry[] }>,
  saveConfig: (c: Partial<Status['config']>) => post('/api/config', c) as Promise<{ ok: boolean; ready: boolean; error: string }>,
  saveBuild: (name: string, build: Build, from?: string, id?: string) => post('/api/builds', { name, build, from, id }) as Promise<{ id: string; name: string }>,
  deleteBuild: (id: string) => call<{ ok: boolean }>(`/api/builds?id=${encodeURIComponent(id)}`, { method: 'DELETE' }),
  pull: () => post('/api/ssh/pull') as Promise<{ files: number }>,
};

/** URL of a game texture, served as PNG. */
export const tex = (path: string) => `/api/tex?p=${encodeURIComponent(path)}`;
