import { useEffect, useState } from 'react';
import { api, type CharEntry, type Me } from './api.ts';
import { charLink, CopyLink, innerId, playerLink } from './links.tsx';

/** The players on this server, and for each the characters they share with you. */
export function Players({ me, chars, player, onPlayer, onOpen, onClose }: { me: Me; chars: CharEntry[]; player: string; onPlayer: (name: string) => void; onOpen: (id: string) => void; onClose: () => void }) {
  const [names, setNames] = useState<string[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    api
      .users()
      .then((u) => setNames(u.map((x) => x.name).sort((a, b) => a.localeCompare(b))))
      .catch((e) => setError((e as Error).message));
  }, []);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const known = names?.find((n) => same(n, player));
  const mine = same(player, me.name);
  const of = (name: string) => (same(name, me.name) ? chars.filter((c) => c.source !== 'shared' && c.shared) : chars.filter((c) => c.source === 'shared' && same(c.owner ?? '', name)));
  const shown = known ? of(known) : [];
  return (
    <section className="settings panel account players">
      <h3>
        Players
        <span>
          <button className="ghost" onClick={onClose}>
            Close
          </button>
        </span>
      </h3>
      {error && <p className="note bad">{error}</p>}
      <div className="row who" role="tablist" aria-label="Players">
        {names?.map((n) => (
          <button key={n} role="tab" aria-selected={same(n, player)} className={same(n, player) ? 'on' : 'ghost'} onClick={() => onPlayer(n)}>
            {n}
            {same(n, me.name) ? ' (you)' : ''} <small>{of(n).length || ''}</small>
          </button>
        ))}
      </div>
      {names && !known && <p className="note">There is no player named {player} on this server.</p>}
      {known && (
        <div className="account-part">
          <h4>
            {mine ? 'Characters you share' : `Characters ${known} shares with you`} <CopyLink link={playerLink(known)} label="Copy link to this page" />
          </h4>
          {mine && <p className="note">Each player sees here only the ones you share with them. Choose who sees a character under your name, top right, with that character on screen.</p>}
          {shown.length === 0 && <p className="note">{mine ? 'You share none yet.' : `${known} shares nothing with you yet.`}</p>}
          {shown.map((c) => (
            <div className="row" key={c.id}>
              <span>
                <b>{mine ? c.name : c.name.replace(/ \([^)]*\)$/, '')}</b>{' '}
                <i className="note">
                  level {c.level} {c.className}
                  {innerId(c).startsWith('saved:') ? ', a saved build' : ''}
                  {c.hardcore ? ', hardcore' : ''}
                </i>
              </span>
              <span>
                <button className="ghost" onClick={() => onOpen(c.id)}>
                  Open
                </button>{' '}
                <CopyLink link={charLink(known, innerId(c))} />
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
