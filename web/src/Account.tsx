import { useEffect, useState } from 'react';
import { charLink, CopyLink, playerLink } from './links.tsx';
import { api, type CharEntry, type Invite, type Me, type Sharing, type SyncKey } from './api.ts';

const day = (t: number) => new Date(t).toLocaleDateString();

/** What a signed-in player manages besides characters: who sees them, the password, invites (admin) and keys for the sync program. */
export function Account({ me, character, onSignedOut, onClose, onShared }: { me: Me; character?: CharEntry; onSignedOut: () => void; onClose: () => void; onShared: () => void }) {
  const [error, setError] = useState('');
  const [users, setUsers] = useState<string[]>([]);
  const fail = (e: unknown) => setError((e as Error).message);
  useEffect(() => {
    api
      .users()
      .then((u) => setUsers(u.map((x) => x.name).filter((n) => n !== me.name)))
      .catch(fail);
  }, [me.name]);
  return (
    <section className="settings panel account">
      <h3>
        {me.name}
        {me.admin ? ' (admin)' : ''}
        <span>
          <button
            className="ghost"
            onClick={() =>
              void api
                .logout()
                .then(onSignedOut)
                .catch(fail)
            }
          >
            Sign out
          </button>{' '}
          <button className="ghost" onClick={onClose}>
            Close
          </button>
        </span>
      </h3>
      {error && <p className="note bad">{error}</p>}
      {character && <Share key={character.id} me={me} character={character} users={users} onError={fail} onShared={onShared} />}
      <Password onError={fail} />
      <Keys onError={fail} />
      {me.admin && <Invites onError={fail} />}
    </section>
  );
}

function Share({ me, character, users, onError, onShared }: { me: Me; character: CharEntry; users: string[]; onError: (e: unknown) => void; onShared: () => void }) {
  const [sharing, setSharing] = useState<Sharing>();
  /** One change at a time: each sends the whole list, so two at once would undo each other. */
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api.sharing(character.id).then(setSharing).catch(onError);
  }, [character.id]);
  const set = (everyone: boolean, names: string[]) => {
    if (saving) return;
    setSaving(true);
    return api
      .setSharing(character.id, everyone, names)
      .then((s) => {
        setSharing(s);
        onShared();
      })
      .catch(onError)
      .finally(() => setSaving(false));
  };
  return (
    <div className="account-part">
      <h4>Who can see {character.name}</h4>
      <p className="note">Others can look at a shared character and make a copy of their own. Only you can change it.</p>
      {sharing && (
        <div className="checks">
          <label>
            <input type="checkbox" disabled={saving} checked={sharing.everyone} onChange={(e) => void set(e.target.checked, sharing.users)} /> Everyone on this server
          </label>
          {!sharing.everyone &&
            users.map((u) => (
              <label key={u}>
                <input type="checkbox" disabled={saving} checked={sharing.users.includes(u)} onChange={(e) => void set(false, e.target.checked ? [...sharing.users, u] : sharing.users.filter((x) => x !== u))} /> {u}
              </label>
            ))}
          {!sharing.everyone && users.length === 0 && <span className="note">Nobody else has an account yet.</span>}
        </div>
      )}
      {sharing && (
        <div className="row">
          <span className="note">
            {sharing.everyone || sharing.users.length ? `A link opens ${character.name} for ${sharing.everyone ? 'any player on this server' : sharing.users.join(', ')}, once signed in.` : `Nobody can open a link to ${character.name} until you share it above.`}
          </span>
          <span>
            <CopyLink link={charLink(me.name, character.id)} label="Copy link to this character" /> <CopyLink link={playerLink(me.name)} label="Copy link to all I share" />
          </span>
        </div>
      )}
    </div>
  );
}

