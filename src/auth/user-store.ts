import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export interface StoredUser {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string; // scrypt hex
  salt: string; // hex
  algo: 'scrypt';
  params: { N: number; r: number; p: number; keyLen: number };
  createdAt: string;
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
}

export interface SessionRecord {
  tokenHash: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
}

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keyLen: 64 } as const;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
const MAX_SESSIONS_PER_USER = 20;
const DEFAULT_MAX_USERS = 1000;
const MAX_HASH_CONCURRENCY = 2;

function usersDir(): string {
  return process.env.HYSA_USERS_DIR || path.join(os.homedir(), '.hysa', 'users');
}
function usersFile(): string { return path.join(usersDir(), 'users.json'); }
function sessionsFile(): string { return path.join(usersDir(), 'sessions.json'); }

function ensureDir(): void {
  fs.mkdirSync(usersDir(), { recursive: true, mode: 0o700 });
  try { fs.chmodSync(usersDir(), 0o700); } catch { /* windows/noop */ }
}

function readJson<T>(file: string, fallback: T): T {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file: string, data: unknown): void {
  ensureDir();
  const dir = path.dirname(file);
  const tmp = path.join(dir, '.tmp-' + path.basename(file) + '-' + process.pid + '-' + Date.now());
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* windows/noop */ }
}

// Simple per-file async mutex to prevent lost updates.
const locks = new Map<string, Promise<void>>();
async function withLock<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = locks.get(key) || Promise.resolve();
  let release!: () => void;
  const cur = new Promise<void>(r => { release = r; });
  const queued = prev.then(() => cur);
  locks.set(key, queued);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === queued) locks.delete(key);
  }
}

// Concurrency limiter for scrypt to avoid event-loop starvation.
let hashActive = 0;
const hashWaiters: Array<() => void> = [];
async function withHashSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (hashActive >= MAX_HASH_CONCURRENCY) {
    await new Promise<void>(resolve => hashWaiters.push(resolve));
  }
  hashActive++;
  try { return await fn(); }
  finally {
    hashActive--;
    const next = hashWaiters.shift();
    if (next) next();
  }
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidUserId(userId: unknown): userId is string {
  if (typeof userId !== 'string') return false;
  // server-generated ids: uuid or safe token; reject traversal/Windows reserved names/empty
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,127}$/.test(userId)) return false;
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(userId)) return false;
  if (userId.includes('..') || userId.includes('/') || userId.includes('\\')) return false;
  return true;
}

export function assertValidUserId(userId: unknown): asserts userId is string {
  if (!isValidUserId(userId)) throw new Error('Invalid user id');
}

function scryptAsync(password: string, salt: string, keyLen: number, params: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keyLen, { N: params.N, r: params.r, p: params.p }, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey as Buffer);
    });
  });
}

export async function hashPasswordAsync(password: string, saltHex?: string): Promise<{ hash: string; salt: string; params: typeof SCRYPT_PARAMS; algo: 'scrypt' }> {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) throw new Error('Password must be at least 8 characters');
  if (password.length > PASSWORD_MAX) throw new Error('Password is too long');
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = await withHashSlot(() => scryptAsync(password, salt, SCRYPT_PARAMS.keyLen, SCRYPT_PARAMS));
  return { hash: derived.toString('hex'), salt, params: { ...SCRYPT_PARAMS }, algo: 'scrypt' };
}

export async function verifyPasswordAsync(password: string, saltHex: string, expectedHashHex: string, params: { N: number; r: number; p: number; keyLen: number } = SCRYPT_PARAMS): Promise<boolean> {
  try {
    if (typeof password !== 'string' || password.length === 0 || password.length > PASSWORD_MAX) {
      // burn comparable time to reduce user-enumeration timing gap
      await withHashSlot(() => scryptAsync('dummy-password', saltHex || '00'.repeat(16), params.keyLen || 64, { N: params.N || 16384, r: params.r || 8, p: params.p || 1 }));
      return false;
    }
    const derived = await withHashSlot(() => scryptAsync(password, saltHex, params.keyLen, { N: params.N, r: params.r, p: params.p }));
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) {
      crypto.timingSafeEqual(derived, Buffer.alloc(derived.length));
      return false;
    }
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

// Back-compat sync wrappers (NOT for request handlers). Kept for legacy tests; prefer async.
export function hashPassword(password: string, saltHex?: string): { hash: string; salt: string } {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) throw new Error('Password must be at least 8 characters');
  if (password.length > PASSWORD_MAX) throw new Error('Password is too long');
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_PARAMS.keyLen, { N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p });
  return { hash: derived.toString('hex'), salt };
}

