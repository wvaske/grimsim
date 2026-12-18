import type { MasteryLayout, SkillNode } from '../../src/core/layout.ts';

/** A skill with the class that has it. */
export interface SkillInfo {
  skill: SkillNode;
  mastery: string;
  /** For a modifier: the name of the skill it changes. */
  parentName?: string;
}

/** Every class skill, in the order of the game's mastery list. */
export function allSkills(layouts: MasteryLayout[]): SkillInfo[] {
  const out: SkillInfo[] = [];
  for (const l of layouts) {
    const byRecord = new Map(l.skills.map((s) => [s.record.toLowerCase(), s]));
    for (const s of l.skills) out.push({ skill: s, mastery: l.name, parentName: s.parent ? byRecord.get(s.parent.toLowerCase())?.name : undefined });
  }
  return out;
}

/** Skills where every word is found in the name, the class, the description or what the skill does; names that match come first. */
export function searchSkills(all: SkillInfo[], text: string): SkillInfo[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored: { s: SkillInfo; score: number; i: number }[] = [];
  all.forEach((s, i) => {
    const name = s.skill.name.toLowerCase();
    const rest = [s.mastery, s.parentName ?? '', s.skill.description, ...s.skill.preview, ...s.skill.petPreview.map((l) => 'pets: ' + l)].join('\n').toLowerCase();
    if (!words.every((w) => name.includes(w) || rest.includes(w))) return;
    const inName = words.filter((w) => name.includes(w)).length;
    scored.push({ s, score: (name === words.join(' ') ? 100 : 0) + inName * 10 + (words.some((w) => s.mastery.toLowerCase().includes(w)) ? 1 : 0), i });
  });
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.s);
}

/**
 * What a line about a skill refers to: "+2 to Doom Bolt" and "Modifies Doom Bolt" name a skill,
 * "+1 to all skills in Necromancer" a class. Undefined for any other line. A "+N to X" line
 * is only a skill when X is the name of one (`sure` is false): the caller checks.
 */
export function skillInLine(line: string): { skill?: string; mastery?: string; sure?: boolean } | undefined {
  const all = /^\+\d+ to all skills in (.+)$/i.exec(line);
  if (all) return { mastery: all[1].trim() };
  if (/^\+\d+ to all skills$/i.test(line)) return undefined;
  const m = /^(\+\d+ to|Modifies) (?!\d)(.+)$/i.exec(line);
  // "+10 to Spirit" has the same shape as a skill bonus: only a known skill name makes it one
  return m ? { skill: m[2].trim(), sure: /^modifies$/i.test(m[1]) } : undefined;
}

/** The class skills with this name (the same name can be in more than one class). */
export function skillsNamed(all: SkillInfo[], name: string): SkillInfo[] {
  const n = name.toLowerCase();
  return all.filter((s) => s.skill.name.toLowerCase() === n);
}
