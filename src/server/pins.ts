import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** An item (or affix, component, augment) the player is after. */
export interface Pin {
  /** The database record, as the item index has it. */
  record: string;
  name: string;
  type: string;
  rarity: string;
  level: number;
  /** When it was pinned (ms). */
  added: number;
}

/** A pin read from the file, with every field of the right kind; undefined for anything that is not a pin. */
function asPin(v: unknown): Pin | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const p = v as Record<string, unknown>;
  if (typeof p.record !== 'string' || !p.record) return undefined;
  const text = (x: unknown) => (typeof x === 'string' ? x : '');
  const number = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
  return { record: p.record, name: text(p.name), type: text(p.type), rarity: text(p.rarity), level: number(p.level), added: number(p.added) };
}

/** The pinned items, in one JSON file. */
export class PinStore {
  file: string;
  constructor(file: string) {
    this.file = file;
  }

  list(): Pin[] {
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8')) as { pins?: unknown };
      return Array.isArray(j.pins) ? j.pins.map(asPin).filter((p): p is Pin => !!p) : [];
    } catch {
      return [];
    }
  }

  /** Pin or unpin; returns the list afterwards, newest first. */
  set(pin: Omit<Pin, 'added'>, on: boolean): Pin[] {
    const rest = this.list().filter((p) => p.record.toLowerCase() !== pin.record.toLowerCase());
    const pins = on ? [{ ...pin, added: Date.now() }, ...rest] : rest;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file + '.tmp', JSON.stringify({ pins }, null, 1));
    renameSync(this.file + '.tmp', this.file);
    return pins;
  }
}
