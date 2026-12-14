import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client, type SFTPWrapper } from 'ssh2';
import type { SshSource } from './config.ts';

function connect(src: SshSource): Promise<Client> {
  return new Promise((resolve, reject) => {
    const keys = src.keyFile ? [src.keyFile] : ['id_ed25519', 'id_ecdsa', 'id_rsa'].map((k) => join(homedir(), '.ssh', k)).filter(existsSync);
    let i = 0;
    const attempt = () => {
      const c = new Client();
      const key = keys[i];
      c.on('ready', () => resolve(c));
      c.on('error', (e) => {
        if (/authentication/i.test(e.message) && ++i < keys.length) attempt();
        else reject(new Error(`SSH ${src.user}@${src.host}: ${e.message}`));
      });
      c.connect({
        host: src.host,
        port: src.port ?? 22,
        username: src.user,
        agent: process.env.SSH_AUTH_SOCK,
        privateKey: key ? readFileSync(key) : undefined,
        readyTimeout: 10000,
      });
    };
    attempt();
  });
}

const sftpOf = (c: Client) => new Promise<SFTPWrapper>((res, rej) => c.sftp((e, s) => (e ? rej(e) : res(s))));
const readdir = (s: SFTPWrapper, p: string) => new Promise<{ filename: string; attrs: { mtime: number; size: number; isDirectory(): boolean } }[]>((res, rej) => s.readdir(p, (e, l) => (e ? rej(e) : res(l as never))));
const readFile = (s: SFTPWrapper, p: string) => new Promise<Buffer>((res, rej) => s.readFile(p, (e, d) => (e ? rej(e) : res(d))));

/**
 * Copy character files and shared stashes from a remote save directory into a local mirror.
 * Read-only on the remote side. Returns the files copied.
 */
export async function pullSaves(src: SshSource, dest: string): Promise<{ files: string[]; skipped: number }> {
  const c = await connect(src);
  try {
    const s = await sftpOf(c);
    const files: string[] = [];
    let skipped = 0;
    const fetch = async (rel: string, mtime: number) => {
      const out = join(dest, rel);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, await readFile(s, `${src.saveDir}/${rel}`));
      utimesSync(out, mtime, mtime);
      files.push(rel);
    };
    for (const e of await readdir(s, src.saveDir)) {
      if (!e.attrs.isDirectory() && /\.(gst|gsh|bst|cst|dst)$/i.test(e.filename)) await fetch(e.filename, e.attrs.mtime);
    }
    for (const group of ['main', 'user']) {
      let chars;
      try {
        chars = await readdir(s, `${src.saveDir}/${group}`);
      } catch {
        continue;
      }
      for (const ch of chars) {
        if (!ch.attrs.isDirectory()) continue;
        try {
          const inner = await readdir(s, `${src.saveDir}/${group}/${ch.filename}`);
          const gdc = inner.find((f) => f.filename.toLowerCase() === 'player.gdc');
          if (gdc) await fetch(`${group}/${ch.filename}/${gdc.filename}`, gdc.attrs.mtime);
          else skipped++;
        } catch {
          skipped++;
        }
      }
    }
    return { files, skipped };
  } finally {
    c.end();
  }
}
