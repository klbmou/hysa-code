import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  executeGrepSearch,
  executeReadFileRange,
  executeReplaceBlock,
  executeToolCall,
  extractSkeleton,
  getOpenAIToolSchemas,
  getGeminiToolDeclarations,
  SOVEREIGN_TOOL_DEFINITIONS,
} from '../src/ai/tools.js';
import { getTool, runTool } from '../src/tools/registry.js';
import { executeToolCalls, formatToolResults } from '../src/web/controllers/chat.controller.js';

const TEST_DIR = join(tmpdir(), `hysa-agent-tools-test-${Date.now()}`);
const CWD = resolve(TEST_DIR);

describe('HYSA Autonomous Agent Engine — Token-Optimized File System Tools', () => {
  before(() => {
    mkdirSync(TEST_DIR, { recursive: true });

    // 1. Setup files for grep_search
    mkdirSync(join(TEST_DIR, 'src'), { recursive: true });
    writeFileSync(
      join(TEST_DIR, 'src', 'index.ts'),
      'export const APP_NAME = "HysaCore";\nfunction init() {\n  console.log("Starting " + APP_NAME);\n}\n',
      'utf-8'
    );
    writeFileSync(
      join(TEST_DIR, 'src', 'utils.py'),
      'APP_NAME = "HysaCore"\ndef helper():\n    print(APP_NAME)\n',
      'utf-8'
    );

    // Excluded dirs
    mkdirSync(join(TEST_DIR, 'node_modules', 'some_pkg'), { recursive: true });
    writeFileSync(join(TEST_DIR, 'node_modules', 'some_pkg', 'index.ts'), 'APP_NAME in node_modules\n', 'utf-8');

    mkdirSync(join(TEST_DIR, '.git'), { recursive: true });
    writeFileSync(join(TEST_DIR, '.git', 'config.txt'), 'APP_NAME in git\n', 'utf-8');

    mkdirSync(join(TEST_DIR, 'dist'), { recursive: true });
    writeFileSync(join(TEST_DIR, 'dist', 'bundle.js'), 'APP_NAME in dist\n', 'utf-8');

    // File with > 30 matches for truncation testing
    const bulkLines = [];
    for (let i = 1; i <= 35; i++) {
      bulkLines.push(`Line ${i}: TARGET_KEYWORD hit`);
    }
    writeFileSync(join(TEST_DIR, 'src', 'bulk.ts'), bulkLines.join('\n'), 'utf-8');

    // 2. Setup files for read_file_range & skeleton
    const multiLineContent = [];
    for (let i = 1; i <= 200; i++) {
      multiLineContent.push(`console.log("Line ${i}");`);
    }
    writeFileSync(join(TEST_DIR, 'src', 'long_file.ts'), multiLineContent.join('\n'), 'utf-8');

    const skeletonCode = [
      'import { config } from "./config.js";',
      'import type { Server } from "node:http";',
      '',
      'export interface AppConfig {',
      '  port: number;',
      '  host: string;',
      '}',
      '',
      'export type Status = "idle" | "running";',
      '',
      'export function startServer(port: number): void {',
      '  const active = true;',
      '  console.log("Server starting on " + port);',
      '}',
      '',
      'export class EngineController {',
      '  private running = false;',
      '  public run(): void {',
      '    this.running = true;',
      '  }',
      '}',
    ].join('\n');
    writeFileSync(join(TEST_DIR, 'src', 'skeleton_sample.ts'), skeletonCode, 'utf-8');

    // 3. Setup files for replace_block
    writeFileSync(
      join(TEST_DIR, 'src', 'replace_test.ts'),
      'function compute() {\n  const x = 10;\n  return x * 2;\n}\n',
      'utf-8'
    );
    writeFileSync(
      join(TEST_DIR, 'src', 'duplicate_test.ts'),
      'const value = "duplicate";\nconst other = "duplicate";\n',
      'utf-8'
    );

    // Protected file
    writeFileSync(join(TEST_DIR, '.env'), 'SECRET_KEY=12345\n', 'utf-8');
  });

  after(() => {
    rmSync(TEST_DIR, { recursive: true, force: true });
  });

  describe('Tool 1: grep_search', () => {
    it('finds code occurrences with exact format path/to/file.ts:LINE_NUMBER: line snippet', () => {
      const result = executeGrepSearch({ query: 'APP_NAME' }, CWD);
      assert.ok(result.includes('src/index.ts:1: export const APP_NAME = "HysaCore";'));
      assert.ok(result.includes('src/index.ts:3: console.log("Starting " + APP_NAME);'));
      assert.ok(result.includes('src/utils.py:1: APP_NAME = "HysaCore"'));
      assert.ok(result.includes('src/utils.py:3: print(APP_NAME)'));
    });

    it('filters by extension properly', () => {
      const tsResult = executeGrepSearch({ query: 'HysaCore', extension: '.ts' }, CWD);
      assert.ok(tsResult.includes('src/index.ts'));
      assert.ok(!tsResult.includes('src/utils.py'));

      const pyResult = executeGrepSearch({ query: 'HysaCore', extension: 'py' }, CWD);
      assert.ok(pyResult.includes('src/utils.py'));
      assert.ok(!pyResult.includes('src/index.ts'));
    });

    it('excludes node_modules, .git, and dist directories', () => {
      const result = executeGrepSearch({ query: 'APP_NAME' }, CWD);
      assert.ok(!result.includes('node_modules'));
      assert.ok(!result.includes('.git'));
      assert.ok(!result.includes('dist'));
    });

    it('caps results at 30 matches and appends truncation notice', () => {
      const result = executeGrepSearch({ query: 'TARGET_KEYWORD' }, CWD);
      const lines = result.split('\n');
      // Should have 30 match lines plus the truncation banner
      assert.equal(lines.length, 31);
      assert.ok(lines[lines.length - 1].includes('[Truncated: 5 more matches found. Narrow your query]'));
    });

    it('handles query with regex special characters without crashing', () => {
      const result = executeGrepSearch({ query: 'compute()' }, CWD);
      assert.ok(result.includes('src/replace_test.ts:1: function compute() {'));
    });

    it('blocks path traversal attempts outside cwd', () => {
      const result = executeGrepSearch({ query: 'test', path: '../' }, CWD);
      assert.ok(result.includes('Path traversal blocked'));
    });
  });

  describe('Tool 2: read_file_range', () => {
    it('formats output with metadata header and LINE | content', () => {
      const result = executeReadFileRange({ path: 'src/index.ts', start_line: 1, end_line: 3 }, CWD);
      const lines = result.split('\n');
      assert.equal(lines[0], '[File: src/index.ts | Lines 1-3 of 5]');
      assert.equal(lines[1], '1 | export const APP_NAME = "HysaCore";');
      assert.equal(lines[2], '2 | function init() {');
      assert.equal(lines[3], '3 |   console.log("Starting " + APP_NAME);');
    });

    it('clamps lines to hard cap of 150 lines maximum per call', () => {
      const result = executeReadFileRange({ path: 'src/long_file.ts', start_line: 1, end_line: 200 }, CWD);
      const lines = result.split('\n');
      assert.equal(lines[0], '[File: src/long_file.ts | Lines 1-150 of 200]');
      // Header + 150 lines = 151 lines
      assert.equal(lines.length, 151);
      assert.equal(lines[150], '150 | console.log("Line 150");');
    });

    it('extracts top-level declarations with collapsed bodies in skeleton mode', () => {
      const result = executeReadFileRange({ path: 'src/skeleton_sample.ts', skeleton: true }, CWD);
      assert.ok(result.includes('import { config } from "./config.js";'));
      assert.ok(result.includes('export interface AppConfig { ... }'));
      assert.ok(result.includes('export type Status = "idle" | "running";'));
      assert.ok(result.includes('export function startServer(port: number): void { ... }'));
      assert.ok(result.includes('export class EngineController { ... }'));
      // Body contents should NOT be present
      assert.ok(!result.includes('console.log("Server starting on'));
      assert.ok(!result.includes('this.running = true;'));
    });

    it('blocks path traversal in read_file_range', () => {
      const result = executeReadFileRange({ path: '../../etc/passwd' }, CWD);
      assert.ok(result.includes('outside the working directory'));
    });

    it('returns error when file does not exist', () => {
      const result = executeReadFileRange({ path: 'nonexistent.ts' }, CWD);
      assert.ok(result.includes('File not found: nonexistent.ts'));
    });
  });

  describe('Tool 3: replace_block', () => {
    it('replaces exact 1 occurrence successfully and writes to disk', () => {
      const targetSnippet = '  const x = 10;\n  return x * 2;';
      const replacementSnippet = '  const x = 25;\n  return x * 4;';

      const result = executeReplaceBlock(
        {
          path: 'src/replace_test.ts',
          target_snippet: targetSnippet,
          replacement_snippet: replacementSnippet,
        },
        CWD
      );

      assert.equal(result, '[Success: 1 occurrence replaced in src/replace_test.ts]');

      // Verify file content on disk
      const updated = readFileSync(join(TEST_DIR, 'src', 'replace_test.ts'), 'utf-8');
      assert.ok(updated.includes('const x = 25;'));
      assert.ok(updated.includes('return x * 4;'));
      assert.ok(!updated.includes('const x = 10;'));
    });

    it('returns error when target_snippet is not found (0 matches)', () => {
      const result = executeReplaceBlock(
        {
          path: 'src/replace_test.ts',
          target_snippet: 'const missing = 9999;',
          replacement_snippet: 'const found = 1;',
        },
        CWD
      );

      assert.equal(
        result,
        'Error: Target snippet not found in file. Use read_file_range to verify current lines.'
      );
    });

    it('returns error when target_snippet is ambiguous (>1 matches)', () => {
      const result = executeReplaceBlock(
        {
          path: 'src/duplicate_test.ts',
          target_snippet: 'const other', // Wait: let's test snippet that appears multiple times:
          replacement_snippet: 'const replaced',
        },
        CWD
      );
      // Let's test snippet "duplicate" which appears twice
      const ambResult = executeReplaceBlock(
        {
          path: 'src/duplicate_test.ts',
          target_snippet: '"duplicate"',
          replacement_snippet: '"unique"',
        },
        CWD
      );

      assert.equal(
        ambResult,
        'Error: Target snippet is ambiguous (found 2 occurrences). Provide a larger snippet with surrounding context.'
      );
    });

    it('blocks editing protected .env or secret files', () => {
      const result = executeReplaceBlock(
        {
          path: '.env',
          target_snippet: 'SECRET_KEY=12345',
          replacement_snippet: 'SECRET_KEY=99999',
        },
        CWD
      );
      assert.ok(result.includes('Blocked: HYSA will not edit .env or secret files.'));
    });

    it('blocks path traversal outside cwd', () => {
      const result = executeReplaceBlock(
        {
          path: '../outside.ts',
          target_snippet: 'foo',
          replacement_snippet: 'bar',
        },
        CWD
      );
      assert.ok(result.includes('outside the working directory'));
    });
  });

  describe('Dual Schema Formats (OpenAI & Gemini)', () => {
    it('exports valid OpenAI function calling schemas', () => {
      const openAiSchemas = getOpenAIToolSchemas();
      assert.equal(openAiSchemas.length, 4);

      const names = openAiSchemas.map(s => s.function.name);
      assert.ok(names.includes('grep_search'));
      assert.ok(names.includes('read_file_range'));
      assert.ok(names.includes('replace_block'));
      assert.ok(names.includes('write_file'));

      for (const s of openAiSchemas) {
        assert.equal(s.type, 'function');
        assert.ok(s.function.description);
        assert.equal(s.function.parameters.type, 'object');
        assert.ok(s.function.parameters.properties);
        assert.ok(Array.isArray(s.function.parameters.required));
      }
    });

    it('exports valid Gemini tool function declarations', () => {
      const geminiSchemas = getGeminiToolDeclarations();
      assert.equal(geminiSchemas.length, 4);

      const names = geminiSchemas.map(s => s.name);
      assert.ok(names.includes('grep_search'));
      assert.ok(names.includes('read_file_range'));
      assert.ok(names.includes('replace_block'));
      assert.ok(names.includes('write_file'));

      for (const s of geminiSchemas) {
        assert.ok(s.description);
        assert.equal(s.parameters.type, 'OBJECT');
        assert.ok(s.parameters.properties);
        assert.ok(Array.isArray(s.parameters.required));
      }
    });
  });

  describe('Registry Integration & Dispatch', () => {
    it('registers grep_search, read_file_range, replace_block in registry', () => {
      const grepTool = getTool('grep_search');
      assert.ok(grepTool);
      assert.equal(grepTool.riskLevel, 'safe');
      assert.equal(grepTool.approvalPolicy, 'auto');

      const readRangeTool = getTool('read_file_range');
      assert.ok(readRangeTool);
      assert.equal(readRangeTool.riskLevel, 'safe');
      assert.equal(readRangeTool.approvalPolicy, 'auto');

      const replaceTool = getTool('replace_block');
      assert.ok(replaceTool);
      assert.equal(replaceTool.riskLevel, 'review');
      assert.equal(replaceTool.approvalPolicy, 'requires_approval');
    });

    it('executes grep_search via registry runTool', async () => {
      const result = await runTool('grep_search', { query: 'HysaCore' }, { cwd: CWD, source: 'test' });
      assert.equal(result.ok, true);
      assert.ok((result.output as string).includes('src/index.ts:1'));
    });

    it('executes read_file_range via registry runTool', async () => {
      const result = await runTool('read_file_range', { path: 'src/index.ts', start_line: 1, end_line: 2 }, { cwd: CWD, source: 'test' });
      assert.equal(result.ok, true);
      assert.ok((result.output as string).includes('1 | export const APP_NAME'));
    });

    it('replace_block via runTool respects dryRun and approval guarantees', async () => {
      // Dry run
      const dryResult = await runTool(
        'replace_block',
        {
          path: 'src/replace_test.ts',
          target_snippet: 'const x = 25;',
          replacement_snippet: 'const x = 50;',
        },
        { cwd: CWD, source: 'test', dryRun: true }
      );
      assert.equal(dryResult.ok, true);
      assert.equal(dryResult.requiresApproval, true);
      assert.ok(dryResult.summary.includes('[DRY-RUN]'));

      // Unapproved execution rejected
      const unapprovedResult = await runTool(
        'replace_block',
        {
          path: 'src/replace_test.ts',
          target_snippet: 'const x = 25;',
          replacement_snippet: 'const x = 50;',
        },
        { cwd: CWD, source: 'test', approved: false }
      );
      assert.equal(unapprovedResult.ok, false);
      assert.equal(unapprovedResult.requiresApproval, true);

      // Approved execution succeeds
      const approvedResult = await runTool(
        'replace_block',
        {
          path: 'src/replace_test.ts',
          target_snippet: 'const x = 25;',
          replacement_snippet: 'const x = 50;',
        },
        { cwd: CWD, source: 'test', approved: true }
      );
      assert.equal(approvedResult.ok, true);
      assert.ok(approvedResult.summary.includes('[Success: 1 occurrence replaced'));
    });

    it('executeToolCall helper handles sovereign tool calls', async () => {
      const grepOut = await executeToolCall({ type: 'grep_search', params: { query: 'HysaCore' } }, CWD);
      assert.ok(grepOut.includes('src/index.ts'));

      const rangeOut = await executeToolCall({ type: 'read_file_range', params: { path: 'src/index.ts', start_line: '1', end_line: '2' } }, CWD);
      assert.ok(rangeOut.includes('1 | export const APP_NAME'));
    });
  });

  describe('Web Chat Controller Tool Execution', () => {
    it('formats tool results with clean informative labels', () => {
      const formatted = formatToolResults(
        [
          { type: 'grep_search', params: { query: 'APP_NAME' } },
          { type: 'read_file_range', params: { path: 'src/index.ts' } },
          { type: 'replace_block', params: { path: 'src/index.ts' } },
        ],
        ['Match 1', 'Range 1', 'Replaced 1']
      );
      assert.ok(formatted.includes('Search: APP_NAME\nMatch 1'));
      assert.ok(formatted.includes('Read range: src/index.ts\nRange 1'));
      assert.ok(formatted.includes('Replace block: src/index.ts\nReplaced 1'));
    });

    it('executes grep_search and read_file_range via chat controller executeToolCalls', async () => {
      const { results, dangerous } = await executeToolCalls(
        [
          { type: 'grep_search', params: { query: 'HysaCore' } },
          { type: 'read_file_range', params: { path: 'src/index.ts', start_line: '1', end_line: '2' } },
        ],
        true,
        CWD
      );

      assert.equal(results.length, 2);
      assert.equal(dangerous, false);
      assert.ok(results[0].includes('src/index.ts'));
      assert.ok(results[1].includes('1 | export const APP_NAME'));
    });
  });
});
