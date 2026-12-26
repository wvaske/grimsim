import type { CharEntry } from './api.ts';

/** Links into the page: to one character of a player, or to a player and what they share. Only who it is shared with can open it. */
const base = () => `${window.location.origin}${window.location.pathname}`;
export const charLink = (owner: string, char: string) => `${base()}#c=${encodeURIComponent(`${owner}/${char}`)}`;
export const playerLink = (name: string) => `${base()}#p=${encodeURIComponent(name)}`;

/** A shared character's id as its owner knows it. */
export const innerId = (c: CharEntry) => (c.source === 'shared' ? c.id.replace(/^shared:\d+:/, '') : c.id);

export type Link = { kind: 'char'; owner: string; char: string } | { kind: 'player'; name: string };
export function readLink(hash = window.location.hash): Link | undefined {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const c = q.get('c');
  const i = c?.indexOf('/') ?? -1;
  if (c && i > 0) return { kind: 'char', owner: c.slice(0, i), char: c.slice(i + 1) };
  const p = q.get('p');
  return p ? { kind: 'player', name: p } : undefined;
}
/** The address bar without the link, once it has been followed. */
export function clearLink(): void {
  if (readLink()) window.history.replaceState(null, '', window.location.pathname + window.location.search);
}

/** The character a link points at, among those this player can open. */
export function findLinked(chars: CharEntry[], me: string, owner: string, char: string): CharEntry | undefined {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return same(owner, me) ? chars.find((c) => c.source !== 'shared' && c.id === char) : chars.find((c) => c.source === 'shared' && same(c.owner ?? '', owner) && innerId(c) === char);
}

export function CopyLink({ link, label = 'Copy link' }: { link: string; label?: string }) {
  return (
    <button
      key={link}
      className="ghost"
      title={link}
      onClick={(e) => {
        const b = e.currentTarget;
        const say = (text: string) => {
          b.textContent = text;
          setTimeout(() => (b.textContent = label), 1500);
        };
        // where the browser will not copy, the link is shown to be copied by hand
        const byHand = () => void window.prompt('Copy this link:', link);
        try {
          navigator.clipboard.writeText(link).then(() => say('Copied'), byHand);
        } catch {
          byHand();
        }
      }}
    >
      {label}
    </button>
  );
}
