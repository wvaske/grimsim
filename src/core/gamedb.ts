import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Arz, type Rec, type Value } from './arz.ts';
import { readArcTags } from './arc.ts';

const EXPANSIONS = ['gdx3', 'gdx2', 'gdx1'];

/** Find a path case-insensitively below `root` (game files differ in case between platforms). */
function ci(root: string, ...parts: string[]): string | undefined {
  const exact = join(root, ...parts);
  if (existsSync(exact)) return exact;
  for (const variant of [parts.map((p) => p.toLowerCase()), parts.map((p) => p.toUpperCase())]) {
    const p = join(root, ...variant);
    if (existsSync(p)) return p;
  }
  return undefined;
}

/**
 * The game's database and text, read straight from a Grim Dawn install directory
 * (or any directory holding the same database/ and resources/ layout).
 */
export class GameDB {
  private arz: Arz[] = [];
  private cache = new Map<string, Rec | undefined>();
  readonly tags = new Map<string, string>();
  readonly sources: string[] = [];
  readonly gameDir: string;

  constructor(gameDir: string) {
    this.gameDir = gameDir;
    const base = ci(gameDir, 'database', 'database.arz');
    if (!base) throw new Error(`No database/database.arz under ${gameDir} - point this at a Grim Dawn install`);
    // text: base first, expansions override
    for (const dir of ['', ...[...EXPANSIONS].reverse()]) {
      const t = dir ? ci(gameDir, dir, 'resources', 'Text_EN.arc') : ci(gameDir, 'resources', 'Text_EN.arc');
      if (t) readArcTags(t, this.tags);
    }
    // records: newest expansion wins
    for (const dir of EXPANSIONS) {
      const p = ci(gameDir, dir, 'database', `${dir.toUpperCase()}.arz`) ?? ci(gameDir, dir, 'database', `${dir}.arz`);
      if (p) {
        this.arz.push(new Arz(p));
        this.sources.push(p);
      }
    }
    this.arz.push(new Arz(base));
    this.sources.push(base);
  }

  get(name: string | undefined | null): Rec | undefined {
    if (!name) return undefined;
    const k = name.toLowerCase().replace(/\\/g, '/');
    if (this.cache.has(k)) return this.cache.get(k);
    let r: Rec | undefined;
    for (const a of this.arz) {
      r = a.get(k);
      if (r) break;
    }
    this.cache.set(k, r);
    return r;
  }

  /** All record names (lower case), newest definition wins. */
  names(): string[] {
    const s = new Set<string>();
    for (const a of this.arz) for (const k of a.index.keys()) s.add(k);
    return [...s];
  }

  classOf(name: string): string | undefined {
    const k = name.toLowerCase();
    for (const a of this.arz) {
      const e = a.index.get(k);
      if (e) return e.cls;
    }
    return undefined;
  }

  tag(t: Value | Value[] | undefined): string {
    if (typeof t !== 'string' || !t) return '';
    return cleanText(this.tags.get(t) ?? t);
  }
}

/** Strip Grim Dawn colour/format codes (^k, {^E}, etc.) from display text. */
export function cleanText(s: string): string {
  return s.replace(/\{?\^[a-zA-Z]\}?/g, '').replace(/\{%[^}]*\}/g, '').trim();
}

/** Value of a possibly per-level field at a 1-based level (clamped to the last entry). */
export function at(v: Value | Value[] | undefined, level: number): Value | undefined {
  if (Array.isArray(v)) return v[Math.max(0, Math.min(level, v.length) - 1)];
  return v;
}

export function num(v: Value | Value[] | undefined, level = 1): number {
  const x = at(v, level);
  return typeof x === 'number' ? x : 0;
}

export function str(v: Value | Value[] | undefined, level = 1): string {
  const x = at(v, level);
  return typeof x === 'string' ? x : '';
}
