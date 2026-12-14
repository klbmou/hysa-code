import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { existsSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getDesktopBinaryPath, getDesktopBinaryInfo } from '../src/web/desktop.js';

describe('HYSA Desktop Evolution — Desktop Download Integration', () => {
  const distElectron = join(process.cwd(), 'dist-electron');
  const testExe = join(distElectron, 'HYSA.exe');
  let existedBefore = false;

  before(() => {
    if (!existsSync(distElectron)) {
      mkdirSync(distElectron, { recursive: true });
    }
    existedBefore = existsSync(testExe);
    if (!existedBefore) {
      // Create a test mock executable if not present
      writeFileSync(testExe, Buffer.from('MZmockwindowsbinaryexecutablecontent'));
    }
  });

  after(() => {
    if (!existedBefore && existsSync(testExe)) {
      try {
        unlinkSync(testExe);
      } catch {}
    }
  });

  describe('1. Binary Path Resolution (getDesktopBinaryPath)', () => {
    it('locates HYSA.exe in dist-electron directory', () => {
      const p = getDesktopBinaryPath();
      assert.ok(p, 'getDesktopBinaryPath should resolve to a non-null path');
      assert.match(p, /\.exe$/i, 'Path must end in .exe');
      assert.ok(existsSync(p), 'Path returned must exist on disk');
    });

    it('identifies executable filename as HYSA.exe', () => {
      const p = getDesktopBinaryPath();
      assert.ok(p?.toLowerCase().endsWith('.exe'));
    });
  });

  describe('2. Binary Metadata & Status (getDesktopBinaryInfo)', () => {
    it('returns ready=true and valid metadata when binary exists', () => {
      const info = getDesktopBinaryInfo();
      assert.strictEqual(info.ready, true);
      assert.ok(info.path, 'info.path should be defined');
      assert.strictEqual(info.name, 'HYSA.exe');
      assert.ok(typeof info.sizeBytes === 'number' && info.sizeBytes > 0);
      assert.ok(info.sizeMB && info.sizeMB.endsWith(' MB'));
    });
  });
});
