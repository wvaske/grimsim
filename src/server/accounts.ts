import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Accounts for a server that several players use: who they are, how they sign in, who invited
 * them, and which characters they let others see. Kept in one SQLite file. Passwords are kept
 * only as scrypt hashes; sign-in cookies, sync keys and invite codes only as SHA-256 hashes.
 */

export interface User {
  id: number;
  name: string;
  admin: boolean;
  created: number;
}
export interface Invite {
  id: number;
  by: string;
  created: number;
  expires: number;
  note: string;
  usedBy?: string;
}
export interface SyncKey {
  id: number;
  name: string;
  created: number;
  used: number;
}
export interface Share {
  owner: number;
  ownerName: string;
  char: string;
}

export class AccountError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{2,23}$/;
const SESSION_DAYS = 30;
const INVITE_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const secret = (bytes = 32) => randomBytes(bytes).toString('base64url');

const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
/** Password hashing is costly on purpose: only so many at once, and only so many waiting, however many ask. */
let hashing = 0;
const HASHING_MAX = 24;
function derive(password: string, salt: Buffer): Promise<Buffer> {
  if (hashing >= HASHING_MAX) return Promise.reject(new AccountError(429, 'the server is busy; try again in a moment'));
  hashing++;
  return new Promise<Buffer>((done, fail) => scrypt(password.normalize('NFKC'), salt, 32, SCRYPT, (e, k) => (e ? fail(e) : done(k)))).finally(() => hashing--);
}
async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `s1:${salt.toString('base64url')}:${(await derive(password, salt)).toString('base64url')}`;
}
async function passwordIs(password: string, stored: string): Promise<boolean> {
  const [kind, salt, hash] = stored.split(':');
  if (kind !== 's1' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64url');
  const got = await derive(password, Buffer.from(salt, 'base64url'));
  return want.length === got.length && timingSafeEqual(want, got);
}
/** A stored hash to spend the same time on when the name is unknown, so the answer does not tell which names exist. */
const NOBODY = hashPassword(secret());

export function passwordProblem(p: unknown): string | undefined {
  if (typeof p !== 'string' || p.length < 10) return 'the password needs at least 10 characters';
  if (p.length > 200) return 'the password is too long';
  return undefined;
}

/** Counts failed tries by a key (an address, a name), and says no for a while after too many. */
export class Throttle {
  private tries = new Map<string, number[]>();
  private max: number;
  private within: number;
  constructor(max: number, within: number) {
    this.max = max;
    this.within = within;
  }
  blocked(key: string, now = Date.now()): boolean {
    const t = (this.tries.get(key) ?? []).filter((x) => now - x < this.within);
    if (t.length) this.tries.set(key, t);
    else this.tries.delete(key);
    return t.length >= this.max;
  }
  /** Take back the try counted at `at`: it turned out to be a good one, or was never judged. */
  forgive(key: string, at: number): void {
    const t = this.tries.get(key);
    const i = t?.lastIndexOf(at) ?? -1;
    if (!t || i < 0) return;
    t.splice(i, 1);
    if (!t.length) this.tries.delete(key);
  }
  fail(key: string, now = Date.now()): void {
    this.tries.set(key, [...(this.tries.get(key) ?? []), now].slice(-this.max));
    // forget old keys now and then, so the map does not grow with every address that ever tried
    if (this.tries.size > 5000) for (const [k, t] of this.tries) if (now - t[t.length - 1] >= this.within) this.tries.delete(k);
  }
}

export class Accounts {
  db: DatabaseSync;
  private byAddress = new Throttle(20, 15 * 60 * 1000);
  private byName = new Throttle(30, 15 * 60 * 1000);
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, pass TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created INTEGER NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS invites (id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, by INTEGER REFERENCES users(id) ON DELETE SET NULL, note TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, expires INTEGER NOT NULL, used_by INTEGER REFERENCES users(id) ON DELETE SET NULL);
      CREATE TABLE IF NOT EXISTS sync_keys (id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, created INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS shares (owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, char TEXT NOT NULL, with_user INTEGER NOT NULL, PRIMARY KEY (owner, char, with_user));
    `);
  }

  private row(r: Record<string, unknown> | undefined): User | undefined {
    return r ? { id: r.id as number, name: r.name as string, admin: !!r.admin, created: r.created as number } : undefined;
  }
  user(id: number): User | undefined {
    return this.row(this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Record<string, unknown> | undefined);
  }
  userNamed(name: string): User | undefined {
    return this.row(this.db.prepare('SELECT * FROM users WHERE name = ?').get(name) as Record<string, unknown> | undefined);
  }
  users(): User[] {
    return (this.db.prepare('SELECT * FROM users ORDER BY name').all() as Record<string, unknown>[]).map((r) => this.row(r)!);
  }
  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  }

  /** A new invite code, shown once: only its hash is kept. */
  invite(by: User | undefined, note = '', now = Date.now()): string {
    const code = secret(18);
    this.db.prepare('INSERT INTO invites (code, by, note, created, expires) VALUES (?, ?, ?, ?, ?)').run(sha(code), by?.id ?? null, note.slice(0, 80), now, now + INVITE_DAYS * DAY);
    return code;
  }
  invites(): Invite[] {
    const rows = this.db.prepare('SELECT i.id, i.note, i.created, i.expires, b.name AS by_name, u.name AS used_name FROM invites i LEFT JOIN users b ON b.id = i.by LEFT JOIN users u ON u.id = i.used_by ORDER BY i.created DESC').all() as Record<string, unknown>[];
    return rows.map((r) => ({ id: r.id as number, by: (r.by_name as string) ?? '', created: r.created as number, expires: r.expires as number, note: r.note as string, usedBy: (r.used_name as string) ?? undefined }));
  }
  /** Take back an invite nobody has used. */
  revokeInvite(id: number): boolean {
    return this.db.prepare('DELETE FROM invites WHERE id = ? AND used_by IS NULL').run(id).changes > 0;
  }

  /** A new account, for someone with an invite. The first account of a server is its admin. */
  async signup(name: unknown, password: unknown, code: unknown, address: string, now = Date.now()): Promise<User> {
    if (this.byAddress.blocked(address, now)) throw new AccountError(429, 'too many tries; wait a quarter of an hour');
    if (typeof name !== 'string' || !NAME.test(name)) throw new AccountError(400, 'the name has to be 3 to 24 letters, digits, dots, dashes or underscores');
    const problem = passwordProblem(password);
    if (problem) throw new AccountError(400, problem);
    // the invite is looked at before any costly work, and every try counts until it turns out good
    const open = (c: unknown) => (typeof c === 'string' ? (this.db.prepare('SELECT id FROM invites WHERE code = ? AND used_by IS NULL AND expires > ?').get(sha(c.trim()), now) as { id: number } | undefined) : undefined);
    this.byAddress.fail(address, now);
    if (!open(code)) throw new AccountError(403, 'that invite code is not valid, has been used, or has run out');
    this.byAddress.forgive(address, now);
    const hash = await hashPassword(password as string);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const inv = open(code);
      if (!inv) throw new AccountError(403, 'that invite code is not valid, has been used, or has run out');
      if (this.userNamed(name)) throw new AccountError(409, 'that name is taken');
      const first = this.count() === 0;
      const id = Number(this.db.prepare('INSERT INTO users (name, pass, admin, created) VALUES (?, ?, ?, ?)').run(name, hash, first ? 1 : 0, now).lastInsertRowid);
      this.db.prepare('UPDATE invites SET used_by = ? WHERE id = ?').run(id, inv.id);
      this.db.exec('COMMIT');
      return this.user(id)!;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  async login(name: unknown, password: unknown, address: string, now = Date.now()): Promise<User> {
    if (typeof name !== 'string' || typeof password !== 'string' || password.length > 200) throw new AccountError(400, 'name and password are needed');
    const who = name.toLowerCase().slice(0, 40);
    if (this.byAddress.blocked(address, now) || this.byName.blocked(who, now)) throw new AccountError(429, 'too many failed tries; wait a quarter of an hour');
    // counted before the password is checked, so tries sent side by side cannot all slip past the limit
    this.byAddress.fail(address, now);
    this.byName.fail(who, now);
    const r = this.db.prepare('SELECT id, pass FROM users WHERE name = ?').get(name) as { id: number; pass: string } | undefined;
    const back = () => {
      this.byAddress.forgive(address, now);
      this.byName.forgive(who, now);
    };
    let ok: boolean;
    try {
      ok = await passwordIs(password, r?.pass ?? (await NOBODY));
    } catch (e) {
      // the password was never looked at (the server was busy): not a failed try
      back();
      throw e;
    }
    if (!r || !ok) throw new AccountError(401, 'wrong name or password');
    back();
    return this.user(r.id)!;
  }

  async setPassword(user: User, old: unknown, next: unknown): Promise<void> {
    const r = this.db.prepare('SELECT pass FROM users WHERE id = ?').get(user.id) as { pass: string } | undefined;
    if (!r || typeof old !== 'string' || !(await passwordIs(old, r.pass))) throw new AccountError(403, 'the current password is wrong');
    const problem = passwordProblem(next);
    if (problem) throw new AccountError(400, problem);
    const hash = await hashPassword(next as string);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // only if the password is still the one that was checked: of two changes sent at once, one wins and the other is told
      if (this.db.prepare('UPDATE users SET pass = ? WHERE id = ? AND pass = ?').run(hash, user.id, r.pass).changes !== 1) throw new AccountError(409, 'the password was just changed somewhere else');
      // whoever else was signed in with the old password is not any more, and the sync keys go with it
      this.db.prepare('DELETE FROM sessions WHERE user = ?').run(user.id);
      this.db.prepare('DELETE FROM sync_keys WHERE user = ?').run(user.id);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** A sign-in for a browser: the token goes in a cookie, its hash stays here. */
  startSession(user: User, now = Date.now()): { token: string; expires: number } {
    const token = secret();
    const expires = now + SESSION_DAYS * DAY;
    this.db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now);
    this.db.prepare('INSERT INTO sessions (token, user, created, expires) VALUES (?, ?, ?, ?)').run(sha(token), user.id, now, expires);
    return { token, expires };
  }
  session(token: string | undefined, now = Date.now()): User | undefined {
    if (!token) return undefined;
    const r = this.db.prepare('SELECT user FROM sessions WHERE token = ? AND expires > ?').get(sha(token), now) as { user: number } | undefined;
    return r ? this.user(r.user) : undefined;
  }
  endSession(token: string | undefined): void {
    if (token) this.db.prepare('DELETE FROM sessions WHERE token = ?').run(sha(token));
  }

  /** A key for the sync program on a player's machine, shown once. */
  syncKey(user: User, name: unknown, now = Date.now()): string {
    const token = `gs_${secret()}`;
    this.db.prepare('INSERT INTO sync_keys (token, user, name, created) VALUES (?, ?, ?, ?)').run(sha(token), user.id, (typeof name === 'string' && name.trim() ? name.trim() : 'sync').slice(0, 40), now);
    return token;
  }
  syncKeys(user: User): SyncKey[] {
    return this.db.prepare('SELECT id, name, created, used FROM sync_keys WHERE user = ? ORDER BY created').all(user.id) as unknown as SyncKey[];
  }
  dropSyncKey(user: User, id: number): boolean {
    return this.db.prepare('DELETE FROM sync_keys WHERE id = ? AND user = ?').run(id, user.id).changes > 0;
  }
  byKey(token: string | undefined, now = Date.now()): User | undefined {
    if (!token?.startsWith('gs_')) return undefined;
    const r = this.db.prepare('SELECT id, user, used FROM sync_keys WHERE token = ?').get(sha(token)) as { id: number; user: number; used: number } | undefined;
    if (!r) return undefined;
    if (now - r.used > 60 * 1000) this.db.prepare('UPDATE sync_keys SET used = ? WHERE id = ?').run(now, r.id);
    return this.user(r.user);
  }

  /** Who may see one of a player's characters: everyone on the server, or the players named. */
  sharing(owner: User, char: string): { everyone: boolean; users: string[] } {
    const rows = this.db.prepare('SELECT s.with_user, u.name FROM shares s LEFT JOIN users u ON u.id = s.with_user WHERE s.owner = ? AND s.char = ?').all(owner.id, char) as { with_user: number; name: string | null }[];
    return { everyone: rows.some((r) => r.with_user === 0), users: rows.flatMap((r) => (r.with_user !== 0 && r.name ? [r.name] : [])) };
  }
  setSharing(owner: User, char: string, everyone: boolean, names: string[]): void {
    const ids = names.map((n) => this.userNamed(n)).filter((u): u is User => !!u && u.id !== owner.id).map((u) => u.id);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM shares WHERE owner = ? AND char = ?').run(owner.id, char);
      const add = this.db.prepare('INSERT OR IGNORE INTO shares (owner, char, with_user) VALUES (?, ?, ?)');
      if (everyone) add.run(owner.id, char, 0);
      for (const id of ids) add.run(owner.id, char, id);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  /** A character that is gone is shared with nobody. */
  dropSharing(owner: User, char: string): void {
    this.db.prepare('DELETE FROM shares WHERE owner = ? AND char = ?').run(owner.id, char);
  }
  /** The characters of others that this player may see. */
  sharedWith(user: User): Share[] {
    return this.db.prepare('SELECT DISTINCT s.owner, u.name AS ownerName, s.char FROM shares s JOIN users u ON u.id = s.owner WHERE s.owner != ? AND s.with_user IN (0, ?) ORDER BY u.name').all(user.id, user.id) as unknown as Share[];
  }
  maySee(user: User, owner: number, char: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM shares WHERE owner = ? AND char = ? AND with_user IN (0, ?) LIMIT 1').get(owner, char, user.id);
  }
  /** The characters a player shares, with how. */
  sharedBy(owner: User): string[] {
    return (this.db.prepare('SELECT DISTINCT char FROM shares WHERE owner = ?').all(owner.id) as { char: string }[]).map((r) => r.char);
  }
}
