import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, normalize } from 'node:path';

export type SafePathErrorCode =
  | 'EMPTY_PATH'
  | 'NULL_BYTE'
  | 'ABSOLUTE_PATH'
  | 'PATH_TRAVERSAL'
  | 'WINDOWS_DEVICE_PATH'
  | 'WINDOWS_SHORT_NAME'
  | 'SYMLINK_ESCAPE';

export class SafePathError extends Error {
  readonly code: SafePathErrorCode;

  constructor(code: SafePathErrorCode, message: string) {
    super(message);
    this.name = 'SafePathError';
    this.code = code;
  }
}

function isInsideRoot(root: string, target: string): boolean {
  const rel = relative(root, target);
  if (rel === '') return true;
  return !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Windows reserves these names in EVERY directory (CON, NUL, COM1, ...).
 * Opening them talks to a device rather than a file: reading `CON` can block
 * on console input (DoS) and writing `NUL`/`PRN` silently goes elsewhere.
 * The check is case-insensitive and also matches `CON.txt` style names.
 */
const WINDOWS_RESERVED_SEGMENT = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function hasWindowsReservedSegment(raw: string): boolean {
  return raw
    .split(/[\\/]/)
    .map((segment) => segment.trim().replace(/[ .]+$/, ''))
    .some((segment) => segment.length > 0 && WINDOWS_RESERVED_SEGMENT.test(segment));
}

/**
 * Windows silently strips trailing dots and spaces from each path segment, so
 * `.env.` would open `.env` (bypassing the ignore list) and `package.json.`
 * would open `package.json`. Reject such segments on every platform.
 */
function hasWindowsNormalizedSegment(raw: string): boolean {
  return raw
    .split(/[\\/]/)
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
    .some((segment) => /[ .]$/.test(segment));
}

function realpathNearestExisting(target: string): string {
  let current = target;
  for (;;) {
    try {
      return realpathSync.native(current);
    } catch (err) {
      const parent = dirname(current);
      if (parent === current) throw err;
      current = parent;
    }
  }
}

/**
 * Resolve a user-supplied path (relative) inside a trusted root directory.
 *
 * Rejects:
 * - empty paths and NUL bytes
 * - absolute paths (POSIX, Windows drive, UNC) and Windows device paths
 * - `..` escapes outside the root
 * - Windows alternate data streams (`file.txt:stream`)
 * - symlink escapes: the resolved real path (or its nearest existing parent
 *   for new files) must stay inside the real root
 *
 * Throws SafePathError with a stable `code` on rejection.
 */
export function resolveInsideRoot(root: string, userPath: string): string {
  if (typeof userPath !== 'string' || userPath.trim() === '') {
    throw new SafePathError('EMPTY_PATH', 'Path is required');
  }
  if (userPath.includes('\0')) {
    throw new SafePathError('NULL_BYTE', 'Path contains a null byte');
  }

  const raw = userPath.trim();

  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    throw new SafePathError('WINDOWS_DEVICE_PATH', 'UNC and device paths are not allowed');
  }
  // A Windows drive path is absolute on Windows but not on POSIX, so check it
  // explicitly to report the same error everywhere.
  if (/^[A-Za-z]:[\\/]/.test(raw)) {
    throw new SafePathError('ABSOLUTE_PATH', 'Absolute paths are not allowed');
  }
  if (isAbsolute(raw)) {
    throw new SafePathError('ABSOLUTE_PATH', 'Absolute paths are not allowed');
  }
  if (raw.includes(':')) {
    throw new SafePathError('WINDOWS_DEVICE_PATH', 'Paths containing ":" (drive/stream) are not allowed');
  }
  if (hasWindowsReservedSegment(raw)) {
    throw new SafePathError('WINDOWS_DEVICE_PATH', 'Windows reserved device names are not allowed');
  }
  // 8.3 short names (ENV~1, PROGRA~2) alias a different real path; reject them.
  if (raw.split(/[\\/]/).some((segment) => /~\d/.test(segment))) {
    throw new SafePathError('WINDOWS_SHORT_NAME', 'Windows 8.3 short-name segments are not allowed');
  }
  if (hasWindowsNormalizedSegment(raw)) {
    throw new SafePathError('WINDOWS_DEVICE_PATH', 'Path segments with trailing dots or spaces are not allowed');
  }

  // Backslash is a separator on Windows but a plain character on POSIX, so
  // `.\..\outside.txt` would slip past the resolve() check on Linux. Reject
  // any parent-directory segment in either separator form, on every platform.
  if (raw.split(/[\\/]/).some((segment) => segment === '..')) {
    throw new SafePathError('PATH_TRAVERSAL', 'Path contains a parent-directory segment');
  }

  const rootResolved = resolve(normalize(root));
  const candidate = resolve(rootResolved, raw);

  if (!isInsideRoot(rootResolved, candidate)) {
    throw new SafePathError('PATH_TRAVERSAL', 'Path escapes the project root');
  }

  let realRoot: string;
  try {
    realRoot = realpathSync.native(rootResolved);
  } catch {
    realRoot = rootResolved;
  }

  if (existsSync(candidate)) {
    let realCandidate: string;
    try {
      realCandidate = realpathSync.native(candidate);
    } catch {
      realCandidate = candidate;
    }
    if (!isInsideRoot(realRoot, realCandidate)) {
      throw new SafePathError('SYMLINK_ESCAPE', 'Path resolves outside the project root via a symlink');
    }
  } else {
    const parent = dirname(candidate);
    let realParent: string;
    try {
      realParent = realpathNearestExisting(parent);
    } catch {
      realParent = parent;
    }
    if (!isInsideRoot(realRoot, realParent)) {
      throw new SafePathError('SYMLINK_ESCAPE', 'Path parent resolves outside the project root via a symlink');
    }
  }

  return candidate;
}

export function isSafePathError(err: unknown): err is SafePathError {
  return err instanceof SafePathError;
}
