import { isDeepStrictEqual } from 'node:util';
import { parseCharacter, parseStash, type CharacterSpans, type ItemSpan } from './parse.ts';
import type { SaveItem } from './types.ts';

/**
 * Writing an item into a save file.
 *
 * A save is enciphered with a key that changes with every byte written, so a change in the middle
 * would normally mean enciphering everything after it again, which needs every later part of the
 * file to be understood exactly. This does not do that. Only the one list of items (a bag or a
 * stash tab) is enciphered again, and the new item's two free numbers (its seed and its unused
 * augment seed) are chosen so that the key comes out of the list exactly as it did before. Every
 * byte before the list (but the lengths of the blocks around it) and every byte after it stays as
 * the game wrote it.
 */

export function tableOf(data: Buffer): Uint32Array {
  const t = new Uint32Array(256);
  let k = (data.readUInt32LE(0) ^ 0x55555555) >>> 0;
  for (let i = 0; i < 256; i++) {
    k = ((k >>> 1) | (k << 31)) >>> 0;
    k = Math.imul(k, 39916801) >>> 0;
    t[i] = k;
  }
  return t;
}

/** Enciphers what `SaveReader` reads. */
export class Enc {
  key: number;
  readonly out: number[] = [];
  private t: Uint32Array;
  constructor(t: Uint32Array, key: number) {
    this.t = t;
    this.key = key >>> 0;
  }
  /** Four bytes that are already enciphered. */
  raw(c: number): void {
    for (let i = 0; i < 4; i++) {
      const b = (c >>> (8 * i)) & 0xff;
      this.out.push(b);
      this.key = (this.key ^ this.t[b]) >>> 0;
    }
  }
  int(v: number): void {
    this.raw(((v >>> 0) ^ this.key) >>> 0);
  }
  byte(v: number): void {
    const b = (v ^ this.key) & 0xff;
    this.out.push(b);
    this.key = (this.key ^ this.t[b]) >>> 0;
  }
  str(s: string): void {
    const b = Buffer.from(s, 'latin1');
    this.int(b.length);
    for (const x of b) this.byte(x);
  }
  /** An int enciphered with the key as it stands, which does not move the key: block lengths and end marks. */
  still(v: number): void {
    const c = ((v >>> 0) ^ this.key) >>> 0;
    for (let i = 0; i < 4; i++) this.out.push((c >>> (8 * i)) & 0xff);
  }
  intOrRecord(v: number | string): void {
    if (typeof v === 'string') this.str(v);
    else this.int(v);
  }
}

const floatBits = (f: number) => {
  const b = Buffer.alloc(4);
  b.writeFloatLE(f);
  return b.readUInt32LE(0);
};

/** The item up to its seed. */
function itemHead(e: Enc, it: SaveItem): void {
  e.str(it.base);
  e.str(it.prefix);
  e.str(it.suffix);
  e.str(it.modifier);
  e.str(it.transmute);
}
/** From after the seed up to the augment seed. */
function itemMid(e: Enc, it: SaveItem): void {
  e.str(it.component);
  e.str(it.relicBonus);
  e.int(it.componentSeed);
  e.str(it.augment);
  e.int(it.unknown);
}
/** What follows the augment seed, the position included. */
function itemTail(e: Enc, it: SaveItem, span: ItemSpan): void {
  if (span.newFmt) {
    e.intOrRecord(it.extra[0]);
    e.intOrRecord(it.extra[1]);
    e.intOrRecord(it.extra[2]);
    e.int(it.stack);
    e.intOrRecord(it.extra[3]);
    e.intOrRecord(it.extra[4]);
  } else {
    e.int(it.extra[0] as number);
    e.int(it.stack);
  }
  e.int(span.float ? floatBits(it.x ?? 0) : (it.x ?? 0));
  e.int(span.float ? floatBits(it.y ?? 0) : (it.y ?? 0));
}
export function encodeItem(e: Enc, it: SaveItem, span: ItemSpan): void {
  itemHead(e, it);
  e.int(it.seed);
  itemMid(e, it);
  e.int(it.augmentSeed);
  itemTail(e, it, span);
}