export function verifyPassword(password: string, saltHex: string, expectedHashHex: string): boolean {
  try {
    if (typeof password !== 'string' || password.length === 0 || password.length > PASSWORD_MAX) return false;
    const derived = crypto.scryptSync(password, saltHex, SCRYPT_PARAMS.keyLen, { N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p });
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function toPublicUser(user: StoredUser): PublicUser {
  return { id: user.id, email: user.email, displayName: user.displayName };
}

export function listUsers(): StoredUser[] {
  return readJson<StoredUser[]>(usersFile(), []);
}

function saveUsers(users: StoredUser[]): void {
  writeJsonAtomic(usersFile(), users);
}

function listSessions(): SessionRecord[] {
  return readJson<SessionRecord[]>(sessionsFile(), []);
}

function saveSessions(sessions: SessionRecord[]): void {
  writeJsonAtomic(sessionsFile(), sessions);
}

function registrationPolicy(): 'open' | 'invite' | 'closed' {
  const v = (process.env.HYSA_REGISTRATION || 'closed').trim().toLowerCase();
  if (v === 'open' || v === 'invite' || v === 'closed') return v;
  return 'closed';
}

function inviteCodes(): Set<string> {
  return new Set((process.env.HYSA_INVITE_CODES || '').split(',').map(s => s.trim()).filter(Boolean));
}

export async function createUser(input: { email: string; password: string; displayName: string; inviteCode?: string }): Promise<PublicUser> {
  const policy = registrationPolicy();
  if (policy === 'closed') throw new Error('Registration is disabled');
  if (policy === 'invite') {
    const code = String(input.inviteCode || '').trim();
    if (!code || !inviteCodes().has(code)) throw new Error('Registration is disabled');
  }
  const email = normalizeEmail(String(input.email || ''));
  const displayName = String(input.displayName || '').trim().slice(0, 60) || email.split('@')[0] || 'User';
  const password = String(input.password || '');
  if (!email || !/^[^s@]+@[^s@]+.[^s@]+$/.test(email)) throw new Error('Invalid registration');
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) throw new Error('Invalid registration');
  return withLock(usersFile(), async () => {
    const users = listUsers();
    if (users.length >= (Number(process.env.HYSA_MAX_USERS) || DEFAULT_MAX_USERS)) throw new Error('Registration is disabled');
    if (users.some(u => u.email === email)) throw new Error('Registration failed');
    const { hash, salt, params, algo } = await hashPasswordAsync(password);
    const user: StoredUser = {
      id: crypto.randomUUID(),
      email,
      displayName,
      passwordHash: hash,
      salt,
      algo,
      params,
      createdAt: new Date().toISOString(),
    };
    users.push(user);
    saveUsers(users);
    return toPublicUser(user);
  });
}

const DUMMY_SALT = '00'.repeat(16);
const DUMMY_HASH = '00'.repeat(64);

export async function authenticateUser(email: string, password: string): Promise<PublicUser | null> {
  const normalized = normalizeEmail(String(email || ''));
  const user = listUsers().find(u => u.email === normalized);
  if (!user) {
    // burn comparable time to avoid user enumeration by timing
    await verifyPasswordAsync(String(password || ''), DUMMY_SALT, DUMMY_HASH, SCRYPT_PARAMS);
    return null;
  }
  const ok = await verifyPasswordAsync(String(password || ''), user.salt, user.passwordHash, user.params || SCRYPT_PARAMS);
  if (!ok) return null;
  return toPublicUser(user);
}

export async function createSession(userId: string): Promise<{ token: string; expiresAt: string }> {
  assertValidUserId(userId);
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();
  return withLock(sessionsFile(), async () => {
    let sessions = listSessions().filter(s => new Date(s.expiresAt).getTime() > now);
    const userSessions = sessions.filter(s => s.userId === userId);
    if (userSessions.length >= MAX_SESSIONS_PER_USER) {
      // drop oldest sessions for this user
      const toDrop = new Set(userSessions.sort((a,b)=>a.createdAt.localeCompare(b.createdAt)).slice(0, userSessions.length - MAX_SESSIONS_PER_USER + 1).map(s=>s.tokenHash));
      sessions = sessions.filter(s => !toDrop.has(s.tokenHash));
    }
    sessions.push({ tokenHash, userId, createdAt: new Date(now).toISOString(), expiresAt });
    saveSessions(sessions);
    return { token, expiresAt };
  });
}

export function getUserBySessionToken(token: string | undefined | null): PublicUser | null {
  if (!token || typeof token !== 'string') return null;
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const sessions = listSessions();
  const session = sessions.find(s => s.tokenHash === tokenHash && new Date(s.expiresAt).getTime() > now);
  if (!session) return null;
  const user = listUsers().find(u => u.id === session.userId);
  if (!user) return null;
  return toPublicUser(user);
}

export async function revokeSessionToken(token: string | undefined | null): Promise<void> {
  if (!token) return;
  const tokenHash = hashSessionToken(token);
  await withLock(sessionsFile(), async () => {
    const sessions = listSessions().filter(s => s.tokenHash !== tokenHash);
    saveSessions(sessions);
  });
}

export async function revokeAllSessionsForUser(userId: string): Promise<void> {
  assertValidUserId(userId);
  await withLock(sessionsFile(), async () => {
    const sessions = listSessions().filter(s => s.userId !== userId);
    saveSessions(sessions);
  });
}

export function getUserById(userId: string): PublicUser | null {
  if (!isValidUserId(userId)) return null;
  const user = listUsers().find(u => u.id === userId);
  return user ? toPublicUser(user) : null;
}

export async function deleteUserAccount(userId: string): Promise<void> {
  assertValidUserId(userId);
  await withLock(usersFile(), async () => {
    const users = listUsers().filter(u => u.id !== userId);
    saveUsers(users);
  });
  await revokeAllSessionsForUser(userId);
  // remove per-user dir (memory/preferences)
  const dir = path.join(usersDir(), userId);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  // remove legacy prefs file
  try {
    const prefs = path.join(os.homedir(), '.hysa', `prefs_${userId}.json`);
    if (fs.existsSync(prefs)) fs.unlinkSync(prefs);
  } catch { /* ignore */ }
}
