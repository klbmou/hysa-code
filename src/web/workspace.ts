import { existsSync, statSync } from 'node:fs';
import { resolve, normalize, basename } from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';

const execAsync = promisify(exec);

// Initial workspace path is explicitly null (empty default until user picks a folder)
let activeWorkspacePath: string | null = null;

/**
 * Returns the currently active workspace directory root path,
 * or falls back to process.cwd() for safe file operations when unselected.
 */
export function getActiveWorkspaceRoot(): string {
  return activeWorkspacePath || process.cwd();
}

/**
 * Returns raw active workspace path or null if no workspace has been chosen yet.
 */
export function getRawActiveWorkspacePath(): string | null {
  return activeWorkspacePath;
}

/**
 * Sets and validates a new active workspace folder.
 * Changes the process working directory safely and updates workspace state.
 */
export function setActiveWorkspaceRoot(folderPath: string): { ok: boolean; path: string; name: string; error?: string } {
  if (!folderPath || typeof folderPath !== 'string') {
    return {
      ok: false,
      path: activeWorkspacePath || '',
      name: activeWorkspacePath ? basename(activeWorkspacePath) : '',
      error: 'Invalid folder path',
    };
  }

  const resolved = resolve(normalize(folderPath.trim()));
  if (!existsSync(resolved)) {
    return {
      ok: false,
      path: activeWorkspacePath || '',
      name: activeWorkspacePath ? basename(activeWorkspacePath) : '',
      error: `Directory does not exist: ${folderPath}`,
    };
  }

  try {
    const stat = statSync(resolved);
    if (!stat.isDirectory()) {
      return {
        ok: false,
        path: activeWorkspacePath || '',
        name: activeWorkspacePath ? basename(activeWorkspacePath) : '',
        error: `Target path is not a directory: ${folderPath}`,
      };
    }
  } catch (err: unknown) {
    const e = err as Error;
    return {
      ok: false,
      path: activeWorkspacePath || '',
      name: activeWorkspacePath ? basename(activeWorkspacePath) : '',
      error: e.message,
    };
  }

  activeWorkspacePath = resolved;
  try {
    process.chdir(resolved);
  } catch (err: unknown) {
    console.warn(`[Workspace] Warning: Could not chdir to ${resolved}:`, (err as Error).message);
  }

  return { ok: true, path: activeWorkspacePath, name: basename(activeWorkspacePath) };
}

/**
 * Clears the active workspace back to unselected null state.
 */
export function clearActiveWorkspace(): void {
  activeWorkspacePath = null;
}

/**
 * Returns metadata about the active workspace.
 */
export function getWorkspaceInfo(): { ok: boolean; path: string | null; name: string; selected: boolean } {
  return {
    ok: true,
    path: activeWorkspacePath,
    name: activeWorkspacePath ? (basename(activeWorkspacePath) || activeWorkspacePath) : '',
    selected: activeWorkspacePath !== null,
  };
}

/**
 * Invokes a native Windows folder browser dialog via PowerShell STA.
 * Resolves to the selected directory path string, or null if cancelled / unsupported.
 */
export async function pickFolderNative(): Promise<string | null> {
  if (process.platform !== 'win32') {
    return null;
  }

  const psCommand = `powershell.exe -NoProfile -STA -Command "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = 'Select Project Workspace'; $f.ShowNewFolderButton = $true; $r = $f.ShowDialog(); if ($r -eq [System.Windows.Forms.DialogResult]::OK -or \\"$r\\" -eq 'OK') { [Console]::Out.Write($f.SelectedPath) }"`;

  try {
    const { stdout } = await execAsync(psCommand, {
      windowsHide: false,
      timeout: 120_000,
      encoding: 'utf-8',
    });

    const chosen = (stdout || '').trim();
    return chosen.length > 0 ? chosen : null;
  } catch (err: unknown) {
    console.warn('[Workspace] FolderBrowserDialog cancelled or error:', (err as Error).message);
    return null;
  }
}