/** Finds keys by what they turn into: the cipher run backwards. */
class Solver {
  private t: Uint32Array;
  /** t[a]^t[b]^(a|b<<8) -> every a|b<<8 that gives it. */
  private low = new Map<number, number[]>();
  /** t[a]^t[b] -> one a|b<<8 that gives it. */
  private pair = new Map<number, number>();
  constructor(t: Uint32Array) {
    this.t = t;
    for (let a = 0; a < 256; a++) {
      for (let b = 0; b < 256; b++) {
        const x = (t[a] ^ t[b]) >>> 0;
        const ab = a | (b << 8);
        if (!this.pair.has(x)) this.pair.set(x, ab);
        const k = (x ^ ab) >>> 0;
        const l = this.low.get(k);
        if (l) l.push(ab);
        else this.low.set(k, [ab]);
      }
    }
  }
  /** Every key that becomes `after` once the int `plain` has been written under it. */
  before(after: number, plain: number): number[] {
    const t = this.t;
    const want = (after ^ plain) >>> 0;
    const out: number[] = [];
    for (let c = 0; c < 256; c++) {
      for (let d = 0; d < 256; d++) {
        const cd = ((c << 16) | (d << 24)) >>> 0;
        const hit = this.low.get((t[c] ^ t[d] ^ cd ^ want) >>> 0);
        if (hit) for (const ab of hit) out.push(((ab | cd) ^ plain) >>> 0);
      }
    }
    return out;
  }
  /** Keys that become `after` once all of `plains` have been written, at most `limit` of them. */
  beforeAll(after: number, plains: number[], limit: number): number[] {
    let level = [after >>> 0];
    for (let i = plains.length - 1; i >= 0 && level.length; i--) {
      const next: number[] = [];
      for (const k of level) {
        for (const p of this.before(k, plains[i] >>> 0)) next.push(p);
        if (next.length >= 64) break;
      }
      level = next;
    }
    return level.slice(0, limit);
  }
  /** Four enciphered bytes (as one int) that move the key from `from` to `to`; undefined when no four do. `ok` can turn an answer down. */
  bridge(from: number, to: number, ok: (cipher: number) => boolean): number | undefined {
    const t = this.t;
    const d0 = (from ^ to) >>> 0;
    for (let c = 0; c < 256; c++) {
      for (let d = 0; d < 256; d++) {
        const ab = this.pair.get((d0 ^ t[c] ^ t[d]) >>> 0);
        if (ab === undefined) continue;
        const a = ab & 0xff;
        const b = ab >>> 8;
        // the key only moves once all four are written, so any order of the four works
        for (const [w, x, y, z] of [
          [a, b, c, d],
          [d, a, b, c],
          [c, d, a, b],
          [b, c, d, a],
        ]) {
          const cipher = (w | (x << 8) | (y << 16) | (z << 24)) >>> 0;
          if (ok(cipher)) return cipher;
        }
      }
    }
    return undefined;
  }
}

export interface Added {
  data: Buffer;
  /** The item as written, with its seed and its place. */
  item: SaveItem;
}

/** A new, plain item: nothing attached, one of it. */
export function blankItem(base: string, more: Partial<SaveItem> = {}): SaveItem {
  return { base, prefix: '', suffix: '', modifier: '', transmute: '', seed: 0, component: '', relicBonus: '', componentSeed: 0, augment: '', unknown: 0, augmentSeed: 0, extra: [], stack: 1, ...more };
}

/**
 * The save with `item` added at the end of one list, at the first of `cells` that can be written.
 * The item's seed and augment seed are chosen here; `random` gives numbers in [0, 1).
 */
