import type { Contribution, Conversion, Source } from './types.ts';

/** A set of stats where every value remembers its sources. */
export class Bag {
  readonly stats = new Map<string, Contribution[]>();
  readonly conversions: Conversion[] = [];

  add(key: string, value: number, source: Source): void {
    if (!value) return;
    let l = this.stats.get(key);
    if (!l) this.stats.set(key, (l = []));
    l.push({ value, source });
  }

  sum(key: string): number {
    const l = this.stats.get(key);
    if (!l) return 0;
    let s = 0;
    for (const c of l) s += c.value;
    return s;
  }

  list(key: string): Contribution[] {
    return this.stats.get(key) ?? [];
  }

  /** Contributions of several keys together. */
  lists(...keys: string[]): Contribution[] {
    return keys.flatMap((k) => this.list(k));
  }

  merge(other: Bag, scale = 1): void {
    for (const [k, l] of other.stats) for (const c of l) this.add(k, c.value * scale, c.source);
    this.conversions.push(...other.conversions);
  }

  clone(): Bag {
    const b = new Bag();
    b.merge(this);
    return b;
  }

  keys(): string[] {
    return [...this.stats.keys()].sort();
  }
}
