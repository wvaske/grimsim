import { useEffect, useState } from 'react';
import { api, type SyncKey } from './api.ts';

type Os = 'linux' | 'windows';
const day = (t: number) => new Date(t).toLocaleString();

function Command({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="command">
      <pre aria-label={label}>{text}</pre>
      <button
        className="ghost"
        onClick={() => {
          const done = () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          };
          // where the browser will not copy, the text is selected for the player to copy
          const select = () => window.getSelection()?.selectAllChildren(document.querySelector('.syncsetup .command pre')!);
          try {
            navigator.clipboard.writeText(text).then(done, select);
          } catch {
            select();
          }
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

/** Getting the sync program onto the machine the game runs on: the downloads, and the steps for a Steam Machine and for Windows. */
export function SyncSetup({ onChecked }: { onChecked?: () => void }) {
  const [os, setOs] = useState<Os>(/Windows/i.test(navigator.userAgent) ? 'windows' : 'linux');
  const [keys, setKeys] = useState<SyncKey[]>([]);
  const [fresh, setFresh] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const server = window.location.origin;
  const load = () =>
    api
      .syncKeys()
      .then((r) => setKeys(r.keys))
      .catch((e) => setError((e as Error).message));
  useEffect(() => void load(), []);

  // without a new key the command has none: the installer keeps the settings it has, or asks for a key
  const command = os === 'linux' ? `curl -fsSL ${server}/download/install.sh | bash -s -- ${server}${fresh ? ` ${fresh}` : ''}` : `& ([scriptblock]::Create((irm ${server}/download/install.ps1))) -Server ${server}${fresh ? ` -Key ${fresh}` : ''}`;
  const working = keys.filter((k) => k.used);

  return (
    <section className="panel syncsetup">
      <h3>Sync program</h3>
      <p className="note">
        A small program for the machine you play Grim Dawn on. It sends your saves here whenever the game writes them, and puts a save the server has changed (an item stored, taken out or traded) back into your save folder, only while the game is closed, keeping
        a copy of the old file. It signs in with a key that reaches nothing but the save sync, not with your password.
      </p>
      {error && <div className="banner bad">{error}</div>}
      <div className="row" role="tablist" aria-label="Which machine">
        <button role="tab" aria-selected={os === 'linux'} className={os === 'linux' ? 'on' : 'ghost'} onClick={() => setOs('linux')}>
          Steam Machine, Steam Deck, Linux
        </button>
        <button role="tab" aria-selected={os === 'windows'} className={os === 'windows' ? 'on' : 'ghost'} onClick={() => setOs('windows')}>
          Windows PC
        </button>
      </div>

      <h4>1. Make a key for that machine</h4>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          setError('');
          api
            .newSyncKey(name || (os === 'linux' ? 'Steam Machine' : 'Windows PC'))
            .then((r) => {
              setKeys(r.keys);
              setFresh(r.key);
              setName('');
            })
            .catch((x) => setError((x as Error).message));
        }}
      >
        <input placeholder={os === 'linux' ? 'Steam Machine' : 'Windows PC'} aria-label="Name for the key" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit">New key</button>
      </form>
      {fresh ? (
        <p className="note">
          Your new key, shown this once: <code className="secret">{fresh}</code>. It is already in the command below.
        </p>
      ) : (
        <p className="note">The key is shown once and put into the command below. One key per machine.</p>
      )}

      <h4>2. Run one command on that machine</h4>
      {os === 'linux' ? (
        <ol>
          <li>
            On a Steam Machine or Steam Deck, press the Steam button, choose <b>Power</b>, then <b>Switch to Desktop</b>. Open <b>Konsole</b> from the menu. (On another Linux machine, open any terminal.)
          </li>
          <li>Open this page in the browser there to copy the command, or type it. Paste it into Konsole and press Enter.</li>
        </ol>
      ) : (
        <ol>
          <li>
            Press the Windows key, type <b>PowerShell</b>, and open <b>Windows PowerShell</b>. It does not need to run as administrator.
          </li>
          <li>Paste this command and press Enter. If Python is not on the PC, it offers to install it (through winget), or you can install it from python.org first.</li>
        </ol>
      )}
      <Command text={command} label="The command to run" />
      {!fresh && <p className="note">Make a key in step 1 and it is added to this command. Without one, the installer asks for a key on a new machine, and on a machine that is already set up it only updates the program.</p>}
      <p className="note">
        The installer downloads the program, finds your save folder, sends your saves once, and sets the program to start by itself:{' '}
        {os === 'linux' ? 'as a service of your user, running whenever the machine is on, also in Gaming Mode.' : 'from your Startup folder, without a window, whenever you sign in to Windows.'} Running the same command again later updates the program.
      </p>

      <h4>3. Check that it works</h4>
      {working.length ? (
        <p className="note">Working: {working.map((k) => `${k.name} last synced ${day(k.used!)}`).join('; ')}.</p>
      ) : (
        <p className="note">No machine has synced yet. After the command has finished, your characters appear in the list at the top and under My saves.</p>
      )}
      <div className="row">
        <button
          className="ghost"
          onClick={() => {
            void load();
            onChecked?.();
          }}
        >
          Check again
        </button>
      </div>
      {keys.length > 0 && (
        <table className="plain">
          <thead>
            <tr>
              <th>Key</th>
              <th>Made</th>
              <th>Last used</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id}>
                <td>{k.name}</td>
                <td>{day(k.created)}</td>
                <td>{k.used ? day(k.used) : 'never'}</td>
                <td className="acts">
                  <button
                    className="ghost"
                    onClick={() => {
                      if (window.confirm(`Remove the key "${k.name}"? The machine that uses it stops syncing.`))
                        void api
                          .dropSyncKey(k.id)
                          .then((r) => {
                            setKeys(r.keys);
                            // a key just made may be the one removed: its command is not shown any more
                            setFresh('');
                          })
                          .catch((x) => setError((x as Error).message));
                    }}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h4>Good to know</h4>
      <ul>
        <li>A changed save is written only while Grim Dawn is closed. Quit to the desktop (or close the game) and it is in place within seconds; then start the game again.</li>
        <li>
          Old save files are kept, the last hundred: in <code>{os === 'linux' ? '~/.local/share/grimsim-sync/backups' : '%USERPROFILE%\\.local\\share\\grimsim-sync\\backups'}</code>.
        </li>
        <li>
          What it has done: {os === 'linux' ? <code>journalctl --user -u grimsim-sync -n 30</code> : <code>Get-Content "$env:LOCALAPPDATA\grimsim-sync\sync.log" -Tail 30</code>}
        </li>
        <li>
          To take it off:{' '}
          {os === 'linux' ? (
            <code>systemctl --user disable --now grimsim-sync</code>
          ) : (
            <>
              press Windows+R, open <code>shell:startup</code>, delete <b>grimsim-sync</b>, and sign out
            </>
          )}
          ; then remove its key here.
        </li>
        <li>With Steam Cloud on, Steam keeps syncing your saves as before; the two do not get in each other's way.</li>
        <li>Consoles cannot be synced: an Xbox does not let any program read or write its save files, and Grim Dawn has no cross-save between Xbox and PC.</li>
      </ul>

      <h4>The files</h4>
      <p className="note">
        To set it up by hand instead, or to read what you are running: the program is one Python file and needs Python 3.8 or later and nothing else.
      </p>
      <div className="row">
        <a className="ghost" href="/download/grimsim_sync.py" download>
          grimsim_sync.py
        </a>
        <a className="ghost" href="/download/install.sh" download>
          install.sh (Linux)
        </a>
        <a className="ghost" href="/download/install.ps1" download>
          install.ps1 (Windows)
        </a>
        <a className="ghost" href="/download/grimsim-sync.service" download>
          grimsim-sync.service
        </a>
      </div>
      <p className="note">
        By hand: <code>python3 grimsim_sync.py --init --server {server} --key gs_...</code> once, then <code>python3 grimsim_sync.py</code> to run it.
      </p>
    </section>
  );
}
