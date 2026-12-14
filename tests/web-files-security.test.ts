import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getActiveWorkspaceRoot, setActiveWorkspaceRoot } from '../src/web/workspace.js';
import { getFileContent, saveFile, getFilePreview } from '../src/web/controllers/files.controller.js';

let root: string;
let originalRoot: string;

before(() => {
  originalRoot = getActiveWorkspaceRoot();
  root = mkdtempSync(join(tmpdir(), 'hysa-web-files-'));
  const result = setActiveWorkspaceRoot(root);
  assert.equal(result.ok, true, result.error);
});

after(() => {
  try {
    setActiveWorkspaceRoot(originalRoot);
  } catch {
    /* best effort */
  }
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

describe('web file controller security', () => {
  it('rejects path traversal for read, save and preview', () => {
    const read = getFileContent('../../outside.txt');
    assert.equal(read.content, null);
    assert.ok(read.error);

    const save = saveFile('../escape.txt', 'nope');
    assert.equal(save.success, false);
    assert.ok(save.error);

    assert.equal(getFilePreview('../escape.txt', 'x'), null);
    assert.equal(existsSync(join(root, '..', 'escape.txt')), false);
  });

  it('rejects absolute paths and .env writes', () => {
    const abs = saveFile(join(root, 'absolute.txt'), 'x');
    assert.equal(abs.success, false);

    const env = saveFile('.env', 'OPENAI_API_KEY=abc');
    assert.equal(env.success, false);
    assert.ok(/ignored|protected/i.test(env.error || ''));
    assert.equal(existsSync(join(root, '.env')), false);
  });

  it('blocks content that looks like a secret', () => {
    const secret = `const k = "sk-${'a'.repeat(48)}";\n`;
    const result = saveFile('leak.ts', secret);
    assert.equal(result.success, false);
    assert.ok(/secret/i.test(result.error || ''), result.error);
    assert.equal(existsSync(join(root, 'leak.ts')), false);
  });

  it('saves normal content inside the workspace and reads it back', () => {
    const result = saveFile('src/app.ts', 'export const ok = true;\n');
    assert.equal(result.success, true, result.error);
    assert.equal(readFileSync(join(root, 'src', 'app.ts'), 'utf8'), 'export const ok = true;\n');

    const read = getFileContent('src/app.ts');
    assert.equal(read.content, 'export const ok = true;\n');
  });
});
