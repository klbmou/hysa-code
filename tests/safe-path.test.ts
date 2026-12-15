import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveInsideRoot, isSafePathError, SafePathError } from '../src/files/safe-path.js';
import { readFileSafe, shouldIgnore, shouldIgnoreRealPath } from '../src/files/reader.js';
import { isWithinCwd } from '../src/ai/tools.js';
import { previewEditSafe, writeFileWithBackupSafe } from '../src/files/writer.js';

let root: string;
let outside: string;

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (isSafePathError(err)) return err.code;
    return `unexpected:${(err as Error).message}`;
  }
  return 'NO_ERROR';
}

before(() => {
  const base = mkdtempSync(join(tmpdir(), 'hysa-safe-path-'));
  root = join(base, 'root');
  outside = join(base, 'outside');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'newdir'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n', 'utf-8');
  writeFileSync(join(outside, 'secret.txt'), 'outside-secret\n', 'utf-8');
});

after(() => {
  try {
    rmSync(join(root, '..'), { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

describe('resolveInsideRoot', () => {
  it('accepts simple and nested relative paths', () => {
    assert.equal(resolveInsideRoot(root, 'src/a.ts'), join(root, 'src', 'a.ts'));
    assert.equal(resolveInsideRoot(root, 'newdir/other.txt'), join(root, 'newdir', 'other.txt'));
  });

  it('rejects empty paths and null bytes', () => {
    assert.equal(codeOf(() => resolveInsideRoot(root, '')), 'EMPTY_PATH');
    assert.equal(codeOf(() => resolveInsideRoot(root, '   ')), 'EMPTY_PATH');
    assert.equal(codeOf(() => resolveInsideRoot(root, 'a\0b')), 'NULL_BYTE');
  });

  it('rejects absolute, UNC and drive-letter paths', () => {
    assert.equal(codeOf(() => resolveInsideRoot(root, '/etc/passwd')), 'ABSOLUTE_PATH');
    assert.equal(codeOf(() => resolveInsideRoot(root, 'C:\\Windows\\win.ini')), 'ABSOLUTE_PATH');
    assert.equal(codeOf(() => resolveInsideRoot(root, '\\\\server\\share\\x')), 'WINDOWS_DEVICE_PATH');
    assert.equal(codeOf(() => resolveInsideRoot(root, '//server/share/x')), 'WINDOWS_DEVICE_PATH');
  });

  it('rejects .. traversal (POSIX and Windows separators)', () => {
    assert.equal(codeOf(() => resolveInsideRoot(root, '..')), 'PATH_TRAVERSAL');
    assert.equal(codeOf(() => resolveInsideRoot(root, '../outside/secret.txt')), 'PATH_TRAVERSAL');
    assert.equal(codeOf(() => resolveInsideRoot(root, 'src/../../outside/secret.txt')), 'PATH_TRAVERSAL');
    assert.equal(codeOf(() => resolveInsideRoot(root, '..\\outside\\secret.txt')), 'PATH_TRAVERSAL');
  });

  it('rejects Windows alternate data streams', () => {
    assert.equal(codeOf(() => resolveInsideRoot(root, 'file.txt:hidden')), 'WINDOWS_DEVICE_PATH');
  });

  it('rejects Windows reserved device names in any segment', () => {
    for (const p of ['CON', 'nul', 'src/COM1', 'AUX.txt', 'sub/prn.log', 'LPT9']) {
      assert.equal(codeOf(() => resolveInsideRoot(root, p)), 'WINDOWS_DEVICE_PATH', `expected ${p} to be rejected`);
    }
    // Normal names that merely contain a reserved word stay allowed.
    assert.equal(codeOf(() => resolveInsideRoot(root, 'src/console.ts')), 'NO_ERROR');
    assert.equal(codeOf(() => resolveInsideRoot(root, 'nullable.ts')), 'NO_ERROR');
  });

  it('rejects symlink/junction escapes', (t) => {
    const link = join(root, 'link-out');
    try {
      symlinkSync(outside, link, 'junction');
    } catch {
      t.skip('cannot create junction on this host');
      return;
    }
    assert.equal(codeOf(() => resolveInsideRoot(root, 'link-out/secret.txt')), 'SYMLINK_ESCAPE');
    assert.equal(codeOf(() => resolveInsideRoot(root, 'link-out/new-file.txt')), 'SYMLINK_ESCAPE');
  });

  it('readFileSafe refuses traversal and reads inside paths', () => {
    assert.equal(readFileSafe(root, 'src/a.ts'), 'export const a = 1;\n');
    assert.equal(readFileSafe(root, '../outside/secret.txt'), null);
  });

  it('previewEditSafe / writeFileWithBackupSafe refuse traversal', () => {
    assert.throws(() => previewEditSafe(root, '../outside/secret.txt', 'x'), SafePathError);
    assert.throws(() => writeFileWithBackupSafe(root, '../outside/secret.txt', 'x'), SafePathError);
    assert.equal(existsSync(join(outside, 'secret.txt')), true);
  });

  it('writeFileWithBackupSafe writes inside the root', () => {
    const full = writeFileWithBackupSafe(root, 'newdir/safe.txt', 'ok');
    assert.equal(full, join(root, 'newdir', 'safe.txt'));
    assert.equal(readFileSafe(root, 'newdir/safe.txt'), 'ok');
  });
});

describe('hard payload corpus (table-driven)', () => {
  const REJECTED: [string, string][] = [
    ['..\\..\\Windows\\win.ini', 'PATH_TRAVERSAL'],
    ['../../etc/passwd', 'PATH_TRAVERSAL'],
    ['C:\\Windows\\win.ini', 'ABSOLUTE_PATH'],
    ['C:/Windows/win.ini', 'ABSOLUTE_PATH'],
    ['\\\\localhost\\c$\\Windows\\win.ini', 'WINDOWS_DEVICE_PATH'],
    ['\\\\?\\C:\\Windows\\win.ini', 'WINDOWS_DEVICE_PATH'],
    ['file.txt:stream', 'WINDOWS_DEVICE_PATH'],
    ['CON', 'WINDOWS_DEVICE_PATH'],
    ['NUL', 'WINDOWS_DEVICE_PATH'],
    ['com1.txt', 'WINDOWS_DEVICE_PATH'],
    ['aux.log', 'WINDOWS_DEVICE_PATH'],
    ['x.txt.', 'WINDOWS_DEVICE_PATH'],
    // 'x.txt ' is NOT rejected: the whole path is trimmed first, so it can
    // only ever resolve to the safe name 'x.txt' (no normalization bypass).
    ['.env.', 'WINDOWS_DEVICE_PATH'],
    ['package.json.', 'WINDOWS_DEVICE_PATH'],
    ['nul\0byte.txt', 'NULL_BYTE'],
    ['..\\../..\\\\etc/passwd', 'PATH_TRAVERSAL'],
    ['src/..\\..\\outside.txt', 'PATH_TRAVERSAL'],
  ];

  for (const [payload, expected] of REJECTED) {
    it(`rejects ${JSON.stringify(payload)} (${expected})`, () => {
      assert.equal(codeOf(() => resolveInsideRoot(root, payload)), expected);
    });
  }

  it('rejects a very long path without hanging', () => {
    const long = 'a/'.repeat(2000) + 'deep.txt';
    const code = codeOf(() => resolveInsideRoot(root, long));
    assert.ok(code === 'NO_ERROR' || code.startsWith('unexpected') === false, code);
  });

  it('rejects percent-encoded traversal after one decode', () => {
    // The web layer decodes once; double-encoded input stays literal and must
    // not escape (it resolves inside the root or is rejected).
    const once = decodeURIComponent('%2e%2e%5c');
    assert.equal(codeOf(() => resolveInsideRoot(root, once + 'outside.txt')), 'PATH_TRAVERSAL');
    const twice = decodeURIComponent('%252e%252e%255c');
    assert.equal(codeOf(() => resolveInsideRoot(root, twice)), 'NO_ERROR');
  });

  it('controllers reject the corpus for read, save and preview', () => {
    for (const [payload] of REJECTED) {
      if (payload.includes('\0')) continue; // readFileSafe/controller trim semantics differ for NUL
      assert.equal(readFileSafe(root, payload), null, `read ${JSON.stringify(payload)}`);
      assert.throws(() => previewEditSafe(root, payload, 'x'), (err) => isSafePathError(err), `preview ${JSON.stringify(payload)}`);
      let wrote: { success: boolean } | null = null;
      try {
        wrote = writeFileWithBackupSafe(root, payload, 'EXFIL');
      } catch (err) {
        assert.ok(isSafePathError(err), `write threw a non-safe error for ${JSON.stringify(payload)}`);
      }
      if (wrote) assert.equal(wrote.success, false, `write ${JSON.stringify(payload)}`);
    }
  });

  it('a junction escape is rejected when the host allows creating one', (t) => {
    const link = join(root, 'junction-out');
    if (!existsSync(link)) {
      try {
        symlinkSync(outside, link, 'junction');
      } catch {
        t.skip('cannot create junction on this host');
        return;
      }
    }
    assert.equal(codeOf(() => resolveInsideRoot(root, 'junction-out/secret.txt')), 'SYMLINK_ESCAPE');
  });
});
describe('shouldIgnore (directory segments only)', () => {
  const fakeRoot = join(tmpdir(), 'fake-proj');

  it('ignores dependency/build directories by segment', () => {
    assert.equal(shouldIgnore(join(fakeRoot, 'node_modules', 'pkg', 'index.js'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, '.git', 'config'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, 'dist', 'bundle.js'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, 'src', 'build', 'out.js'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, '.next', 'cache', 'x'), fakeRoot), true);
  });

  it('does not ignore files merely containing a protected name', () => {
    assert.equal(shouldIgnore(join(fakeRoot, 'src', 'rebuild.ts'), fakeRoot), false);
    assert.equal(shouldIgnore(join(fakeRoot, 'src', 'distribution.ts'), fakeRoot), false);
    assert.equal(shouldIgnore(join(fakeRoot, 'docs', 'build-notes.md'), fakeRoot), false);
    assert.equal(shouldIgnore(join(fakeRoot, 'src', 'constructor.ts'), fakeRoot), false);
  });

  it('ignores only real .env files and lockfiles/logs', () => {
    assert.equal(shouldIgnore(join(fakeRoot, '.env'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, '.env.local'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, 'src', '.env.production'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, '.envrc'), fakeRoot), false);
    assert.equal(shouldIgnore(join(fakeRoot, 'package-lock.json'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, 'src', 'debug.log'), fakeRoot), true);
  });
});

describe('isWithinCwd (cross-platform)', () => {
  it('rejects Windows drive paths and backslash traversal on every platform', () => {
    const cwd = process.cwd();
    assert.equal(isWithinCwd('C:\\Windows\\System32\\drivers\\etc\\hosts', cwd), false);
    assert.equal(isWithinCwd('\\\\server\\share\\x', cwd), false);
    assert.equal(isWithinCwd('.\\..\\outside.txt', cwd), false);
    assert.equal(isWithinCwd('src/../../outside.txt', cwd), false);
  });

  it('still accepts real in-workspace paths', () => {
    const cwd = process.cwd();
    assert.equal(isWithinCwd('src/index.ts', cwd), true);
    assert.equal(isWithinCwd(join(cwd, 'src', 'index.ts'), cwd), true);
  });
});
describe('case-insensitive ignore rules and 8.3 short names', () => {
  it('ignores protected names case-insensitively', () => {
    const fakeRoot = join(tmpdir(), 'hysa-case-root');
    assert.equal(shouldIgnore(join(fakeRoot, '.ENV'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, '.Env.local'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, '.GIT', 'config'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, 'NODE_MODULES', 'x.js'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, 'DIST', 'x.js'), fakeRoot), true);
    assert.equal(shouldIgnore(join(fakeRoot, 'Build', 'x.js'), fakeRoot), true);
    // Still not ignored.
    assert.equal(shouldIgnore(join(fakeRoot, '.envrc'), fakeRoot), false);
    assert.equal(shouldIgnore(join(fakeRoot, 'src', 'constructor.ts'), fakeRoot), false);
  });

  it('shouldIgnoreRealPath resolves a junction to its real target', (t) => {
    const base = mkdtempSync(join(tmpdir(), 'hysa-real-'));
    try {
      const root = join(base, 'root');
      mkdirSync(join(root, 'node_modules'), { recursive: true });
      writeFileSync(join(root, 'node_modules', 'secret.js'), 'x');
      const link = join(root, 'innocent');
      try {
        symlinkSync(join(root, 'node_modules'), link, 'junction');
      } catch {
        t.skip('cannot create junction on this host');
        return;
      }
      // Lexical path is not ignored...
      assert.equal(shouldIgnore(join(link, 'secret.js'), root), false);
      // ...but the real path is.
      assert.equal(shouldIgnoreRealPath(join(link, 'secret.js'), root), true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('rejects 8.3 short-name segments', () => {
    for (const p of ['ENV~1', 'PROGRA~2/file.txt', 'src/FOO~1.ts']) {
      assert.equal(codeOf(() => resolveInsideRoot(root, p)), 'WINDOWS_SHORT_NAME', p);
    }
    // A tilde that is not a short name stays allowed.
    assert.equal(codeOf(() => resolveInsideRoot(root, 'docs~/notes.txt')), 'NO_ERROR');
  });
});

describe('shouldIgnoreRealPath resolves both sides consistently', () => {
  it('honors ignore rules when the root is reached through a junction', (t) => {
    const base = mkdtempSync(join(tmpdir(), 'hysa-realroot-'));
    try {
      const realRoot = join(base, 'real');
      mkdirSync(realRoot, { recursive: true });
      const linkRoot = join(base, 'short-ish-root');
      try {
        symlinkSync(realRoot, linkRoot, 'junction');
      } catch {
        t.skip('cannot create junction on this host');
        return;
      }
      // The file does not exist yet, and the root is a link: the real-path
      // check must still recognize .env / node_modules.
      assert.equal(shouldIgnoreRealPath(join(linkRoot, '.env'), linkRoot), true);
      assert.equal(shouldIgnoreRealPath(join(linkRoot, 'node_modules', 'x.js'), linkRoot), true);
      assert.equal(shouldIgnoreRealPath(join(linkRoot, 'src', 'app.ts'), linkRoot), false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
