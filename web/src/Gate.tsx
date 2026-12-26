import { useEffect, useState } from 'react';
import { App } from './App.tsx';
import { actAs, api, type Me } from './api.ts';

/** An invite link carries its code after the #, which a browser keeps to itself: it is not sent to any server or written to a log. */
const inviteFromLink = () => new URLSearchParams(window.location.hash.replace(/^#/, '')).get('invite') ?? '';

/** On a server where players sign in, the app is only shown to someone who has. Anywhere else it is shown as it is. */
export function Gate() {
  const [state, setState] = useState<{ accounts: boolean; user?: Me }>();
  const [error, setError] = useState('');
  const load = () =>
    api
      .me()
      .then(setState)
      .catch((e) => setError((e as Error).message));
  useEffect(() => {
    void load();
    const out = () => setState((s) => (s?.accounts ? { accounts: true } : s));
    const other = () => void load();
    window.addEventListener('grimsim-signed-out', out);
    window.addEventListener('grimsim-other-user', other);
    return () => {
      window.removeEventListener('grimsim-signed-out', out);
      window.removeEventListener('grimsim-other-user', other);
    };
  }, []);
  actAs(state?.user?.name ?? '');
  if (!state) return <div className="signin">{error ? <div className="banner bad">{error}</div> : <p className="note">Loading…</p>}</div>;
  if (!state.accounts) return <App />;
  if (!state.user) return <SignIn onDone={(user) => setState({ accounts: true, user })} />;
  // a new key for a new player: nothing one player had on screen is left for the next
  return <App key={state.user.name} me={state.user} onSignedOut={() => setState({ accounts: true })} />;
}

function SignIn({ onDone }: { onDone: (user: Me) => void }) {
  const [invite, setInvite] = useState(inviteFromLink);
  const [mode, setMode] = useState<'in' | 'new'>(invite ? 'new' : 'in');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const mismatch = mode === 'new' && again !== '' && again !== password;
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const r = mode === 'in' ? await api.login(name.trim(), password) : await api.signup(name.trim(), password, invite.trim());
      // the code has done its work: take it out of the address bar
      // (a link to a character or a player stays: it is followed once signed in)
      if (inviteFromLink()) window.history.replaceState(null, '', window.location.pathname);
      onDone(r.user);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="signin">
      <form
        className="panel"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h1>grimsim</h1>
        <div className="signin-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'in'} className={mode === 'in' ? 'on' : ''} onClick={() => setMode('in')}>
            Sign in
          </button>
          <button type="button" role="tab" aria-selected={mode === 'new'} className={mode === 'new' ? 'on' : ''} onClick={() => setMode('new')}>
            I have an invite
          </button>
        </div>
        {mode === 'new' && (
          <label>
            <span>Invite code</span>
            <input value={invite} onChange={(e) => setInvite(e.target.value)} autoComplete="off" required />
          </label>
        )}
        <label>
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" autoFocus required minLength={3} maxLength={24} />
        </label>
        <label>
          <span>Password{mode === 'new' ? ' (10 characters or more)' : ''}</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'in' ? 'current-password' : 'new-password'} required minLength={mode === 'new' ? 10 : 1} maxLength={200} />
        </label>
        {mode === 'new' && (
          <label>
            <span>Password again</span>
            <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
          </label>
        )}
        {mismatch && <p className="note bad">The two passwords are not the same.</p>}
        {error && <p className="note bad">{error}</p>}
        <button type="submit" disabled={busy || mismatch}>
          {mode === 'in' ? 'Sign in' : 'Make my account'}
        </button>
        <p className="note">This server is invite only. Ask whoever runs it for a code.</p>
      </form>
    </div>
  );
}