export function addToSpan(data: Buffer, span: ItemSpan, item: SaveItem, cells: [number, number][], random: () => number = Math.random, keepSeed = false): Added {
  const t = tableOf(data);
  checkList(t, data, span);
  if (item.augment || item.component) throw new Error('an item to add cannot have a component or an augment yet');

  const e = new Enc(t, span.keyAtCount);
  e.int(span.items.length + 1);
  for (const it of span.items) encodeItem(e, it, span);
  const neu: SaveItem = { ...item, componentSeed: 0, augmentSeed: 0, extra: span.newFmt ? [0, 0, 0, 0, 0] : [0] };
  itemHead(e, neu);
  const solver = new Solver(t);
  for (const [x, y] of cells) {
    neu.x = x;
    neu.y = y;
    // the tail as plain ints, to run backwards from the key the list has to end on
    const probe = new Enc(t, 0);
    const plains: number[] = [];
    probe.int = (v: number) => void plains.push(v >>> 0);
    itemTail(probe, neu, span);
    const ends = solver.beforeAll(span.keyAtEnd, plains, 8);
    for (const end of ends) {
      for (let attempt = 0; attempt < 200; attempt++) {
        const seed = keepSeed ? item.seed : 1 + Math.floor(random() * 0x7ffffffe);
        // with the item's seed fixed, the seed of the component it does not have is what is varied instead
        neu.componentSeed = keepSeed && attempt ? 1 + Math.floor(random() * 0x7ffffffe) : 0;
        const f = new Enc(t, e.key);
        f.int(seed);
        itemMid(f, neu);
        const keyAtAug = f.key;
        // seeds are never negative in the game's own saves
        const cipher = solver.bridge(keyAtAug, end, (c) => ((c ^ keyAtAug) >>> 0) < 0x80000000);
        if (cipher === undefined) continue;
        f.raw(cipher);
        itemTail(f, neu, span);
        if (f.key !== span.keyAtEnd) throw new Error('internal error: the cipher key did not come out as planned');
        neu.seed = seed;
        neu.augmentSeed = (cipher ^ keyAtAug) >>> 0;
        const region = Buffer.from([...e.out, ...f.out]);
        const out = Buffer.concat([data.subarray(0, span.countPos), region, data.subarray(span.endPos)]);
        const grown = region.length - (span.endPos - span.countPos);
        // a block's length is enciphered with the key alone, so adding to it is a plain xor
        for (const b of span.blocks) out.writeUInt32LE((out.readUInt32LE(b.pos) ^ b.len ^ (b.len + grown)) >>> 0, b.pos);
        return { data: out, item: neu };
      }
    }
  }
  throw new Error(cells.length ? (keepSeed ? 'the item could not be written there with its own rolls; try another bag or tab' : 'no free cell there could be written; try another bag or tab') : 'no room there for the item');
}

/** Size of an item in inventory cells, or undefined when it is not known. */
export type SizeOf = (base: string) => [number, number] | undefined;

/** Free cells of a list where an item of `size` fits, top row first. */
export function freeCells(span: ItemSpan, size: [number, number], sizeOf: SizeOf): [number, number][] {
  const used = new Uint8Array(span.w * span.h);
  for (const it of span.items) {
    const s = sizeOf(it.base);
    if (!s) throw new Error(`the size of ${it.base} is not known, so a free place cannot be found`);
    for (let dx = 0; dx < s[0]; dx++) for (let dy = 0; dy < s[1]; dy++) {
      const x = Math.round(it.x ?? 0) + dx;
      const y = Math.round(it.y ?? 0) + dy;
      if (x >= 0 && y >= 0 && x < span.w && y < span.h) used[y * span.w + x] = 1;
    }
  }
  const out: [number, number][] = [];
  for (let y = 0; y + size[1] <= span.h; y++) {
    for (let x = 0; x + size[0] <= span.w; x++) {
      let free = true;
      for (let dx = 0; dx < size[0] && free; dx++) for (let dy = 0; dy < size[1]; dy++) if (used[(y + dy) * span.w + x + dx]) free = false;
      if (free) out.push([x, y]);
    }
  }
  return out;
}

/** Where to put an item: a bag or personal stash tab of a character file, or a tab of a shared stash file. */
export type Place = { kind: 'bag'; index: number } | { kind: 'stash'; index: number } | { kind: 'shared'; index: number };

/**
 * The save file with `item` added in `place`, checked by reading the result back: the new file
 * has to hold exactly what the old one held, plus the item.
 */
