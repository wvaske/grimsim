import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SshSource } from './config.ts';

/**
 * Remote access goes through the system OpenSSH client (ssh/scp, present on Windows 10+, macOS
 * and Linux). That way host aliases, keys, agents and jump hosts from ~/.ssh/config just work.
 */
function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 120000, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
      if (err) {
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
        reject(new Error(missing ? `${cmd} not found - install the OpenSSH client` : `${cmd}: ${(stderr || err.message).trim().split('\n').slice(-2).join(' ')}`));
      } else resolve(stdout);
    });
  });
}

function target(src: SshSource): string {
  // nothing that ssh could read as an option
  if (!/^\w[\w.-]*$/.test(src.host) || (src.user && !/^\w[\w.@-]*$/.test(src.user))) throw new Error('invalid SSH host or user');
  return src.user ? `${src.user}@${src.host}` : src.host;
}

function options(src: SshSource, portFlag: string): string[] {
  const o = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'];
  if (src.port) o.push(portFlag, String(src.port));
  if (src.keyFile) o.push('-i', src.keyFile);
  return o;
}

function countFiles(dir: string): number {
  let n = 0;
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) n += countFiles(p);
    else n++;
  }
  return n;
}

/**
 * Copy a remote save directory (characters and shared stashes) into a local mirror.
 * Read-only on the remote side.
 */
export async function pullSaves(src: SshSource, dest: string): Promise<{ files: number }> {
  const t = target(src);
  const remote = src.saveDir.replace(/\/+$/, '');
  mkdirSync(dest, { recursive: true });
  const opts = options(src, '-P');
  // characters (main/ and, when present, user/ for modded characters)
  await run('scp', [...opts, '-rpq', `${t}:${remote}/main`, dest]);
  await run('scp', [...opts, '-rpq', `${t}:${remote}/user`, dest]).catch(() => undefined);
  // shared stash files (softcore/hardcore, base game and expansions)
  await run('scp', [...opts, '-pq', `${t}:${remote}/transfer.*`, dest]).catch(() => undefined);
  return { files: countFiles(dest) };
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** When each remote file was last written (seconds) and its size; undefined for one that is not there. `files` are relative to the save directory. */
export async function remoteInfo(src: SshSource, files: string[]): Promise<({ time: number; size: number } | undefined)[]> {
  const dir = src.saveDir.replace(/\/+$/, '');
  // GNU stat, then BSD stat; a missing file prints "-"
  const cmd = files.map((f) => `(stat -c '%Y %s' -- ${quote(`${dir}/${f}`)} 2>/dev/null || stat -f '%m %z' -- ${quote(`${dir}/${f}`)} 2>/dev/null || echo -)`).join('; ');
  const out = await run('ssh', [...options(src, '-p'), target(src), cmd]);
  const lines = out.trim().split('\n');
  return files.map((_, i) => {
    const m = /^(\d+) (\d+)$/.exec(lines[i] ?? '');
    return m ? { time: Number(m[1]), size: Number(m[2]) } : undefined;
  });
}

/** Copy single files (relative to the save directory) into the mirror, keeping their times. Each arrives beside its place and is then moved in, so a reader never sees half a file. */
export async function pullFiles(src: SshSource, files: string[], dest: string): Promise<void> {
  const dir = src.saveDir.replace(/\/+$/, '');
  for (const f of files) {
    const to = join(dest, f);
    mkdirSync(dirname(to), { recursive: true });
    const tmp = `${to}.incoming`;
    try {
      await run('scp', [...options(src, '-P'), '-pq', `${target(src)}:${dir}/${f}`, tmp]);
      renameSync(tmp, to);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
}

/** Quick reachability check that also reports whether the save directory exists. */
export async function checkRemote(src: SshSource): Promise<string> {
  const remote = src.saveDir.replace(/'/g, `'\\''`);
  const out = await run('ssh', [...options(src, '-p'), target(src), `ls '${remote}/main' | head -50`]);
  return out.trim();
}
