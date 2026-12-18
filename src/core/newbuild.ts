import type { Build } from './engine/types.ts';

/** What a character starts with, and what each attribute point gives (the game's playerlevels record). */
export const START = { attribute: 50, health: 250, energy: 250 };
export const PER_POINT = { attribute: 8, healthPhysique: 20, healthCunning: 8, healthSpirit: 12, energySpirit: 16 };
export const MAX_LEVEL = 100;

export interface AttributePoints {
  physique: number;
  cunning: number;
  spirit: number;
}

/** The attribute points a build has spent, from its attribute values. */
export function pointsOf(b: Pick<Build, 'physique' | 'cunning' | 'spirit'>): AttributePoints {
  const n = (v: number) => Math.max(0, Math.round((v - START.attribute) / PER_POINT.attribute));
  return { physique: n(b.physique), cunning: n(b.cunning), spirit: n(b.spirit) };
}

/** Set a build's attributes, base health and base energy from the points spent, as the game does. */
export function applyPoints(b: Build, p: AttributePoints): void {
  const n = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(500, Math.floor(v))) : 0);
  const [phy, cun, spi] = [n(p.physique), n(p.cunning), n(p.spirit)];
  b.physique = START.attribute + PER_POINT.attribute * phy;
  b.cunning = START.attribute + PER_POINT.attribute * cun;
  b.spirit = START.attribute + PER_POINT.attribute * spi;
  b.baseHealth = START.health + PER_POINT.healthPhysique * phy + PER_POINT.healthCunning * cun + PER_POINT.healthSpirit * spi;
  b.baseEnergy = START.energy + PER_POINT.energySpirit * spi;
}

/**
 * Put a number of points in one attribute. Only that attribute moves, and base health and energy
 * move by what the points added or taken are worth: values that came from a game save stay as they were.
 */
export function setAttributePoints(b: Build, key: keyof AttributePoints, points: number): void {
  const want = Number.isFinite(points) ? Math.max(0, Math.min(500, Math.floor(points))) : 0;
  const by = want - pointsOf(b)[key];
  if (!by) return;
  b[key] += PER_POINT.attribute * by;
  b.baseHealth += by * (key === 'physique' ? PER_POINT.healthPhysique : key === 'cunning' ? PER_POINT.healthCunning : PER_POINT.healthSpirit);
  if (key === 'spirit') b.baseEnergy += by * PER_POINT.energySpirit;
}

export const clampLevel = (level: number) => (Number.isFinite(level) ? Math.max(1, Math.min(MAX_LEVEL, Math.floor(level))) : 1);

/** A character with nothing yet: no classes, no skills, no devotions, nothing worn. */
export function newBuild(name: string, level: number): Build {
  const b: Build = { name, level: clampLevel(level), physique: 0, cunning: 0, spirit: 0, baseHealth: 0, baseEnergy: 0, skills: {}, devotionLevels: {}, bindings: {}, equipment: {}, difficulty: 2, toggles: {} };
  applyPoints(b, { physique: 0, cunning: 0, spirit: 0 });
  return b;
}