export function addItem(data: Buffer, place: Place, item: SaveItem, sizeOf: SizeOf, random: () => number = Math.random, keepSeed = false): Added {
  const size = sizeOf(item.base);
  if (!size) throw new Error(`the size of ${item.base} is not known`);
  let span: ItemSpan | undefined;
  let reread: (d: Buffer) => { whole: unknown; span: ItemSpan | undefined };
  if (place.kind === 'shared') {
    reread = (d) => {
      const spans: ItemSpan[] = [];
      const whole = parseStash(d, spans);
      return { whole, span: spans[place.index] };
    };
  } else {
    reread = (d) => {
      const spans: CharacterSpans = { sacks: [], stash: [] };
      const whole = parseCharacter(d, spans);
      return { whole, span: (place.kind === 'bag' ? spans.sacks : spans.stash)[place.index] };
    };
  }
  const before = reread(data);
  span = before.span;
  if (!span) throw new Error('there is no such bag or tab in this save');
  const added = addToSpan(data, span, item, freeCells(span, size, sizeOf), random, keepSeed);
  const after = reread(added.data);
  const list = after.span?.items ?? [];
  const last = list.length - 1;
  if (!after.span || list.length !== span.items.length + 1 || !isDeepStrictEqual(list[last], added.item)) throw new Error('the written save does not read back with the item in it, so nothing was changed');
  // take the item out again: what is left has to be what was there
  list.splice(last, 1);
  if (!isDeepStrictEqual(after.whole, before.whole)) throw new Error('the written save does not read back the same, so nothing was changed');
  if (!added.data.subarray(span.endPos + added.data.length - data.length).equals(data.subarray(span.endPos))) throw new Error('the written save differs after the list, so nothing was changed');
  return added;
}

/** The list as it is has to come out byte for byte, or this does not understand it well enough to write it. */
function checkList(t: Uint32Array, data: Buffer, span: ItemSpan): void {
  const check = new Enc(t, span.keyAtCount);
  check.int(span.items.length);
  for (const it of span.items) encodeItem(check, it, span);
  if (check.key !== span.keyAtEnd || !Buffer.from(check.out).equals(data.subarray(span.countPos, span.endPos))) throw new Error('this list of items cannot be written back exactly, so nothing was changed');
}

/** An item whose two unused seeds can carry a change to its list: no component, no augment, and nothing but numbers after them. */
export const plainItem = (it: SaveItem): boolean => !it.component && !it.augment && it.extra.every((x) => typeof x === 'number');

export interface Removed {
  data: Buffer;
  /** The item that was taken out, as the save had it. */
  item: SaveItem;
  /** The list as it is now. */
  items: SaveItem[];
}

/**
 * The save with the item at `index` of one list taken out. As with adding, only that list is
 * enciphered again and the key has to come out of it as before. The two free numbers that make
 * it do so are those of another item of the list that has no component, augment or ascended bonus
 * (the seeds of the component and augment it does not have); that item is written last. Its own
 * seed, and so its rolls, stay. Not every such item can do it where it lies: each is tried, and
 * with `sizeOf` given one may be moved to a free cell of the same list.
 */
