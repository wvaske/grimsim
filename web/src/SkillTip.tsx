import { useEffect, useState, type ReactNode } from 'react';
import type { MasteryLayout } from '../../src/core/layout.ts';
import { api, tex } from './api.ts';
import { allSkills, skillInLine, skillsNamed, type SkillInfo } from './skillinfo.ts';

// read once for the whole page
let cache: Promise<SkillInfo[]> | undefined;
let known: SkillInfo[] | undefined;
let layoutsKnown: MasteryLayout[] | undefined;
function load(): Promise<SkillInfo[]> {
  cache ??= api
    .masteries()
    .then((l) => {
      layoutsKnown = l;
      return (known = allSkills(l));
    })
    .catch((e) => {
      cache = undefined;
      throw e;
    });
  return cache;
}

/** Every class skill, once it has been read. */
export function useAllSkills(): SkillInfo[] {
  const [all, setAll] = useState<SkillInfo[]>(known ?? []);
  useEffect(() => {
    let gone = false;
    load().then((a) => !gone && setAll(a)).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);
  return all;
}

/** A skill as a card: its class, what it needs, what it is and what one point does. */
export function SkillCard({ s }: { s: SkillInfo }) {
  const k = s.skill;
  return (
    <div className="skillcard">
      {k.icon && <img src={tex(k.icon)} alt="" loading="lazy" />}
      <div>
        <b>{k.name}</b> <span className="cls">{s.mastery}</span>
        <div className="meta">
          {s.parentName ? `changes ${s.parentName} · ` : ''}
          needs {s.mastery} level {k.masteryLevel} · up to {k.maxLevel}
          {k.ultimateLevel > k.maxLevel ? ` (${k.ultimateLevel} with bonuses)` : ''}
        </div>
        {k.description && <div className="desc">{k.description}</div>}
        {k.preview.length + k.petPreview.length > 0 && <div className="meta">With one point:</div>}
        {k.preview.map((l, i) => (
          <div className="line" key={i}>
            {l}
          </div>
        ))}
        {k.petPreview.map((l, i) => (
          <div className="line pet" key={'p' + i}>
            Pets: {l}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * A line of an item. When it names a skill ("+2 to Doom Bolt", "Modifies Doom Bolt") or a class
 * ("+1 to all skills in Necromancer"), pointing at it, or tapping it, shows what that is.
 */
export function SkillLine({ text, children }: { text: string; children?: ReactNode }) {
  const ref = skillInLine(text);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState<SkillInfo[] | undefined>(known);
  const [failed, setFailed] = useState(false);
  // "+N to X" lines need the skill names before they can be told from "+10 to Spirit"
  const unsure = !!ref?.skill && !ref.sure;
  useEffect(() => {
    let gone = false;
    if (unsure && !all) load().then((a) => !gone && setAll(a)).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [unsure, all]);
  if (!ref) return <>{children ?? text}</>;
  const show = () => {
    setOpen(true);
    if (!all) {
      setFailed(false);
      load().then(setAll).catch(() => setFailed(true));
    }
  };
  const found = all && ref.skill ? skillsNamed(all, ref.skill) : [];
  const mastery = all && ref.mastery ? layoutsKnown?.find((l) => l.name.toLowerCase() === ref.mastery!.toLowerCase()) : undefined;
  if (unsure && !found.length) return <>{children ?? text}</>;
  return (
    // a tap opens it (the pointer arriving and the focus have usually opened it already); leaving or tapping elsewhere closes it
    <span className="skilltip" tabIndex={0} onMouseEnter={show} onMouseLeave={() => setOpen(false)} onFocus={show} onBlur={() => setOpen(false)} onClick={(e) => (e.stopPropagation(), show())}>
      <span className="skillref">{children ?? text}</span>
      {open && (
        <span className="tip" role="tooltip">
          {!all && (failed ? 'The skills could not be read.' : 'Reading the skills…')}
          {found.map((s) => (
            <SkillCard key={s.skill.record} s={s} />
          ))}
          {mastery && (
            <span className="skillcard">
              <span>
                <b>{mastery.name}</b> <span className="cls">class</span>
                <span className="desc">Every skill of the {mastery.name} mastery: {mastery.skills.length} skills.</span>
              </span>
            </span>
          )}
          {all && !found.length && !mastery && 'Not a class skill: a skill that an item or a constellation grants.'}
        </span>
      )}
    </span>
  );
}
