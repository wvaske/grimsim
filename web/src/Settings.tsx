import { useState } from 'react';
import { api, type Status } from './api.ts';

export function Settings({ status, onChanged, onClose }: { status: Status; onChanged: () => Promise<void>; onClose: () => void }) {
  const [gameDir, setGameDir] = useState(status.config.gameDir);
  const [saveDir, setSaveDir] = useState(status.config.saveDir);
  const [host, setHost] = useState(status.config.ssh?.host ?? '');
  const [user, setUser] = useState(status.config.ssh?.user ?? '');
  const [remoteDir, setRemoteDir] = useState(status.config.ssh?.saveDir ?? '');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMsg('');
    try {
      setMsg(await fn());
      await onChanged();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      const r = await api.saveConfig({ gameDir, saveDir, ssh: host ? { host, user, saveDir: remoteDir } : undefined });
      return r.ready ? 'Saved.' : r.error;
    });
  const pull = () =>
    run(async () => {
      await api.saveConfig({ gameDir, saveDir, ssh: { host, user, saveDir: remoteDir } });
      const r = await api.pull();
      return `Copied ${r.files} files from ${host}.`;
    });

  return (
    <section className="settings panel">
      <h3>Sources</h3>
      <p className="note">Everything is read from your own copy of the game. Nothing is written to save files.</p>
      <label>
        <span>Grim Dawn install directory</span>
        <input value={gameDir} onChange={(e) => setGameDir(e.target.value)} placeholder="…/steamapps/common/Grim Dawn" />
      </label>
      <label>
        <span>Local save directory</span>
        <input value={saveDir} onChange={(e) => setSaveDir(e.target.value)} placeholder="…/My Games/Grim Dawn/save" />
      </label>
      <h4>Saves on another machine (SSH)</h4>
      <div className="row3">
        <label>
          <span>Host</span>
          <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="host name or ~/.ssh/config alias" />
        </label>
        <label>
          <span>User</span>
          <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="optional" />
        </label>
      </div>
      <label>
        <span>Remote save directory</span>
        <input value={remoteDir} onChange={(e) => setRemoteDir(e.target.value)} placeholder="/home/deck/.local/share/Steam/userdata/<id>/219990/remote/save" />
      </label>
      <div className="actions">
        <button disabled={busy} onClick={save}>
          Save
        </button>
        <button disabled={busy || !host || !remoteDir} onClick={pull}>
          Copy saves from remote
        </button>
        <button className="ghost" onClick={onClose}>
          Close
        </button>
        {msg && <span className="note">{msg}</span>}
      </div>
    </section>
  );
}
