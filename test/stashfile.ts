import { blankItem, Enc, encodeItem, tableOf } from '../src/core/save/insert.ts';
import type { ItemSpan } from '../src/core/save/parse.ts';
import type { SaveItem } from '../src/core/save/types.ts';

/** A shared stash file made here, in the game's format: `tabs` lists of items in tabs of 8 by 16 cells. */
export function stashFile(key: number, tabs: SaveItem[][], w = 8, h = 16): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32LE((key ^ 0x55555555) >>> 0);
  const e = new Enc(tableOf(head), key);
  const span = { newFmt: true, float: true } as ItemSpan;
  const block = (id: number, body: () => void) => {
    e.int(id);
    const at = e.out.length;
    const keyThere = e.key;
    e.still(0);
    body();
    const len = e.out.length - at - 4;
    const c = (len ^ keyThere) >>> 0;
    for (let i = 0; i < 4; i++) e.out[at + i] = (c >>> (8 * i)) & 0xff;
    e.still(0);
  };
  e.int(2);
  block(18, () => {
    e.int(11);
    e.still(0);
    e.str('');
    e.byte(1);
    e.int(tabs.length);
    for (const items of tabs) {
      block(0, () => {
        e.int(w);
        e.int(h);
        e.int(items.length);
        for (const it of items) encodeItem(e, it, span);
      });
    }
  });
  return Buffer.concat([head, Buffer.from(e.out)]);
}

export const one = (): [number, number] => [1, 1];
export const held = (base: string, x: number, y: number, more: Partial<SaveItem> = {}): SaveItem => ({ ...blankItem(base, more), seed: 12345, extra: [0, 0, 0, 0, 0], x, y, ...(more.seed === undefined ? {} : { seed: more.seed }), ...(more.extra === undefined ? {} : { extra: more.extra }) });

