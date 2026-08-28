import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  appendUiUxSystemPrompt,
  loadUiUxBrainContext,
  runUiUxValidation,
  shouldInjectUiUxBrain,
} from '../src/ai/ui-ux-orchestrator.js';

function createTempSkill(): string {
  const root = mkdtempSync(join(tmpdir(), 'hysa-ui-ux-skill-'));
  mkdirSync(join(root, 'brand', 'references'), { recursive: true });
  mkdirSync(join(root, 'design-system', 'references'), { recursive: true });
  mkdirSync(join(root, 'design-system', 'scripts'), { recursive: true });
  writeFileSync(join(root, 'brand', 'references', 'visual-identity.md'), '# Visual Identity\nUse crisp brand rules.');
  writeFileSync(join(root, 'design-system', 'references', 'tailwind-integration.md'), '# Tailwind\nUse token-first utilities.');
  writeFileSync(join(root, 'design-system', 'scripts', 'validate-ui.cjs'), 'process.stdout.write("ok");');
  return root;
}

describe('ui ux orchestrator', () => {
  it('detects frontend UI generation requests', () => {
    assert.equal(shouldInjectUiUxBrain('Build a responsive React dashboard component', 'code_edit'), true);
    assert.equal(shouldInjectUiUxBrain('What is 2 + 2?', 'simple_chat'), false);
  });

  it('loads prompt references from a ui ux skill folder', () => {
    const root = createTempSkill();
    try {
      const brain = loadUiUxBrainContext({ rootDir: root });
      assert.equal(brain.available, true);
      assert.equal(brain.references.length, 2);
      assert.ok(brain.prompt.includes('Visual Identity'));
      assert.ok(brain.prompt.includes('Tailwind'));
      assert.equal(brain.validationScripts.length, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('appends ui ux context only when triggered', () => {
    const root = createTempSkill();
    try {
      const prompt = appendUiUxSystemPrompt('BASE', {
        userText: 'Create a Tailwind landing page',
        taskKind: 'code_edit',
        rootDir: root,
      });
      assert.ok(prompt.includes('BASE'));
      assert.ok(prompt.includes('UI/UX Pro Max Brain'));

      const unchanged = appendUiUxSystemPrompt('BASE', {
        userText: 'hello',
        taskKind: 'simple_chat',
        rootDir: root,
      });
      assert.equal(unchanged, 'BASE');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('runs discovered validation scripts with a timeout', async () => {
    const root = createTempSkill();
    try {
      const summary = await runUiUxValidation({ rootDir: root, cwd: root, timeoutMs: 5000 });
      assert.equal(summary.available, true);
      assert.equal(summary.passed, true);
      assert.equal(summary.results.length, 1);
      assert.equal(summary.results[0].stdout, 'ok');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

