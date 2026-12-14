import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { startWebServer, getServerRef } from '../src/web/server.js';

test('API routes for file/save and run command work securely', async (t) => {
  // Use a random port or predefined test port
  const port = 9005;
  const origDangerous = process.env.HYSA_ENABLE_DANGEROUS_WEB_ACTIONS;
  process.env.HYSA_ENABLE_DANGEROUS_WEB_ACTIONS = 'true';
  const dummyFile = 'dummy-api-test.txt';
  const filePath = resolve(process.cwd(), dummyFile);
  await startWebServer(port);

  try {
    // 1. Test /api/file/save
    const saveRes = await fetch(`http://localhost:${port}/api/file/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: dummyFile, content: 'hello world' })
    });
    
    const saveJson = await saveRes.json();
    if (saveRes.status !== 200) {
      console.error(saveJson);
    }
    assert.strictEqual(saveRes.status, 200);
    assert.strictEqual(saveJson.success, true);
    assert.strictEqual(readFileSync(filePath, 'utf8'), 'hello world');
    
    // 2. Test /api/run
    const runRes = await fetch(`http://localhost:${port}/api/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'node -e "console.log(42)"' })
    });
    
    const runJson = await runRes.json();
    if (runRes.status !== 200) {
      console.error(runJson);
    }
    assert.strictEqual(runRes.status, 200);
    assert.strictEqual(runJson.stdout, '42');
    
  } finally {
    const server = getServerRef();
    if (server) {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    if (origDangerous === undefined) delete process.env.HYSA_ENABLE_DANGEROUS_WEB_ACTIONS;
    else process.env.HYSA_ENABLE_DANGEROUS_WEB_ACTIONS = origDangerous;
    
    try {
      const fs = await import('node:fs');
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch(e) {}
  }
});
