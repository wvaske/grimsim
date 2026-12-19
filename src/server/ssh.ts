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

/**
 * A file on the other machine from byte `offset` on, and its whole size now. The path is relative
 * to the home folder there (or absolute). Read-only. A file that is not there has size -1.
 */
export function remoteTail(src: SshSource, path: string, offset: number): Promise<{ size: number; data: Buffer }> {
  if (!/^[\w .()\/-]+$/.test(path) || path.split('/').includes('..')) return Promise.reject(new Error('invalid path of the watcher record'));
  if (!Number.isSafeInteger(offset) || offset < 0) return Promise.reject(new Error('invalid offset'));
  const f = quote(path);
  // the size on a line by itself, then the bytes
  // no such file (no watcher there) answers "-"
  const cmd = `[ -f ${f} ] || { echo -; exit 0; }; stat -c %s -- ${f} && tail -c +${offset + 1} -- ${f}`;
  return new Promise((resolve, reject) => {
    execFile('ssh', [...options(src, '-p'), target(src), cmd], { timeout: 120000, maxBuffer: 256 << 20, encoding: 'buffer' }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`ssh: ${(stderr.toString() || err.message).trim().split('\n').slice(-2).join(' ')}`));
      const nl = stdout.indexOf(10);
      if (stdout.subarray(0, 2).toString() === '-\n') return resolve({ size: -1, data: Buffer.alloc(0) });
      const size = Number(stdout.subarray(0, Math.max(0, nl)).toString());
      if (nl < 0 || !Number.isSafeInteger(size)) return reject(new Error('unexpected answer reading the watcher record'));
      resolve({ size, data: stdout.subarray(nl + 1) });
    });
  });
}

/** Whether Grim Dawn is running on the other machine. A running game holds its saves in memory and writes over the files. */
export async function gameRunning(src: SshSource): Promise<boolean> {
  // the bracket keeps the search from finding its own command line
  const out = await run('ssh', [...options(src, '-p'), target(src), `pgrep -fi '[G]rim [D]awn' >/dev/null && echo yes || echo no`]);
  return out.trim() !== 'no';
}

/**
 * Put `local` in place of a save file (relative to the save directory) on the other machine.
 * The file there has to still be the one with hash `was` (sha256), and the game must not be
 * running; a copy of the old file is kept in `backupDir` (relative to the home folder there).
 * The new file arrives beside the old one and is moved over it in one step.
 */
export async function replaceRemote(src: SshSource, rel: string, local: string, was: string, backupDir: string): Promise<void> {
  if (!/^[\w .()\/-]+$/.test(rel) || rel.split('/').includes('..') || !/^[\w.\/-]+$/.test(backupDir) || !/^[0-9a-f]{64}$/.test(was)) throw new Error('invalid save path');
  const file = `${src.saveDir.replace(/\/+$/, '')}/${rel}`;
  const incoming = `${file}.grimsim-new`;
  const backup = `${backupDir}/${rel}`;
  try {
    await run('scp', [...options(src, '-P'), '-q', local, `${target(src)}:${incoming}`]);
  } catch (e) {
    // a copy that broke off half way is not left beside the save
    await run('ssh', [...options(src, '-p'), target(src), `rm -f -- ${quote(incoming)}`]).catch(() => undefined);
    throw e;
  }
  await run('ssh', [...options(src, '-p'), target(src), replaceCommand(file, incoming, backup, was)]);
}

/** The shell command of `replaceRemote`: every step has to hold for the next to run, and the incoming file never stays behind. */
export function replaceCommand(file: string, incoming: string, backup: string, was: string, checkGame = true): string {
  const steps = [
    `f=${quote(file)}; n=${quote(incoming)}; b=${quote(backup)}; trap 'rm -f -- "$n"' EXIT; true`,
    // nothing else in this command may spell the game's name, or the search would find the command itself;
    // a save folder with the name in its path therefore reads as the game running, and the write is refused
    ...(checkGame ? [`{ ! pgrep -fi '[G]rim [D]awn' >/dev/null || { echo 'the game is running there' >&2; exit 4; }; }`] : []),
    `{ [ "$(sha256sum < "$f" | cut -d' ' -f1)" = ${was} ] || { echo 'the save changed while this was being prepared' >&2; exit 3; }; }`,
    `mkdir -p -- "$(dirname -- "$b")" && cp -p -- "$f" "$b"`,
    `{ cmp -s -- "$f" "$b" || { echo 'the backup copy could not be made' >&2; exit 5; }; }`,
    `chmod --reference="$f" -- "$n"`,
    `mv -f -- "$n" "$f"`,
  ];
  return steps.join(' && ');
}

/** Whether Grim Dawn is running on this machine. When that cannot be found out, the answer is no. */
export async function gameRunningHere(): Promise<boolean> {
  try {
    if (process.platform === 'win32') return /grim dawn\.exe/i.test(await run('tasklist', ['/fo', 'csv', '/nh']));
    return (await run('pgrep', ['-fi', '[G]rim [D]awn.exe'])).trim() !== '';
  } catch {
    // pgrep answers with an error when nothing matches
    return false;
  }
}
