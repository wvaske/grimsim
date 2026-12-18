import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newLedger, type Ledger } from '../core/ledger.ts';

/** The item records of the watched characters, one JSON file each. */
export class LedgerStore {
  dir: string;
  private open = new Map<string, Ledger>();
  /** Records whose unreadable file could not be set aside: they are kept in memory only, so that file is never written over. */
  private unsaved = new Set<string>();
  constructor(dir: string) {
    this.dir = dir;
  }

  private file(id: string): string {
    // a character id holds a colon and slashes: none of it reaches the file name as it is
    // every other character as its code, so two ids never share a file
    return join(this.dir, `${encodeURIComponent(id).replace(/[^\w%.-]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))}.json`);
  }

  get(id: string): Ledger {
    const had = this.open.get(id);
    if (had) return had;
    let l = newLedger();
    const file = this.file(id);
    if (existsSync(file)) {
      try {
        const j = JSON.parse(readFileSync(file, 'utf8')) as Ledger;
        if (j.version !== 1 || typeof j.items !== 'object' || j.items === null || Array.isArray(j.items) || !Array.isArray(j.events) || !Array.isArray(j.sessions)) throw new Error('not an item record');
        l = j;
      } catch (e) {
        // never written over: it is set aside and a new record begins
        const aside = `${file}.unreadable-${Date.now()}`;
        try {
          renameSync(file, aside);
          console.warn(`item record ${file} could not be read (${(e as Error).message}); kept as ${aside}`);
        } catch (x) {
          this.unsaved.add(id);
          console.warn(`item record ${file} could not be read (${(e as Error).message}) nor set aside (${(x as Error).message}); recording in memory only`);
        }
      }
    }
    this.open.set(id, l);
    return l;
  }

  save(id: string): void {
    const l = this.open.get(id);
    if (!l || this.unsaved.has(id)) return;
    mkdirSync(this.dir, { recursive: true });
    const file = this.file(id);
    writeFileSync(file + '.tmp', JSON.stringify(l));
    renameSync(file + '.tmp', file);
  }
}
