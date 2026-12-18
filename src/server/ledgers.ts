import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newLedger, type Ledger } from '../core/ledger.ts';

/** The item records of the watched characters, one JSON file each. */
export class LedgerStore {
  dir: string;
  private open = new Map<string, Ledger>();
  constructor(dir: string) {
    this.dir = dir;
  }

  private file(id: string): string {
    // a character id holds a colon and slashes: none of it reaches the file name as it is
    return join(this.dir, `${encodeURIComponent(id).replace(/[^\w%.-]/g, '_')}.json`);
  }

  get(id: string): Ledger {
    const had = this.open.get(id);
    if (had) return had;
    let l = newLedger();
    const file = this.file(id);
    if (existsSync(file)) {
      try {
        const j = JSON.parse(readFileSync(file, 'utf8')) as Ledger;
        if (j.version !== 1 || typeof j.items !== 'object' || !Array.isArray(j.events) || !Array.isArray(j.sessions)) throw new Error('not an item record');
        l = j;
      } catch (e) {
        // never written over: it is set aside and a new record begins
        const aside = `${file}.unreadable-${Date.now()}`;
        renameSync(file, aside);
        console.warn(`item record ${file} could not be read (${(e as Error).message}); kept as ${aside}`);
      }
    }
    this.open.set(id, l);
    return l;
  }

  save(id: string): void {
    const l = this.open.get(id);
    if (!l) return;
    mkdirSync(this.dir, { recursive: true });
    const file = this.file(id);
    writeFileSync(file + '.tmp', JSON.stringify(l));
    renameSync(file + '.tmp', file);
  }
}
