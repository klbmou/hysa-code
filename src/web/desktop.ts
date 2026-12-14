import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

let _dirname: string;
try {
  _dirname = path.dirname(fileURLToPath(import.meta.url));
} catch {
  _dirname = typeof __dirname !== 'undefined' ? __dirname : process.cwd();
}

export interface DesktopBinaryInfo {
  ready: boolean;
  path?: string;
  name?: string;
  sizeBytes?: number;
  sizeMB?: string;
  error?: string;
}

/**
 * Resolves the absolute path to the compiled desktop executable (HYSA.exe)
 * on disk, using absolute path resolution with fallback directory search.
 */
export function getDesktopBinaryPath(): string | null {
  // 1. Explicit primary path requested
  const primaryExePath = path.resolve(process.cwd(), 'dist-electron', 'HYSA.exe');
  if (fs.existsSync(primaryExePath)) {
    try {
      const st = fs.statSync(primaryExePath);
      if (st.isFile() && st.size > 0) return primaryExePath;
    } catch {}
  }

  // 2. Fallback: search dist-electron inside process.cwd() for any .exe
  const primaryDistDir = path.resolve(process.cwd(), 'dist-electron');
  if (fs.existsSync(primaryDistDir)) {
    try {
      const files = fs.readdirSync(primaryDistDir);
      const foundExe = files.find(f => f.toLowerCase().endsWith('.exe') && !f.toLowerCase().includes('elevate'));
      if (foundExe) {
        const fullPath = path.join(primaryDistDir, foundExe);
        const st = fs.statSync(fullPath);
        if (st.isFile() && st.size > 0) return fullPath;
      }
    } catch {}
  }

  // 3. Fallback: search relative to module location (in case process.chdir moved cwd)
  const moduleRoots = [
    path.resolve(_dirname, '..'),
    path.resolve(_dirname, '..', '..'),
  ];

  for (const root of moduleRoots) {
    const candidatePath = path.resolve(root, 'dist-electron', 'HYSA.exe');
    if (fs.existsSync(candidatePath)) {
      try {
        const st = fs.statSync(candidatePath);
        if (st.isFile() && st.size > 0) return candidatePath;
      } catch {}
    }

    const distDir = path.resolve(root, 'dist-electron');
    if (fs.existsSync(distDir)) {
      try {
        const files = fs.readdirSync(distDir);
        const foundExe = files.find(f => f.toLowerCase().endsWith('.exe') && !f.toLowerCase().includes('elevate'));
        if (foundExe) {
          const fullPath = path.join(distDir, foundExe);
          const st = fs.statSync(fullPath);
          if (st.isFile() && st.size > 0) return fullPath;
        }
      } catch {}
    }
  }

  return null;
}

/**
 * Returns metadata and readiness status of the desktop executable.
 */
export function getDesktopBinaryInfo(): DesktopBinaryInfo {
  const exePath = getDesktopBinaryPath();
  if (!exePath) {
    return {
      ready: false,
      error: 'HYSA.exe not found on server disk.',
    };
  }

  try {
    const st = fs.statSync(exePath);
    const sizeMB = (st.size / (1024 * 1024)).toFixed(1) + ' MB';
    return {
      ready: true,
      path: exePath,
      name: path.basename(exePath),
      sizeBytes: st.size,
      sizeMB,
    };
  } catch (err: unknown) {
    const e = err as Error;
    return {
      ready: false,
      error: e.message,
    };
  }
}
