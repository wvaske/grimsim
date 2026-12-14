import { readFileSync } from 'node:fs';
import { lz4Block } from './lz4.ts';

export type Value = number | string;
/** A database record. Zero/empty fields are omitted. Multi-value fields (per skill level) are arrays. */
export type Rec = { [key: string]: Value | Value[] } & { _class?: string; _path?: string };

interface Entry {
  off: number;
  csize: number;
  dsize: number;
  cls: string;
  name: string;
}

/** Reader for a Grim Dawn database archive (.arz). */
export class Arz {
  private buf: Buffer;
  private strings: string[] = [];
  readonly index = new Map<string, Entry>();

  constructor(path: string) {
    const buf = (this.buf = readFileSync(path));
    const recStart = buf.readUInt32LE(4);
    const recSize = buf.readUInt32LE(8);
    const recCount = buf.readUInt32LE(12);
    const strStart = buf.readUInt32LE(16);
    const strSize = buf.readUInt32LE(20);
    let p = strStart;
    const strEnd = strStart + strSize;
    while (p < strEnd) {
      const cnt = buf.readUInt32LE(p);
      p += 4;
      for (let i = 0; i < cnt; i++) {
        const ln = buf.readUInt32LE(p);
        p += 4;
        this.strings.push(buf.toString('latin1', p, p + ln));
        p += ln;
      }
    }
    p = recStart;
    void recSize;
    for (let i = 0; i < recCount; i++) {
      const si = buf.readUInt32LE(p);
      const tl = buf.readUInt32LE(p + 4);
      p += 8;
      const cls = buf.toString('latin1', p, p + tl);
      p += tl;
      const off = buf.readUInt32LE(p);
      const csize = buf.readUInt32LE(p + 4);
      const dsize = buf.readUInt32LE(p + 8);
      p += 20;
      const name = this.strings[si];
      this.index.set(name.toLowerCase(), { off, csize, dsize, cls, name });
    }
  }

  get(name: string): Rec | undefined {
    const e = this.index.get(name.toLowerCase());
    if (!e) return undefined;
    const raw = lz4Block(this.buf.subarray(e.off + 24, e.off + 24 + e.csize), e.dsize);
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const out: Rec = { _class: e.cls, _path: e.name.toLowerCase() };
    let p = 0;
    while (p < raw.length) {
      const t = dv.getUint16(p, true);
      const n = dv.getUint16(p + 2, true);
      const key = this.strings[dv.getUint32(p + 4, true)];
      p += 8;
      const vals: Value[] = new Array(n);
      let any = false;
      for (let i = 0; i < n; i++, p += 4) {
        let v: Value;
        if (t === 1) v = Math.round(dv.getFloat32(p, true) * 1e4) / 1e4;
        else if (t === 2) v = this.strings[dv.getUint32(p, true)];
        else v = dv.getInt32(p, true);
        if (v !== 0 && v !== '') any = true;
        vals[i] = v;
      }
      if (any) out[key] = n === 1 ? vals[0] : vals;
    }
    return out;
  }
}
