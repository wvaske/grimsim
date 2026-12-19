import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseWatcherLines, type WatcherLine } from '../core/watcherlog.ts';
import type { SshSource } from './config.ts';
import { remoteTail } from './ssh.ts';

export const DEFAULT_WATCH_RECORD = '.local/share/grimsim-watch/items.jsonl';

/** A copy on this machine of the record the watcher keeps beside the game; each look fetches only what was added since. */
export class WatcherMirror {
  file: string;
  private loaded = false;
  private bytes = 0;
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

  load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.file)) return;
    const data = readFileSync(this.file);
    // only whole lines count: a copy cut short is fetched again from its last whole line
    this.bytes = data.lastIndexOf(10) + 1;
    this.lines = parseWatcherLines(data.subarray(0, this.bytes).toString('utf8'));
    this.version++;
  }

  /** Fetch what the record has gained. Looks that overlap share one fetch. */
  refresh(src: SshSource): Promise<void> {
    this.running ??= this.pull(src).finally(() => (this.running = undefined));
    return this.running;
  }

  private async pull(src: SshSource): Promise<void> {
    try {
      this.load();
      const path = src.watchRecord || DEFAULT_WATCH_RECORD;
      let got = await this.fetch(src, path, this.bytes);
      if (got.size < 0) {
        // no watcher on that machine: nothing to show, and nothing wrong
        this.error = '';
        this.checked = Date.now();
        return;
      }
      if (got.size < this.bytes) {
        // shorter than the copy: it was begun again over there
        got = await this.fetch(src, path, 0);
        this.bytes = 0;
        this.lines = [];
        this.version++;
        mkdirSync(dirname(this.file), { recursive: true });
        writeFileSync(this.file, '');
      }
      const whole = got.data.subarray(0, got.data.lastIndexOf(10) + 1);
      if (whole.length) {
        mkdirSync(dirname(this.file), { recursive: true });
        if (this.bytes === 0) writeFileSync(this.file, whole);
        else appendFileSync(this.file, whole);
        this.bytes += whole.length;
        this.lines.push(...parseWatcherLines(whole.toString('utf8')));
        this.version++;
      }
      this.error = '';
    } catch (e) {
      this.error = (e as Error).message;
    }
    this.checked = Date.now();
  }
}
