import { test } from 'node:test';
import assert from 'node:assert';
import { join } from 'node:path';
import { writeFileSync, mkdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { WorkspaceIndexer } from '../src/workspace/indexer.js';

test('WorkspaceIndexer correctly audits a mock workspace', async (t) => {
  const mockDir = join(process.cwd(), 'mock-workspace');
  
  try {
    mkdirSync(mockDir, { recursive: true });
    
    // Create package.json
    writeFileSync(join(mockDir, 'package.json'), JSON.stringify({
      dependencies: { "react": "^18.0.0" },
      devDependencies: { "typescript": "^5.0.0" }
    }));
    
    // Create a code file with FIXME
    writeFileSync(join(mockDir, 'test.ts'), '// FIXME: Need to optimize this\nconsole.log("hello");\n');
    
    // Create node_modules to ensure it's ignored
    mkdirSync(join(mockDir, 'node_modules'));
    writeFileSync(join(mockDir, 'node_modules', 'ignored.ts'), '// Should not be seen');

    const indexer = new WorkspaceIndexer(mockDir);
    const health = await indexer.auditWorkspace();

    assert.strictEqual(health.dependencies.includes('react'), true);
    assert.strictEqual(health.devDependencies.includes('typescript'), true);
    assert.strictEqual(health.totalFiles, 2); // package.json and test.ts
    assert.ok(health.codeSmells.some(smell => smell.includes('FIXME') && smell.includes('test.ts')));
    
    // Ensure node_modules is ignored
    assert.ok(!Object.keys(health.structureMap).some(dir => dir.includes('node_modules')));

  } finally {
    // Cleanup
    try { unlinkSync(join(mockDir, 'node_modules', 'ignored.ts')); } catch(e){}
    try { rmdirSync(join(mockDir, 'node_modules')); } catch(e){}
    try { unlinkSync(join(mockDir, 'package.json')); } catch(e){}
    try { unlinkSync(join(mockDir, 'test.ts')); } catch(e){}
    try { rmdirSync(mockDir); } catch(e){}
  }
});