export function removeFromSpan(data: Buffer, span: ItemSpan, index: number, random: () => number = Math.random, sizeOf?: SizeOf): Removed {
  const t = tableOf(data);
  checkList(t, data, span);
  const item = span.items[index];
  if (!item) throw new Error('there is no such item in that list');
  const rest = span.items.filter((_, i) => i !== index);
  const plain = rest.map((it, i) => (plainItem(it) ? i : -1)).filter((i) => i >= 0).reverse();
  if (!plain.length) throw new Error('to take an item out, another item without a component, an augment or an ascended bonus has to stay in the same bag or tab; put one there in the game first');
  const solver = new Solver(t);
  const attempt = (at: number, cell?: [number, number]): Removed | undefined => {
    const carrier: SaveItem = { ...rest[at], ...(cell ? { x: cell[0], y: cell[1] } : {}) };
    const others = rest.filter((_, i) => i !== at);
    const e = new Enc(t, span.keyAtCount);
    e.int(rest.length);
    for (const it of others) encodeItem(e, it, span);
    itemHead(e, carrier);
    const probe = new Enc(t, 0);
    const plains: number[] = [];
    probe.int = (v: number) => void plains.push(v >>> 0);
    itemTail(probe, carrier, span);
    for (const end of solver.beforeAll(span.keyAtEnd, plains, 8)) {
      for (let n = 0; n < 200; n++) {
        carrier.componentSeed = n ? 1 + Math.floor(random() * 0x7ffffffe) : rest[at].componentSeed;
        const f = new Enc(t, e.key);
        f.int(carrier.seed);
        itemMid(f, carrier);
        const keyAtAug = f.key;
        const cipher = solver.bridge(keyAtAug, end, (c) => ((c ^ keyAtAug) >>> 0) < 0x80000000);
        if (cipher === undefined) continue;
        f.raw(cipher);
        itemTail(f, carrier, span);
        if (f.key !== span.keyAtEnd) throw new Error('internal error: the cipher key did not come out as planned');
        carrier.augmentSeed = (cipher ^ keyAtAug) >>> 0;
        const region = Buffer.from([...e.out, ...f.out]);
        const out = Buffer.concat([data.subarray(0, span.countPos), region, data.subarray(span.endPos)]);
        const grown = region.length - (span.endPos - span.countPos);
        for (const b of span.blocks) out.writeUInt32LE((out.readUInt32LE(b.pos) ^ b.len ^ (b.len + grown)) >>> 0, b.pos);
        return { data: out, item, items: [...others, carrier] };
      }
    }
    return undefined;
  };
  // first with everything where it lies
  for (const at of plain) {
    const done = attempt(at);
    if (done) return done;
  }
  // then with one plain item moved to a free cell
  if (sizeOf) {
    for (const at of plain) {
      const size = sizeOf(rest[at].base);
      if (!size) continue;
      let cells: [number, number][];
      try {
        cells = freeCells({ ...span, items: rest.filter((_, i) => i !== at) }, size, sizeOf);
      } catch {
        // an item of unknown size: no telling what is free
        break;
      }
      for (const cell of cells.slice(0, 40)) {
        const done = attempt(at, cell);
        if (done) return done;
      }
    }
  }
  throw new Error('the item could not be taken out of that bag or tab as it is; move it to another one in the game, or put another plain item beside it, and try again');
}

/**
 * The save file with one item taken out of `place`: the first there that `which` picks. Checked by
 * reading the result back: the new file has to hold exactly what the old one held, less the item.
 */
export function removeItem(data: Buffer, place: Place, which: (it: SaveItem) => boolean, random: () => number = Math.random, sizeOf?: SizeOf): Removed {
  const reread = (d: Buffer): { whole: unknown; span: ItemSpan | undefined } => {
    if (place.kind === 'shared') {
      const spans: ItemSpan[] = [];
      const whole = parseStash(d, spans);
      return { whole, span: spans[place.index] };
    }
    const spans: CharacterSpans = { sacks: [], stash: [] };
    const whole = parseCharacter(d, spans);
    return { whole, span: (place.kind === 'bag' ? spans.sacks : spans.stash)[place.index] };
  };
  const before = reread(data);
  const span = before.span;
  if (!span) throw new Error('there is no such bag or tab in this save');
  const index = span.items.findIndex(which);
  if (index < 0) throw new Error('that item is not there any more');
  const removed = removeFromSpan(data, span, index, random, sizeOf);
  const after = reread(removed.data);
  if (!after.span || !isDeepStrictEqual(after.span.items, removed.items)) throw new Error('the written save does not read back without the item, so nothing was changed');
  // make the old list what the new one should be: everything else has to be what was there
  span.items.splice(0, span.items.length, ...removed.items);
  if (!isDeepStrictEqual(after.whole, before.whole)) throw new Error('the written save does not read back the same, so nothing was changed');
  if (!removed.data.subarray(span.endPos + removed.data.length - data.length).equals(data.subarray(span.endPos))) throw new Error('the written save differs after the list, so nothing was changed');
  return removed;
}
