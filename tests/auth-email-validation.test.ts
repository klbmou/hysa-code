import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function mkTmp(): string { return fs.mkdtempSync(path.join(os.tmpdir(), 'hysa-email-')); }

test('createUser accepts valid emails containing letter s', async () => {
  const dir = mkTmp();
  process.env.HYSA_USERS_DIR = dir;
  process.env.HYSA_REGISTRATION = 'open';
  const store = await import('../src/auth/user-store.ts?emailcase=' + Date.now());
  const user = await store.createUser({ email: 'hassan.user@example.com', password: 'password-123', displayName: 'Hassan' });
  assert.equal(user.email, 'hassan.user@example.com');
});