function Password({ onError }: { onError: (e: unknown) => void }) {
  const [open, setOpen] = useState(false);
  const [old, setOld] = useState('');
  const [next, setNext] = useState('');
  const [done, setDone] = useState(false);
  if (!open)
    return (
      <div className="account-part">
        <button className="ghost" onClick={() => setOpen(true)}>
          Change password
        </button>
        {done && <span className="note"> Changed. Other browsers were signed out and the sync keys removed: make new ones.</span>}
      </div>
    );
  return (
    <form
      className="account-part row"
      onSubmit={(e) => {
        e.preventDefault();
        api
          .setPassword(old, next)
          .then(() => {
            setOpen(false);
            setDone(true);
            setOld('');
            setNext('');
          })
          .catch(onError);
      }}
    >
      <input type="password" placeholder="Current password" aria-label="Current password" autoComplete="current-password" value={old} onChange={(e) => setOld(e.target.value)} required />
      <input type="password" placeholder="New password (10 or more)" aria-label="New password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} required />
      <button className="ghost" type="submit">
        Change
      </button>
      <button className="ghost" type="button" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </form>
  );
}

function Keys({ onError }: { onError: (e: unknown) => void }) {
  const [keys, setKeys] = useState<SyncKey[]>([]);
  const [fresh, setFresh] = useState('');
  const [name, setName] = useState('');
  useEffect(() => {
    api
      .syncKeys()
      .then((r) => setKeys(r.keys))
      .catch(onError);
  }, []);
  return (
    <div className="account-part">
      <h4>Keys for the sync program</h4>
      <p className="note">The sync program on your gaming machine sends your saves here and puts delivered items into them. It signs in with a key, not your password.</p>
      {keys.map((k) => (
        <div className="row" key={k.id}>
          <span>
            {k.name} <i className="note">made {day(k.created)}, {k.used ? `last used ${day(k.used)}` : 'never used'}</i>
          </span>
          <button
            className="ghost"
            onClick={() =>
              void api
                .dropSyncKey(k.id)
                .then((r) => {
                  setKeys(r.keys);
                  setFresh('');
                })
                .catch(onError)
            }
          >
            Remove
          </button>
        </div>
      ))}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          api
            .newSyncKey(name)
            .then((r) => {
              setKeys(r.keys);
              setFresh(r.key);
              setName('');
            })
            .catch(onError);
        }}
      >
        <input placeholder="Which machine (e.g. Steam Deck)" aria-label="Name for the key" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="ghost" type="submit">
          New key
        </button>
      </form>
      {fresh && (
        <p className="note">
          Copy this now, it is not shown again: <code className="secret">{fresh}</code>
        </p>
      )}
    </div>
  );
}

function Invites({ onError }: { onError: (e: unknown) => void }) {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [fresh, setFresh] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    api
      .invites()
      .then((r) => setInvites(r.invites))
      .catch(onError);
  }, []);
  const now = Date.now();
  return (
    <div className="account-part">
      <h4>Invites</h4>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          api
            .invite(note)
            .then((r) => {
              setInvites(r.invites);
              setFresh(r.code);
              setNote('');
            })
            .catch(onError);
        }}
      >
        <input placeholder="Who it is for" aria-label="Who the invite is for" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="ghost" type="submit">
          New invite
        </button>
      </form>
      {fresh && (
        <p className="note">
          Send this link, it works once and for two weeks and is not shown again: <code className="secret">{`${window.location.origin}/#invite=${fresh}`}</code>
        </p>
      )}
      {invites.map((i) => (
        <div className="row" key={i.id}>
          <span>
            {i.note || 'invite'} <i className="note">{i.usedBy ? `used by ${i.usedBy}` : i.expires < now ? 'ran out' : `open until ${day(i.expires)}`}</i>
          </span>
          {!i.usedBy && (
            <button
              className="ghost"
              onClick={() =>
                void api
                  .revokeInvite(i.id)
                  .then((r) => {
                    setInvites(r.invites);
                    setFresh('');
                  })
                  .catch(onError)
              }
            >
              Take back
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
