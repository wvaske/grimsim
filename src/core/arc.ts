import { readFileSync } from 'node:fs';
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
