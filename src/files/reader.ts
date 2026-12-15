import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { relative, resolve, normalize, dirname, basename, join } from 'node:path';
import { resolveInsideRoot } from './safe-path.js';

export function isPathTraversal(filePath: string, projectRoot: string): boolean {
  const resolved = resolve(normalize(filePath));
  const root = resolve(normalize(projectRoot));
  const rel = relative(root, resolved);
  return rel.startsWith('..') || relative(resolved, root).startsWith('..') || rel === resolved;
}

export function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

const IGNORED_DIR_SEGMENTS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.cache', '__pycache__']);
const IGNORED_FILE_NAMES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml']);
const IGNORED_FILE_EXTENSIONS = ['.pyc', '.log'];

const GENERATED_DIRS = new Set(['dist', 'build', 'out', '.next', 'coverage', '__pycache__']);

export function isGeneratedOutput(filePath: string): boolean {
  const parts = filePath.replace(/\\/g, '/').split('/');
  for (let i = 0; i < parts.length - 1; i++) {
    if (GENERATED_DIRS.has(parts[i])) return true;
  }
  return false;
}

// Fallback parent dirs for files not in WELL_KNOWN_SEARCH_ORDER
const FALLBACK_PARENT_DIRS = ['web', '', 'public', 'app', 'src', 'web/src', 'client', 'client/public', 'client/src'];

// Explicit search order for well-known files — ensures correct priority
const WELL_KNOWN_SEARCH_ORDER: Record<string, string[]> = {
  'index.html': [
    'web/index.html',
    'index.html',
    'public/index.html',
    'app/index.html',
    'src/index.html',
    'client/index.html',
    'client/public/index.html',
    'web/src/index.html',
    'client/src/index.html',
  ],
  'App.tsx': [
    'web/src/App.tsx',
    'src/App.tsx',
    'App.tsx',
    'web/App.tsx',
    'client/App.tsx',
    'public/App.tsx',
    'app/App.tsx',
    'client/src/App.tsx',
    'client/public/App.tsx',
  ],
  'App.jsx': [
    'web/src/App.jsx',
    'src/App.jsx',
    'App.jsx',
    'web/App.jsx',
    'client/App.jsx',
    'public/App.jsx',
    'app/App.jsx',
    'client/src/App.jsx',
    'client/public/App.jsx',
  ],
  'main.tsx': [
    'web/src/main.tsx',
    'src/main.tsx',
    'main.tsx',
    'web/main.tsx',
    'client/main.tsx',
    'public/main.tsx',
    'app/main.tsx',
    'client/src/main.tsx',
    'client/public/main.tsx',
  ],
  'main.jsx': [
    'web/src/main.jsx',
    'src/main.jsx',
    'main.jsx',
    'web/main.jsx',
    'client/main.jsx',
    'public/main.jsx',
    'app/main.jsx',
    'client/src/main.jsx',
    'client/public/main.jsx',
  ],
};

const EXTENSION_ALTERNATIVES: Record<string, string[]> = {
  'App.tsx': ['App.jsx'],
  'App.jsx': ['App.tsx'],
  'main.tsx': ['main.jsx'],
  'main.jsx': ['main.tsx'],
};

export function readFile(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
}

/** Read a user-supplied relative path, resolved safely inside `rootDir`. */
export function readFileSafe(rootDir: string, userPath: string): string | null {
  try {
    return readFile(resolveInsideRoot(rootDir, userPath));
  } catch {
    return null;
  }
}

function addUnique(paths: string[], candidate: string): void {
  if (!paths.includes(candidate)) paths.push(candidate);
}

export function resolveFileReadPath(filePath: string): string[] {
  const paths: string[] = [filePath];
  const basename = filePath.split(/[\/\\]/).pop() || '';

  if (WELL_KNOWN_SEARCH_ORDER[basename]) {
    // Use explicit search order for well-known files
    for (const candidate of WELL_KNOWN_SEARCH_ORDER[basename]) {
      addUnique(paths, candidate);
    }
    // Also try extension alternatives (e.g. App.tsx → App.jsx)
    const altExts = EXTENSION_ALTERNATIVES[basename];
    if (altExts) {
      for (const alt of altExts) {
        const altOrder = WELL_KNOWN_SEARCH_ORDER[alt];
        if (altOrder) {
          for (const candidate of altOrder) {
            addUnique(paths, candidate);
          }
        }
      }
    }
  } else {
    // Fallback: try common parent dirs
    for (const dir of FALLBACK_PARENT_DIRS) {
      const candidate = dir ? `${dir}/${basename}` : basename;
      addUnique(paths, candidate);
    }
  }

  // Filter out generated output from auto-resolution candidates
  // but always keep the original path the model asked for
  const generatedPaths = paths.filter(p => p !== filePath && isGeneratedOutput(p));
  return paths.filter(p => !generatedPaths.includes(p));
}

export function shouldIgnore(filePath: string, rootDir: string): boolean {
  const rel = relative(rootDir, filePath).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..')) return false;

  const parts = rel.split('/').filter(Boolean);
  const fileName = parts[parts.length - 1] || '';
  const dirs = parts.slice(0, -1);
  // Case-insensitive on every platform (Windows is case-insensitive by nature;
  // on POSIX a NODE_MODULES/.ENV entry is a mistake and ignoring it is safe).
  const lowerName = fileName.toLowerCase();

  // Directory names only count as directory segments — `src/rebuild.ts` and
  // `docs/build-notes.md` must stay accessible.
  if (dirs.some(dir => IGNORED_DIR_SEGMENTS.has(dir.toLowerCase()))) return true;

  if (IGNORED_FILE_NAMES.has(lowerName)) return true;
  if (lowerName === '.env' || lowerName.startsWith('.env.')) return true;
  if (IGNORED_FILE_EXTENSIONS.some(ext => lowerName.endsWith(ext.toLowerCase()))) return true;

  return false;
}

/**
 * Run shouldIgnore on the REAL path (symlinks/junctions resolved), so a link
 * named innocently cannot point at node_modules/.git/.env and bypass the rules.
 * The root is resolved the same way so relative() stays meaningful.
 */
export function shouldIgnoreRealPath(filePath: string, rootDir: string): boolean {
  // Resolve BOTH through the same real path base. The root may contain 8.3
  // short names (e.g. RUNNER~1 on CI) and the file may not exist yet, so we
  // resolve the nearest existing ancestor and re-append the missing suffix.
  let realRoot = resolve(rootDir);
  try {
    realRoot = realpathSync.native(realRoot);
  } catch {
    // keep the resolved path
  }

  let existing = resolve(filePath);
  const suffix: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    suffix.unshift(basename(existing));
    existing = parent;
  }
  let realExisting = existing;
  try {
    realExisting = realpathSync.native(existing);
  } catch {
    // keep the resolved path
  }
  const realFile = join(realExisting, ...suffix);
  return shouldIgnore(realFile, realRoot);
}
