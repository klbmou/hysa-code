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

function usersDir(): string {
  return process.env.HYSA_USERS_DIR || path.join(os.homedir(), '.hysa', 'users');
}
function usersFile(): string { return path.join(usersDir(), 'users.json'); }
function sessionsFile(): string { return path.join(usersDir(), 'sessions.json'); }
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

function ensureDir(): void {
  fs.mkdirSync(usersDir(), { recursive: true });
}

function readJson<T>(file: string, fallback: T): T {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, data: unknown): void {
  ensureDir();
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function hashPassword(password: string, saltHex?: string): { hash: string; salt: string } {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64);
  return { hash: derived.toString('hex'), salt };
}

export function verifyPassword(password: string, saltHex: string, expectedHashHex: string): boolean {
  try {
    const derived = crypto.scryptSync(password, saltHex, 64);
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
  writeJson(usersFile(), users);
}

function listSessions(): SessionRecord[] {
  return readJson<SessionRecord[]>(sessionsFile(), []);
}

function saveSessions(sessions: SessionRecord[]): void {
  writeJson(sessionsFile(), sessions);
}

export function createUser(input: { email: string; password: string; displayName: string }): PublicUser {
  const email = normalizeEmail(input.email);
  const displayName = input.displayName.trim().slice(0, 60) || email.split('@')[0] || 'User';
  const password = input.password;
  if (!email || !/^[^s@]+@[^s@]+.[^s@]+$/.test(email)) throw new Error('Valid email is required');
  if (!password || password.length < 8) throw new Error('Password must be at least 8 characters');
  const users = listUsers();
  if (users.some(u => u.email === email)) throw new Error('Email already registered');
  const { hash, salt } = hashPassword(password);
  const user: StoredUser = {
    id: crypto.randomUUID(),
    email,
    displayName,
    passwordHash: hash,
    salt,
    createdAt: new Date().toISOString(),
  };
  users.push(user);
  saveUsers(users);
  return toPublicUser(user);
}

export function authenticateUser(email: string, password: string): PublicUser | null {
  const normalized = normalizeEmail(email);
  const user = listUsers().find(u => u.email === normalized);
  if (!user) return null;
  if (!verifyPassword(password, user.salt, user.passwordHash)) return null;
  return toPublicUser(user);
}

export function createSession(userId: string): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();
  const sessions = listSessions().filter(s => new Date(s.expiresAt).getTime() > now);
  sessions.push({ tokenHash, userId, createdAt: new Date(now).toISOString(), expiresAt });
  saveSessions(sessions);
  return { token, expiresAt };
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
  // opportunistic cleanup
  if (sessions.some(s => new Date(s.expiresAt).getTime() <= now)) {
    saveSessions(sessions.filter(s => new Date(s.expiresAt).getTime() > now));
  }
  return toPublicUser(user);
}

export function revokeSessionToken(token: string | undefined | null): void {
  if (!token) return;
  const tokenHash = hashSessionToken(token);
  const sessions = listSessions().filter(s => s.tokenHash !== tokenHash);
  saveSessions(sessions);
}

export function getUserById(userId: string): PublicUser | null {
  const user = listUsers().find(u => u.id === userId);
  return user ? toPublicUser(user) : null;
}
