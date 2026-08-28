import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { TaskKind } from './task-classifier.js';

const SKILL_DIR_NAME = 'ui-ux-pro-max-skill';
const MAX_REFERENCE_CHARS = 14_000;
const MAX_SCRIPT_OUTPUT_CHARS = 8_000;
const DEFAULT_VALIDATION_TIMEOUT_MS = 30_000;

const PROMPT_REFERENCES = [
  'brand/references/visual-identity.md',
  'design-system/references/tailwind-integration.md',
];

const SCANNED_SKILL_SUBDIRS = [
  '.claude/skills',
  'brand',
  'design-system',
  'ui-styling',
  'slides',
];

export interface UiUxReference {
  label: string;
  relativePath: string;
  absolutePath: string;
  content: string;
}

export interface UiUxValidationScript {
  relativePath: string;
  absolutePath: string;
  runner: 'node' | 'python';
}

export interface UiUxBrainContext {
  available: boolean;
  rootDir: string | null;
  prompt: string;
  references: UiUxReference[];
  validationScripts: UiUxValidationScript[];
  missingReferences: string[];
  reason?: string;
}

export interface UiUxValidationResult {
  script: UiUxValidationScript;
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
  error?: string;
}

export interface UiUxValidationSummary {
  available: boolean;
  rootDir: string | null;
  passed: boolean;
  results: UiUxValidationResult[];
  skippedReason?: string;
}

function candidateSkillRoots(cwd = process.cwd()): string[] {
  const envRoot = process.env.HYSA_UI_UX_SKILL_DIR;
  const roots = [
    envRoot,
    join(cwd, SKILL_DIR_NAME),
    join(cwd, 'github', SKILL_DIR_NAME),
    join(cwd, '.claude', 'skills', SKILL_DIR_NAME),
    join(resolve(cwd, '..'), SKILL_DIR_NAME),
    join(homedir(), 'Downloads', SKILL_DIR_NAME),
    join(homedir(), 'Desktop', SKILL_DIR_NAME),
    join(homedir(), 'Documents', SKILL_DIR_NAME),
  ].filter(Boolean) as string[];

  return [...new Set(roots.map(p => resolve(p)))];
}

function looksLikeUiUxSkillRoot(rootDir: string): boolean {
  return (
    existsSync(join(rootDir, 'brand', 'references')) ||
    existsSync(join(rootDir, 'design-system', 'references')) ||
    existsSync(join(rootDir, '.claude', 'skills'))
  );
}

export function findUiUxSkillRoot(options?: { rootDir?: string; cwd?: string }): string | null {
  if (options?.rootDir) {
    const root = resolve(options.rootDir);
    return existsSync(root) && looksLikeUiUxSkillRoot(root) ? root : null;
  }

  for (const root of candidateSkillRoots(options?.cwd)) {
    if (existsSync(root) && looksLikeUiUxSkillRoot(root)) return root;
  }

  return null;
}

function readReference(rootDir: string, relativePath: string): UiUxReference | null {
  const absolutePath = resolve(rootDir, relativePath);
  if (!absolutePath.startsWith(rootDir) || !existsSync(absolutePath)) return null;
  const content = readFileSync(absolutePath, 'utf-8').slice(0, MAX_REFERENCE_CHARS);
  return {
    label: relativePath.replace(/\\/g, '/'),
    relativePath: relative(rootDir, absolutePath).replace(/\\/g, '/'),
    absolutePath,
    content,
  };
}

function collectValidationScripts(rootDir: string): UiUxValidationScript[] {
  const scripts: UiUxValidationScript[] = [];
  const seen = new Set<string>();

  const visit = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      const absolutePath = join(dir, entry);
      const rel = relative(rootDir, absolutePath);
      if (rel.startsWith('..') || isAbsolute(rel)) continue;
      const stats = statSync(absolutePath);
      if (stats.isDirectory()) {
        if (['node_modules', '.git', 'dist', 'build', '__pycache__'].includes(entry)) continue;
        visit(absolutePath);
        continue;
      }
      if (!stats.isFile()) continue;
      const ext = extname(entry).toLowerCase();
      const runner = ext === '.py' ? 'python' : ['.cjs', '.mjs', '.js'].includes(ext) ? 'node' : null;
      if (!runner) continue;
      if (!/valid|lint|check|audit|test|verify|contrast|accessib|theme|slide/i.test(entry)) continue;
      if (seen.has(absolutePath)) continue;
      seen.add(absolutePath);
      scripts.push({
        relativePath: rel.replace(/\\/g, '/'),
        absolutePath,
        runner,
      });
    }
  };

  for (const subdir of SCANNED_SKILL_SUBDIRS) {
    visit(join(rootDir, subdir));
  }

  return scripts;
}

