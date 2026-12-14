import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { lz4Block } from './lz4.ts';

/** Read every file in a Grim Dawn resource archive (.arc). Returns name -> bytes. */
export function readArc(path: string): Map<string, Uint8Array> {
  const d = readFileSync(path);
  const nfiles = d.readInt32LE(8);
  const nparts = d.readInt32LE(12);
  const psz = d.readInt32LE(16);
  const ssz = d.readInt32LE(20);
  const poff = d.readInt32LE(24);
  const strOff = poff + psz;
  const tocOff = strOff + ssz;
  const out = new Map<string, Uint8Array>();
  for (let i = 0; i < nfiles; i++) {
    const t = tocOff + 44 * i;
    const typ = d.readInt32LE(t);
    const off = d.readInt32LE(t + 4);
    const lc = d.readInt32LE(t + 8);
    const ldc = d.readInt32LE(t + 12);
    const np = d.readInt32LE(t + 28);
    const idx = d.readInt32LE(t + 32);
    const sl = d.readInt32LE(t + 36);
    const so = d.readInt32LE(t + 40);
    const name = d.toString('latin1', strOff + so, strOff + so + sl);
    let data: Uint8Array;
    if (typ === 1 && lc === ldc) {
      data = d.subarray(off, off + ldc);
    } else {
      const chunks: Uint8Array[] = [];
      for (let j = idx; j < idx + np; j++) {
        const o = d.readInt32LE(poff + 12 * j);
        const c = d.readInt32LE(poff + 12 * j + 4);
        const u = d.readInt32LE(poff + 12 * j + 8);
        chunks.push(c === u ? d.subarray(o, o + c) : lz4Block(d.subarray(o, o + c), u));
      }
      data = Buffer.concat(chunks);
    }
    out.set(name, data);
  }
  return out;
}

/** Parse all tag=value text files of a Text_XX.arc into a map. */
export function readArcTags(path: string, into: Map<string, string> = new Map()): Map<string, string> {
  for (const [, data] of readArc(path)) {
    let txt: string;
    try {
      txt = new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      txt = Buffer.from(data).toString('latin1');
    }
    for (const line of txt.split(/\r?\n/)) {
      if (line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq > 0) into.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
    }
  }
  return into;
}

interface ArcEntry {
  type: number;
  offset: number;
  packed: number;
  size: number;
  parts: number;
  first: number;
}

/**
 * A resource archive opened for reading single files on demand. Only the table of
 * contents is kept in memory, so large archives (item and UI art) stay on disk.
 */
export class ArcFile {
  readonly path: string;
  private fd: number;
  private entries = new Map<string, ArcEntry>();
  private partTable: Buffer;

  constructor(path: string) {
    this.path = path;
    this.fd = openSync(path, 'r');
    try {
      this.partTable = this.load();
    } catch (e) {
      closeSync(this.fd);
      throw e;
    }
  }

  private load(): Buffer {
    const path = this.path;
    const head = Buffer.alloc(28);
    readSync(this.fd, head, 0, 28, 0);
    if (head.toString('latin1', 0, 3) !== 'ARC') throw new Error(`${path} is not an ARC archive`);
    const nfiles = head.readInt32LE(8);
    const nparts = head.readInt32LE(12);
    const psz = head.readInt32LE(16);
    const ssz = head.readInt32LE(20);
    const poff = head.readUInt32LE(24);
    const partTable = Buffer.alloc(nparts * 12);
    readSync(this.fd, partTable, 0, partTable.length, poff);
    const rest = Buffer.alloc(ssz + nfiles * 44);
    readSync(this.fd, rest, 0, rest.length, poff + psz);
    for (let i = 0; i < nfiles; i++) {
      const t = ssz + 44 * i;
      const sl = rest.readInt32LE(t + 36);
      const so = rest.readInt32LE(t + 40);
      const type = rest.readInt32LE(t);
      if (type === 0) continue; // deleted entry
      const name = rest.toString('latin1', so, so + sl).toLowerCase();
      this.entries.set(name, { type, offset: rest.readUInt32LE(t + 4), packed: rest.readInt32LE(t + 8), size: rest.readInt32LE(t + 12), parts: rest.readInt32LE(t + 28), first: rest.readInt32LE(t + 32) });
    }
    return partTable;
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  has(name: string): boolean {
    return this.entries.has(name.toLowerCase());
  }

  read(name: string): Buffer | undefined {
    const e = this.entries.get(name.toLowerCase());
    if (!e) return undefined;
    const at = (off: number, len: number) => {
      const b = Buffer.alloc(len);
      readSync(this.fd, b, 0, len, off);
      return b;
    };
    if (e.type === 1 && e.packed === e.size) return at(e.offset, e.size);
    const chunks: Uint8Array[] = [];
    for (let j = e.first; j < e.first + e.parts; j++) {
      const o = this.partTable.readUInt32LE(12 * j);
      const c = this.partTable.readInt32LE(12 * j + 4);
      const u = this.partTable.readInt32LE(12 * j + 8);
      const raw = at(o, c);
      chunks.push(c === u ? raw : lz4Block(raw, u));
    }
    return Buffer.concat(chunks);
  }

  close(): void {
    closeSync(this.fd);
  }
}
