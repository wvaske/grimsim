import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { addItem, freeCells, type Place, type SizeOf } from '../core/save/insert.ts';
import { parseCharacter, parseStash, type CharacterSpans, type ItemSpan } from '../core/save/parse.ts';
import type { SaveItem } from '../core/save/types.ts';
import type { SshSource } from './config.ts';
import { gameRunning, gameRunningHere, pullFiles, replaceRemote } from './ssh.ts';

/**
 * Writing to game saves. This is the only code in the app that does. Every write: reads the file
 * fresh, makes the changed file and reads that back (see `addItem`), keeps a copy of the old file,
 * and only then puts the new one in place, in one step. A save on another machine is not touched
 * while the game runs there.
 */

/** A save file to write: its root folder here (the local save folder or the mirror of the remote one) and its path below it. */
export interface Target {
  root: string;
  rel: string;
  /** Set for the mirror of a save on another machine: the write goes there. */
  ssh?: SshSource;
}

export interface PlaceInfo {
  place: Place;
  label: string;
  /** How many places the item could go. */
  room: number;
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const sha = (d: Buffer) => createHash('sha256').update(d).digest('hex');

/** The bags and tabs of a character and of its shared stash, with the room each has for an item of `size`. */
export function places(characterFile: string, stashFile: string | undefined, size: [number, number], sizeOf: SizeOf): PlaceInfo[] {
  const out: PlaceInfo[] = [];
  const room = (s: ItemSpan) => {
    try {
      return freeCells(s, size, sizeOf).length;
    } catch {
      return 0;
    }
  };
  const spans: CharacterSpans = { sacks: [], stash: [] };
  parseCharacter(readFileSync(characterFile), spans);
  spans.sacks.forEach((s, i) => out.push({ place: { kind: 'bag', index: i }, label: `Bag ${i + 1}`, room: room(s) }));
  spans.stash.forEach((s, i) => out.push({ place: { kind: 'stash', index: i }, label: `Stash, tab ${i + 1}`, room: room(s) }));
  if (stashFile && existsSync(stashFile)) {
    try {
      const tabs: ItemSpan[] = [];
      parseStash(readFileSync(stashFile), tabs);
      tabs.forEach((s, i) => out.push({ place: { kind: 'shared', index: i }, label: `Shared stash, tab ${i + 1}`, room: room(s) }));
    } catch {
      // a shared stash that cannot be read is not offered
    }
  }
  return out;
}

export interface Written {
  item: SaveItem;
  /** Where the copy of the old file is, here. */
  backup: string;
  /** Where the copy is on the other machine, below the home folder there. */
  remoteBackup?: string;
}

/** Add an item to a save file. `backups` is the folder here that keeps the old files. */
export async function addToSave(target: Target, place: Place, item: SaveItem, sizeOf: SizeOf, backups: string, keepSeed = false): Promise<Written> {
  const file = join(target.root, target.rel);
  if (relative(target.root, file).startsWith('..')) throw new Error('invalid save path');
  if (target.ssh) {
    if (await gameRunning(target.ssh)) throw new Error('Grim Dawn is running on the other machine. Quit to the desktop there first: the game keeps its saves in memory and would write over the change.');
    await pullFiles(target.ssh, [target.rel], target.root);
  } else if (await gameRunningHere()) throw new Error('Grim Dawn is running on this machine. Quit to the desktop first: the game keeps its saves in memory and would write over the change.');
  const old = readFileSync(file);
  const added = addItem(old, place, item, sizeOf, undefined, keepSeed);
  const when = stamp();
  const backup = join(backups, when, target.rel);
  mkdirSync(dirname(backup), { recursive: true });
  writeFileSync(backup, old);
  const incoming = `${file}.grimsim-new`;
  try {
    writeFileSync(incoming, added.data);
    chmodSync(incoming, statSync(file).mode & 0o777);
    let remoteBackup: string | undefined;
    if (target.ssh) {
      remoteBackup = `.local/share/grimsim/backups/${when}`;
      await replaceRemote(target.ssh, target.rel, incoming, sha(old), remoteBackup);
    } else if (!readFileSync(file).equals(old)) throw new Error('the save changed while this was being prepared; nothing was written');
    renameSync(incoming, file);
    return { item: added.item, backup, remoteBackup: remoteBackup && `${remoteBackup}/${target.rel}` };
  } finally {
    rmSync(incoming, { force: true });
  }
}
