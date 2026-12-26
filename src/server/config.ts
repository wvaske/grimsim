import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface SshSource {
  host: string;
  user: string;
  port?: number;
  /** Remote Grim Dawn save directory (the one that contains main/ and transfer.gst). */
  saveDir: string;
  /** Private key file. When unset, the SSH agent and the default keys in ~/.ssh are tried. */
  keyFile?: string;
  /** The item record the watcher keeps on that machine (tools/steam-watcher), relative to the home folder there. Unset: where the watcher puts it by itself. */
  watchRecord?: string;
}

export interface Config {
  /** Grim Dawn install directory (or a copy of its database/ and resources/ folders). */
  gameDir: string;
  /** Local save directory. */
  saveDir: string;
  ssh?: SshSource;
  port: number;
  /** Address to listen on. 127.0.0.1 (the default) is this machine only; 0.0.0.0 opens it to the network. */
  host: string;
  /** Allow Sources to be changed from other machines on a private network. Off by default; can only be set in the config file. */
  remoteSources?: boolean;
  /** Extra names the app is reached by that may be used to change Sources (addresses and localhost always may). */
  trustedHosts?: string[];
  /** Allow the app to write to game saves (add an item). Off by default; can only be set in the config file. */
  saveEdits?: boolean;
  /** Players sign in with accounts (invite only), and each has their own saves and builds. Off by default; can only be set in the config file or by GRIMSIM_MULTIUSER=1. */
  multiUser?: boolean;
}

const FILE = resolve(process.env.GRIMSIM_CONFIG ?? 'grimsim.config.json');

export function loadConfig(): Config {
  const base: Config = {
    gameDir: process.env.GD_GAME ?? (existsSync('data/game') ? resolve('data/game') : ''),
    saveDir: process.env.GD_SAVE ?? (existsSync('data/save') ? resolve('data/save') : ''),
    port: Number(process.env.PORT ?? 4777),
    host: '127.0.0.1',
  };
  if (existsSync(FILE)) {
    try {
      Object.assign(base, JSON.parse(readFileSync(FILE, 'utf8')));
    } catch (e) {
      console.error(`Ignoring unreadable ${FILE}: ${(e as Error).message}`);
    }
  }
  if (process.env.PORT) base.port = Number(process.env.PORT);
  if (process.env.HOST) base.host = process.env.HOST;
  return base;
}

export function saveConfig(c: Config): void {
  writeFileSync(FILE, JSON.stringify(c, null, 2) + '\n');
}