export function loadUiUxBrainContext(options?: { rootDir?: string; cwd?: string }): UiUxBrainContext {
  const rootDir = findUiUxSkillRoot(options);
  if (!rootDir) {
    return {
      available: false,
      rootDir: null,
      prompt: '',
      references: [],
      validationScripts: [],
      missingReferences: PROMPT_REFERENCES,
      reason: `${SKILL_DIR_NAME} was not found. Set HYSA_UI_UX_SKILL_DIR to enable it.`,
    };
  }

  const references: UiUxReference[] = [];
  const missingReferences: string[] = [];
  for (const ref of PROMPT_REFERENCES) {
    const loaded = readReference(rootDir, ref);
    if (loaded) references.push(loaded);
    else missingReferences.push(ref);
  }

  const prompt = references.length > 0
    ? [
        '',
        '## UI/UX Pro Max Brain',
        `Loaded from: ${rootDir}`,
        'When the user asks for frontend, UI, UX, visual design, layout, styling, Tailwind, component, website, dashboard, slide, or interface work, treat the following references as strict product-design context.',
        'Apply these rules before writing code, reviewing UI, or proposing visual changes. Prefer the project design system and preserve accessibility, responsive behavior, and brand consistency.',
        ...references.map(ref => `\n### ${ref.label}\n${ref.content}`),
      ].join('\n')
    : '';

  return {
    available: prompt.length > 0,
    rootDir,
    prompt,
    references,
    validationScripts: collectValidationScripts(rootDir),
    missingReferences,
  };
}

export function shouldInjectUiUxBrain(userText: string, taskKind?: TaskKind): boolean {
  const text = userText.trim();
  if (!text) return false;

  const uiPattern = /\b(?:ui|ux|frontend|front-end|react|vue|svelte|component|tailwind|css|html|style|styling|layout|responsive|accessibility|a11y|website|web\s+app|landing\s+page|dashboard|form|modal|screen|page|navbar|sidebar|theme|brand|visual|design\s+system|design|slides?|presentation)\b/i;
  const buildPattern = /\b(?:build|create|generate|make|design|redesign|improve|polish|implement|add|update|fix|review)\b/i;
  const uiTask = taskKind && ['code_edit', 'coding_qa', 'planning', 'project_scan', 'long_context', 'long_reasoning', 'code_review'].includes(taskKind);

  return uiPattern.test(text) && (buildPattern.test(text) || !!uiTask);
}

export function appendUiUxSystemPrompt(
  systemPrompt: string,
  input: { userText: string; taskKind?: TaskKind; rootDir?: string },
): string {
  if (!shouldInjectUiUxBrain(input.userText, input.taskKind)) return systemPrompt;
  const brain = loadUiUxBrainContext({ rootDir: input.rootDir });
  if (!brain.available) return systemPrompt;
  return `${systemPrompt}\n${brain.prompt}`;
}

function runScript(script: UiUxValidationScript, cwd: string, timeoutMs: number): Promise<UiUxValidationResult> {
  const started = Date.now();
  const command = script.runner === 'node' ? process.execPath : (process.env.PYTHON || 'python');
  const args = script.runner === 'node' ? [script.absolutePath] : [script.absolutePath];

  return new Promise(resolveResult => {
    const child = spawn(command, args, {
      cwd,
      windowsHide: true,
      shell: false,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      stdout = (stdout + chunk.toString()).slice(-MAX_SCRIPT_OUTPUT_CHARS);
    });
    child.stderr.on('data', chunk => {
      stderr = (stderr + chunk.toString()).slice(-MAX_SCRIPT_OUTPUT_CHARS);
    });
    child.on('error', err => {
      clearTimeout(timer);
      resolveResult({
        script,
        passed: false,
        exitCode: null,
        timedOut,
        stdout,
        stderr,
        durationMs: Date.now() - started,
        error: err.message,
      });
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolveResult({
        script,
        passed: code === 0 && !timedOut,
        exitCode: code,
        timedOut,
        stdout,
        stderr,
        durationMs: Date.now() - started,
      });
    });
  });
}

export async function runUiUxValidation(options?: {
  rootDir?: string;
  cwd?: string;
  timeoutMs?: number;
  scripts?: string[];
}): Promise<UiUxValidationSummary> {
  const brain = loadUiUxBrainContext({ rootDir: options?.rootDir, cwd: options?.cwd });
  if (!brain.rootDir) {
    return {
      available: false,
      rootDir: null,
      passed: false,
      results: [],
      skippedReason: brain.reason,
    };
  }

  const selected = options?.scripts?.length
    ? brain.validationScripts.filter(script => options.scripts!.includes(script.relativePath) || options.scripts!.includes(script.absolutePath))
    : brain.validationScripts;

  if (selected.length === 0) {
    return {
      available: true,
      rootDir: brain.rootDir,
      passed: true,
      results: [],
      skippedReason: 'No UI/UX validation scripts were found.',
    };
  }

  const results: UiUxValidationResult[] = [];
  for (const script of selected) {
    results.push(await runScript(script, options?.cwd || process.cwd(), options?.timeoutMs || DEFAULT_VALIDATION_TIMEOUT_MS));
  }

  return {
    available: true,
    rootDir: brain.rootDir,
    passed: results.every(result => result.passed),
    results,
  };
}
