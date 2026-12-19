import { appendFileSync, existsSync, mkdirSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseWatcherLines, type WatcherLine } from '../core/watcherlog.ts';
import type { SshSource } from './config.ts';
import { remoteTail } from './ssh.ts';

export const DEFAULT_WATCH_RECORD = '.local/share/grimsim-watch/items.jsonl';
/** How many bytes of the copy's end are compared with the record over there at each fetch. */
const OVERLAP = 256;

/** A copy on this machine of the record the watcher keeps beside the game; each look fetches only what was added since. */
export class WatcherMirror {
  file: string;
  private loaded = false;
  private bytes = 0;
  private tail: Buffer = Buffer.alloc(0);
  lines: WatcherLine[] = [];
  /** Goes up whenever the lines change. */
  version = 0;
  /** When the other machine was last asked, and what went wrong then. */
  checked = 0;
  error = '';
  private running?: Promise<void>;
  private fetch: typeof remoteTail;
  constructor(file: string, fetch: typeof remoteTail = remoteTail) {
    this.file = file;
    this.fetch = fetch;
  }

  /** Read the copy on this machine. A copy that cannot be read is told in `error` and tried again at the next look. */
  load(): void {
    if (this.loaded) return;
    try {
      if (existsSync(this.file)) {
        const data = readFileSync(this.file);
        // only whole lines count: what a crash cut short is taken off, and fetched again
        this.bytes = data.lastIndexOf(10) + 1;
        if (this.bytes < data.length) truncateSync(this.file, this.bytes);
        this.lines = parseWatcherLines(data.subarray(0, this.bytes).toString('utf8'));
        this.tail = data.subarray(Math.max(0, this.bytes - OVERLAP), this.bytes);
        this.version++;
      }
      this.loaded = true;
    } catch (e) {
      this.error = `cannot read ${this.file}: ${(e as Error).message}`;
    }
  }

  private reset(): void {
    this.bytes = 0;
    this.lines = [];
    this.tail = Buffer.alloc(0);
    this.version++;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, '');
  }

  /** Fetch what the record has gained. Looks that overlap share one fetch. */
  refresh(src: SshSource): Promise<void> {
    this.running ??= this.pull(src).finally(() => (this.running = undefined));
    return this.running;
  }

  private async pull(src: SshSource): Promise<void> {
    try {
      this.load();
      if (!this.loaded) return;
      const path = src.watchRecord || DEFAULT_WATCH_RECORD;
      // the last bytes of the copy are asked for again: when they differ, the record over there is another one
      let got = await this.fetch(src, path, this.bytes - this.tail.length);
      if (got.size < 0) {
        // no watcher on that machine (any more): nothing to show, and nothing wrong
        if (this.bytes) this.reset();
        this.error = '';
        return;
      }
      let fresh = got.data.subarray(this.tail.length);
      if (got.size < this.bytes || !got.data.subarray(0, this.tail.length).equals(this.tail)) {
        // begun again over there: fetched whole
        if (this.bytes - this.tail.length > 0) got = await this.fetch(src, path, 0);
        if (got.size < 0) {
          this.reset();
          this.error = '';
          return;
        }
        this.reset();
        fresh = got.data;
      }
      const whole = fresh.subarray(0, fresh.lastIndexOf(10) + 1);
      if (whole.length) {
        mkdirSync(dirname(this.file), { recursive: true });
        if (this.bytes === 0) writeFileSync(this.file, whole);
        else appendFileSync(this.file, whole);
        this.bytes += whole.length;
        this.tail = Buffer.concat([this.tail, whole]).subarray(-OVERLAP);
        this.lines.push(...parseWatcherLines(whole.toString('utf8')));
        this.version++;
      }
      this.error = '';
    } catch (e) {
      this.error = (e as Error).message;
    } finally {
      this.checked = Date.now();
    }
  }
}
