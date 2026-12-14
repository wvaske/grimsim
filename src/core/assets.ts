import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ArcFile } from './arc.ts';
import { decodeTex, encodePng } from './tex.ts';

/** Find `name` in `dir` ignoring case. */
function child(dir: string, name: string): string | undefined {
  const exact = join(dir, name);
  if (existsSync(exact)) return exact;
  try {
    const hit = readdirSync(dir).find((n) => n.toLowerCase() === name.toLowerCase());
    return hit && join(dir, hit);
  } catch {
    return undefined;
  }
}

/**
 * Game art read straight from the install's resource archives. A resource path such as
 * `items/gearhead/bitmaps/a01_head001.tex` lives in `resources/Items.arc` as
 * `gearhead/bitmaps/a01_head001.tex`; expansions override the base game.
 */
export class Assets {
  private gameDir: string;
  private arcs = new Map<string, ArcFile[]>();
  private pngs = new Map<string, Buffer>();
  private pngBytes = 0;

  constructor(gameDir: string) {
    this.gameDir = gameDir;
  }

  private archives(name: string): ArcFile[] {
    let list = this.arcs.get(name);
    if (!list) {
      list = [];
      for (const dir of ['gdx3', 'gdx2', 'gdx1', '']) {
        const root = dir ? child(this.gameDir, dir) : this.gameDir;
        const res = root && child(root, 'resources');
        const file = res && child(res, `${name}.arc`);
        if (!file) continue;
        try {
          list.push(new ArcFile(file));
        } catch {
          // unreadable archive: skip it
        }
      }
      this.arcs.set(name, list);
    }
    return list;
  }

  /** Raw bytes of a resource, or undefined when no archive has it. */
  read(path: string): Buffer | undefined {
    const p = path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    const slash = p.indexOf('/');
    if (slash <= 0 || !/^[a-z0-9_]+$/.test(p.slice(0, slash))) return undefined;
    for (const arc of this.archives(p.slice(0, slash))) {
      const d = arc.read(p.slice(slash + 1));
      if (d) return d;
    }
    return undefined;
  }

  /** A texture as PNG bytes. Converted once, then kept (bounded). */
  png(path: string): Buffer | undefined {
    const key = path.toLowerCase();
    const hit = this.pngs.get(key);
    if (hit) return hit;
    if (!key.endsWith('.tex')) return undefined;
    const d = this.read(key);
    if (!d) return undefined;
    const out = encodePng(decodeTex(d));
    // keep at most ~64 MB of converted images, dropping the oldest first
    this.pngs.set(key, out);
    this.pngBytes += out.length;
    for (const [k, v] of this.pngs) {
      if (this.pngBytes <= 64 << 20 || k === key) break;
      this.pngs.delete(k);
      this.pngBytes -= v.length;
    }
    return out;
  }

  close(): void {
    for (const list of this.arcs.values()) for (const a of list) a.close();
    this.arcs.clear();
    this.pngs.clear();
    this.pngBytes = 0;
  }
}
