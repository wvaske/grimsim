import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Build } from '../core/engine/types.ts';
import { SLOTS } from '../core/engine/types.ts';

/** A build kept on the server: an imported character with changes, or a made-up one. */
export interface SavedBuild {
  id: string;
  name: string;
  /** When it was last saved, in ms. */
  saved: number;
  /** The character it was made from, for display. */
  from?: string;
  build: Build;
}

const ID = /^[0-9a-f]{12}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Why something is not a usable build, or undefined when it is. */
export function buildProblem(b: unknown): string | undefined {
  if (!isRecord(b)) return 'build must be an object';
  if (typeof b.name !== 'string') return 'build.name must be a string';
  for (const k of ['level', 'physique', 'cunning', 'spirit', 'baseHealth', 'baseEnergy', 'difficulty']) if (!isNum(b[k])) return `build.${k} must be a number`;
  if (![0, 1, 2].includes(b.difficulty as number)) return 'build.difficulty must be 0, 1 or 2';
  for (const k of ['skills', 'devotionLevels']) {
    if (!isRecord(b[k])) return `build.${k} must be an object`;
    for (const v of Object.values(b[k] as object)) if (!isNum(v)) return `build.${k} values must be numbers`;
  }
  if (!isRecord(b.bindings) || Object.values(b.bindings).some((v) => typeof v !== 'string')) return 'build.bindings must map strings to strings';
  if (!isRecord(b.toggles) || Object.values(b.toggles).some((v) => typeof v !== 'boolean')) return 'build.toggles must map strings to true or false';
  if (b.skillPriority !== undefined && (!Array.isArray(b.skillPriority) || b.skillPriority.length > 200 || b.skillPriority.some((v) => typeof v !== 'string'))) return 'build.skillPriority must be a list of skill records';
  if (!isRecord(b.equipment)) return 'build.equipment must be an object';
  for (const [slot, item] of Object.entries(b.equipment)) {
    if (!(SLOTS as readonly string[]).includes(slot)) return `unknown equipment slot ${slot}`;
    if (!isRecord(item) || typeof item.base !== 'string') return `equipment.${slot} must be an item with a base record`;
    for (const [k, v] of Object.entries(item)) {
      if (k === 'seed' ? v !== undefined && !isNum(v) : typeof v !== 'string') return `equipment.${slot}.${k} must be a ${k === 'seed' ? 'number' : 'string'}`;
    }
  }
  return undefined;
}

/** Saved builds as one JSON file each in a directory. */
export class BuildStore {
  dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  private file(id: string): string {
    if (!ID.test(id)) throw new Error(`bad build id ${id}`);
    return join(this.dir, `${id}.json`);
  }

  list(): SavedBuild[] {
    if (!existsSync(this.dir)) return [];
    const out: SavedBuild[] = [];
    for (const f of readdirSync(this.dir)) {
      const id = f.replace(/\.json$/, '');
      if (!f.endsWith('.json') || !ID.test(id)) continue;
      try {
        out.push(this.get(id)!);
      } catch (e) {
        console.warn(`cannot read saved build ${f}: ${(e as Error).message}`);
      }
    }
    return out.sort((a, b) => b.saved - a.saved);
  }

  get(id: string): SavedBuild | undefined {
    if (!ID.test(id) || !existsSync(this.file(id))) return undefined;
    const j = JSON.parse(readFileSync(this.file(id), 'utf8')) as SavedBuild;
    const problem = buildProblem(j.build);
    if (problem) throw new Error(problem);
    return { id, name: String(j.name), saved: Number(j.saved) || 0, from: typeof j.from === 'string' ? j.from : undefined, build: j.build };
  }

  /** Save a new build, or overwrite the one with this id. */
  put(name: string, build: Build, from?: string, id?: string): SavedBuild {
    if (id !== undefined && !this.get(id)) throw new Error(`unknown saved build ${id}`);
    const entry: SavedBuild = { id: id ?? randomBytes(6).toString('hex'), name, saved: Date.now(), from, build: { ...build, name } };
    mkdirSync(this.dir, { recursive: true });
    // write beside the target and rename, so a crash never leaves half a file
    const tmp = this.file(entry.id) + '.tmp';
    writeFileSync(tmp, JSON.stringify(entry, null, 1));
    renameSync(tmp, this.file(entry.id));
    return entry;
  }

  /** `name`, or `name 2`, `name 3`… when a saved build already has it (at most 80 characters). */
  freeName(name: string): string {
    const taken = new Set(this.list().map((b) => b.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; ; i++) {
      const tail = ` ${i}`;
      const candidate = name.slice(0, 80 - tail.length) + tail;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }
  /** The builds shown side by side on the Compare tab, in order (character ids). */
  columns(): string[] {
    try {
      const j = JSON.parse(readFileSync(join(this.dir, 'compare.json'), 'utf8')) as { columns?: unknown };
      return Array.isArray(j.columns) ? j.columns.filter((c): c is string => typeof c === 'string') : [];
    } catch {
      return [];
    }
  }
  setColumns(columns: string[]): void {
    mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, 'compare.json');
    writeFileSync(file + '.tmp', JSON.stringify({ columns }));
    renameSync(file + '.tmp', file);
  }
  remove(id: string): boolean {
    if (!ID.test(id) || !existsSync(this.file(id))) return false;
    unlinkSync(this.file(id));
    return true;
  }
}
