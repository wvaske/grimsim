import { SaveReader } from './reader.ts';
import type { CharacterSave, SaveItem, StashSave, StashTab } from './types.ts';

/** Where one list of items (a bag or a stash tab) sits in a save file, for writing an item into it. */
export interface ItemSpan {
  /** Position of the item count, and the cipher key just before it. */
  countPos: number;
  keyAtCount: number;
  /** Position just past the last item, and the key there. */
  endPos: number;
  keyAtEnd: number;
  /** The blocks the list is inside: where each one's length is written, and that length. */
  blocks: { pos: number; len: number }[];
  /** The item format (see `readItem`), and whether positions are floats (stash) or ints (bag). */
  newFmt: boolean;
  float: boolean;
  w: number;
  h: number;
  items: SaveItem[];
}
export interface CharacterSpans {
  sacks: ItemSpan[];
  stash: ItemSpan[];
}

function readItem(r: SaveReader, newFmt: boolean): SaveItem {
  const it: SaveItem = {
    base: r.str(),
    prefix: r.str(),
    suffix: r.str(),
    modifier: r.str(),
    transmute: r.str(),
    seed: r.int(),
    component: r.str(),
    relicBonus: r.str(),
    componentSeed: r.int(),
    augment: r.str(),
    unknown: r.int(),
    augmentSeed: r.int(),
    extra: [],
    stack: 0,
  };
  if (newFmt) {
    it.extra.push(r.intOrRecord(), r.intOrRecord(), r.intOrRecord());
    it.stack = r.int();
    it.extra.push(r.intOrRecord(), r.intOrRecord());
  } else {
    it.extra.push(r.int());
    it.stack = r.int();
  }
  return it;
}

function readStashTab(r: SaveReader, newFmt: boolean, outer: ItemSpan['blocks'] = [], spans?: ItemSpan[]): StashTab {
  const blk = r.blockStart();
  const w = r.int();
  const h = r.int();
  // the game's tabs are a few cells each way: anything else is not a save, and would be costly to lay out
  if (w < 1 || h < 1 || w > 64 || h > 64) throw new Error(`a stash tab of ${w} by ${h} cells is not one the game makes`);
  const countPos = r.p;
  const keyAtCount = r.key;
  const n = r.int();
  if (n > w * h) throw new Error('a stash tab holds more items than it has cells');
  const items: SaveItem[] = [];
  for (let i = 0; i < n; i++) {
    const it = readItem(r, newFmt);
    it.x = r.float();
    it.y = r.float();
    items.push(it);
  }
  spans?.push({ countPos, keyAtCount, endPos: r.p, keyAtEnd: r.key, blocks: [...outer, { pos: blk.end - blk.len - 4, len: blk.len }], newFmt, float: true, w, h, items });
  r.blockEnd();
  return { w, h, items };
}

