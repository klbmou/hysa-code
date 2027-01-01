import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function mkTmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hysa-user-test-'));
}

test('user store + per-user memory isolation', async (tctx) => {
  const dir = mkTmp();
  process.env.HYSA_USERS_DIR = dir;

  // fresh imports (env read at call time; modules are fine to reuse)
  const store = await import('../src/auth/user-store.ts');
  const mem = await import('../src/auth/user-memory.ts');

  await tctx.test('passwords are hashed with async scrypt and verified with timing-safe compare', async () => {
    const { hash, salt, params } = await store.hashPasswordAsync('super-secret-123');
    assert.notEqual(hash, 'super-secret-123');
    assert.equal(hash.length, 128); // 64 bytes hex
    assert.equal(salt.length, 32); // 16 bytes hex
    assert.equal(await store.verifyPasswordAsync('super-secret-123', salt, hash, params), true);
    assert.equal(await store.verifyPasswordAsync('wrong-password', salt, hash, params), false);

    process.env.HYSA_REGISTRATION = 'open';
    const a = await store.createUser({ email: 'a@example.com', password: 'password-a-123', displayName: 'Alice' });
    const b = await store.createUser({ email: 'b@example.com', password: 'password-b-123', displayName: 'Bob' });
    assert.notEqual(a.id, b.id);
    // stored record is hashed, not plaintext
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'users.json'), 'utf8')) as Array<{email:string; passwordHash:string; salt:string; params?: any}>;
    const recA = raw.find(u => u.email === 'a@example.com');
    assert.ok(recA);
    assert.notEqual(recA!.passwordHash, 'password-a-123');
    assert.equal(await store.verifyPasswordAsync('password-a-123', recA!.salt, recA!.passwordHash, recA!.params), true);
    assert.equal(await store.verifyPasswordAsync('password-b-123', recA!.salt, recA!.passwordHash, recA!.params), false);
    process.env.HYSA_REGISTRATION = 'closed';
  });

  await tctx.test('User A memory/name/facts never returned or injected for User B', () => {
    const users = store.listUsers();
    const a = users.find(u => u.email === 'a@example.com')!;
    const b = users.find(u => u.email === 'b@example.com')!;

    mem.setUserMemoryEnabled(a.id, true);
    mem.setUserMemoryEnabled(b.id, true);
    mem.mergeUserMemoryFacts(a.id, ['likes TypeScript', 'name is Alice'], 'building a CLI');
    mem.mergeUserMemoryFacts(b.id, ['likes painting'], 'color theory');

    const memA = mem.loadUserMemory(a.id);
    const memB = mem.loadUserMemory(b.id);

    assert.deepEqual(memA.facts, ['likes TypeScript', 'name is Alice']);
    assert.equal(memA.recentTopic, 'building a CLI');
    assert.deepEqual(memB.facts, ['likes painting']);
    assert.equal(memB.recentTopic, 'color theory');

    // cross-user leakage checks
    assert.ok(!memB.facts.includes('likes TypeScript'));
    assert.ok(!memB.facts.includes('name is Alice'));
    assert.ok(!String(memB.recentTopic).includes('CLI'));

    const noteA = mem.buildMemorySystemNote('Alice', memA) || '';
    const noteB = mem.buildMemorySystemNote('Bob', memB) || '';
    assert.match(noteA, /Alice/);
    assert.match(noteA, /likes TypeScript/);
    assert.doesNotMatch(noteA, /Bob/);
    assert.doesNotMatch(noteA, /likes painting/);

    assert.match(noteB, /Bob/);
    assert.match(noteB, /likes painting/);
    assert.doesNotMatch(noteB, /Alice/);
    assert.doesNotMatch(noteB, /likes TypeScript/);
    assert.doesNotMatch(noteB, /building a CLI/);
  });

  await tctx.test('clearing User A memory does not affect User B', () => {
    const users = store.listUsers();
    const a = users.find(u => u.email === 'a@example.com')!;
    const b = users.find(u => u.email === 'b@example.com')!;

    const cleared = mem.clearUserMemory(a.id);
    assert.deepEqual(cleared.facts, []);
    assert.equal(cleared.recentTopic, null);
    assert.equal(cleared.enabled, true); // preserve enabled flag

    const memA = mem.loadUserMemory(a.id);
    const memB = mem.loadUserMemory(b.id);
    assert.deepEqual(memA.facts, []);
    assert.deepEqual(memB.facts, ['likes painting']);
    assert.equal(memB.recentTopic, 'color theory');
  });
});
