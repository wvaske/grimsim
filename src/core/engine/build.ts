import type { CharacterSave, SaveItem } from '../save/types.ts';
import { EQUIP_SLOTS } from '../save/types.ts';
import type { Build, ItemRef, Slot } from './types.ts';

export function itemRefFromSave(it: SaveItem): ItemRef | undefined {
  if (!it.base) return undefined;
  const asc = it.extra[0];
  return {
    base: it.base,
    prefix: it.prefix || undefined,
    suffix: it.suffix || undefined,
    modifier: it.modifier || undefined,
    component: it.component || undefined,
    relicBonus: it.relicBonus || undefined,
    augment: it.augment || undefined,
    ascendant: typeof asc === 'string' ? asc : undefined,
    seed: it.seed,
  };
}

/** Turn an imported character save into a build the simulation can run. */
export function buildFromSave(save: CharacterSave): Build {
  const bio = save.bio;
  const build: Build = {
    name: save.name,
    level: bio?.level ?? save.level,
    classTag: save.classTag,
    hardcore: !!save.hardcore,
    physique: bio?.physique ?? 50,
    cunning: bio?.cunning ?? 50,
    spirit: bio?.spirit ?? 50,
    baseHealth: bio?.health ?? 250,
    baseEnergy: bio?.energy ?? 250,
    skills: {},
    devotionLevels: {},
    bindings: {},
    equipment: {},
    difficulty: Math.min(2, save.info?.greatestDifficulty ?? 0),
    toggles: {},
  };
  for (const s of save.skills ?? []) {
    const k = s.name.toLowerCase();
    if (s.level > 0) build.skills[k] = s.level;
    if (s.level > 0 && k.includes('/devotion/') && s.devotionLevel > 0) build.devotionLevels[k] = s.devotionLevel;
    if (s.level > 0 && s.autocastSkill) build.bindings[s.autocastSkill.toLowerCase()] = k;
  }
  // a celestial power can also sit on a skill an item grants
  for (const s of save.itemSkills ?? []) if (s.autocastSkill && s.name) build.bindings[s.autocastSkill.toLowerCase()] = s.name.toLowerCase();
  const inv = save.inventory;
  if (inv) {
    EQUIP_SLOTS.forEach((slot, i) => {
      const ref = inv.equipment[i] && itemRefFromSave(inv.equipment[i]);
      if (ref) build.equipment[slot as Slot] = ref;
    });
    const hands = inv.alternate ? inv.weapon2 : inv.weapon1;
    const main = hands[0] && itemRefFromSave(hands[0]);
    const off = hands[1] && itemRefFromSave(hands[1]);
    if (main) build.equipment.mainhand = main;
    if (off) build.equipment.offhand = off;
  }
  return build;
}