/** Parse a character save (player.gdc). */
export function parseCharacter(data: Buffer, spans?: CharacterSpans): CharacterSave {
  const r = new SaveReader(data);
  const magic = r.int();
  if (magic !== 0x58434447) throw new Error('not a Grim Dawn character file (bad magic)');
  const headerVersion = r.int();
  const out: CharacterSave = {
    headerVersion,
    name: r.wstr(),
    sex: r.byte(),
    classTag: r.str(),
    level: r.int(),
    hardcore: r.byte(),
    dataVersion: 0,
    uid: '',
    warnings: [],
  };
  if (headerVersion >= 2) out.expansionStatus = r.byte();
  if (r.nextInt() !== 0) throw new Error('bad header end marker');
  out.dataVersion = r.int();
  out.uid = r.bytes(16).toString('hex');
  while (!r.eof) {
    const top = r.blockStart();
    const { id } = top;
    const topLen = { pos: top.end - top.len - 4, len: top.len };
    const ver = r.int();
    try {
      if (id === 1) {
        r.byte();
        r.byte();
        const difficulty = r.byte();
        const greatestDifficulty = r.byte();
        out.info = { difficulty, greatestDifficulty, money: r.int() };
      } else if (id === 2) {
        out.bio = {
          level: r.int(),
          xp: r.int(),
          attrUnspent: r.int(),
          skillUnspent: r.int(),
          devotionUnspent: r.int(),
          devotionTotal: r.int(),
          physique: r.float(),
          cunning: r.float(),
          spirit: r.float(),
          health: r.float(),
          energy: r.float(),
        };
      } else if (id === 3) {
        const newFmt = ver >= 5;
        const inv = { sacks: [] as SaveItem[][], equipment: [] as SaveItem[], weapon1: [] as SaveItem[], weapon2: [] as SaveItem[], alternate: 0 };
        if (r.byte()) {
          const nb = r.int();
          r.int();
          r.int();
          for (let b = 0; b < nb; b++) {
            const blk = r.blockStart();
            r.byte();
            const countPos = r.p;
            const keyAtCount = r.key;
            const n = r.int();
            if (n > 4096) throw new Error('a bag holds more items than the game allows');
            const items: SaveItem[] = [];
            for (let i = 0; i < n; i++) {
              const it = readItem(r, newFmt);
              it.x = r.int();
              it.y = r.int();
              items.push(it);
            }
            // the first bag is 12 by 8 cells, the others 8 by 8
            spans?.sacks.push({ countPos, keyAtCount, endPos: r.p, keyAtEnd: r.key, blocks: [topLen, { pos: blk.end - blk.len - 4, len: blk.len }], newFmt, float: false, w: b === 0 ? 12 : 8, h: 8, items });
            r.blockEnd();
            inv.sacks.push(items);
          }
          r.byte();
          for (let i = 0; i < 12; i++) {
            const it = readItem(r, newFmt);
            it.attached = r.byte();
            inv.equipment.push(it);
          }
          inv.alternate = r.byte();
          for (let i = 0; i < 2; i++) {
            const it = readItem(r, newFmt);
            it.attached = r.byte();
            inv.weapon1.push(it);
          }
          r.byte();
          for (let i = 0; i < 2; i++) {
            const it = readItem(r, newFmt);
            it.attached = r.byte();
            inv.weapon2.push(it);
          }
        }
        out.inventory = inv;
      } else if (id === 4) {
        const n = r.int();
        out.stash = [];
        for (let i = 0; i < n; i++) out.stash.push(readStashTab(r, ver >= 7, [topLen], spans?.stash));
      } else if (id === 8) {
        const n = r.int();
        out.skills = [];
        for (let i = 0; i < n; i++) {
          const name = r.str();
          const level = r.int();
          const enabled = r.byte();
          if (ver >= 7) r.byte();
          const devotionLevel = r.int();
          const devotionXp = r.int();
          const active = r.int();
          r.byte();
          r.byte();
          out.skills.push({ name, level, enabled, devotionLevel, devotionXp, active, autocastSkill: r.str(), autocastController: r.str() });
        }
        out.masteriesAllowed = r.int();
        r.int();
        r.int();
        const m = r.int();
        out.itemSkills = [];
        for (let i = 0; i < m; i++) {
          out.itemSkills.push({ name: r.str(), autocastSkill: r.str(), autocastController: r.str(), slot: r.int(), item: r.str() });
        }
      } else if (id === 13) {
        r.int();
        const n = r.int();
        out.factions = [];
        for (let i = 0; i < n; i++) {
          r.byte();
          const unlocked = r.byte();
          out.factions.push({ unlocked, value: r.float(), positiveBoost: r.float(), negativeBoost: r.float() });
        }
      }
    } catch (e) {
      out.warnings.push(`block ${id} v${ver}: ${(e as Error).message}`);
    }
    const skipped = r.blockEnd();
    if (skipped && [1, 2, 3, 4, 8, 13].includes(id)) out.warnings.push(`block ${id} v${ver}: ${skipped} trailing bytes not understood`);
  }
  return out;
}

/** Parse a shared stash (transfer.gst and friends). */
export function parseStash(data: Buffer, spans?: ItemSpan[]): StashSave {
  const r = new SaveReader(data);
  r.int();
  const top = r.blockStart();
  const version = r.int();
  r.nextInt();
  const mod = r.str();
  if (version >= 5) r.byte();
  const n = r.int();
  const tabs: StashTab[] = [];
  for (let i = 0; i < n; i++) tabs.push(readStashTab(r, version >= 6, [{ pos: top.end - top.len - 4, len: top.len }], spans));
  r.blockEnd();
  return { mod, version, tabs };
}
