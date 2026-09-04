import { readdir, readFile } from 'node:fs/promises';
import { join, extname, relative } from 'node:path';
import { existsSync } from 'node:fs';

export interface WorkspaceHealth {
  totalFiles: number;
  totalDirs: number;
  codeFiles: number;
  todoCount: number;
  dependencies: string[];
  devDependencies: string[];
  codeSmells: string[];
  structureMap: Record<string, string[]>;
}

export class WorkspaceIndexer {
  constructor(private rootDir: string) {}

  public async scanWorkspace(): Promise<WorkspaceHealth> {
    return this.auditWorkspace();
  }

  private isIgnored(name: string): boolean {
    const ignored = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'coverage']);
    return ignored.has(name) || name.startsWith('.');
  }

  private async scanDir(dir: string, baseDir: string, map: Record<string, string[]>): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true });
    let files: string[] = [];

    for (const entry of entries) {
      if (this.isIgnored(entry.name)) continue;

      const fullPath = join(dir, entry.name);
      const relPath = relative(baseDir, fullPath).replace(/\\/g, '/');

      if (entry.isDirectory()) {
        const subFiles = await this.scanDir(fullPath, baseDir, map);
        if (subFiles.length > 0) {
          map[relPath] = subFiles;
        }
      } else {
        files.push(relPath);
      }
    }
    return files;
  }

  public async auditWorkspace(): Promise<WorkspaceHealth> {
    const map: Record<string, string[]> = {};
    const files = await this.scanDir(this.rootDir, this.rootDir, map);
    
    // Flat map of all scanned files
    const allFiles = files.concat(...Object.values(map).flat());
    const uniqueFiles = Array.from(new Set(allFiles));

    let dependencies: string[] = [];
    let devDependencies: string[] = [];
    const pkgPath = join(this.rootDir, 'package.json');
    
    if (existsSync(pkgPath)) {
      try {
        const pkgStr = await readFile(pkgPath, 'utf8');
        const pkg = JSON.parse(pkgStr);
        dependencies = Object.keys(pkg.dependencies || {});
        devDependencies = Object.keys(pkg.devDependencies || {});
      } catch (e) {
        // Ignore JSON parse errors
      }
    }

    const codeSmells: string[] = [];
    let codeFiles = 0;
    let todoCount = 0;
    for (const file of uniqueFiles) {
      if (['.ts', '.js', '.tsx', '.jsx'].includes(extname(file))) {
        codeFiles++;
        try {
          const content = await readFile(join(this.rootDir, file), 'utf8');
          const lines = content.split('\n');
          
          if (lines.length > 800) {
            codeSmells.push(`[Large File] ${file} is over 800 lines (${lines.length} lines)`);
          }

          let fileTodoCount = 0;
          let fixmeCount = 0;
          lines.forEach(line => {
            if (line.includes('TODO')) fileTodoCount++;
            if (line.includes('FIXME')) fixmeCount++;
          });
          todoCount += fileTodoCount;

          if (fixmeCount > 0) codeSmells.push(`[FIXME] ${file} contains ${fixmeCount} FIXME comment(s)`);
          if (fileTodoCount > 5) codeSmells.push(`[TODO] ${file} contains ${fileTodoCount} TODO comments (Consider resolving)`);
        } catch (e) {
          // Ignore unreadable files
        }
      }
    }

    return {
      totalFiles: uniqueFiles.length,
      totalDirs: Object.keys(map).length,
      codeFiles,
      todoCount,
      dependencies,
      devDependencies,
      codeSmells,
      structureMap: map
    };
  }
}
