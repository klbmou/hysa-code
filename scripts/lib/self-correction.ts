/**
 * self-correction.ts — Validation-and-retry wrapper for the HYSA IQ benchmark.
 *
 * Wraps live code generation with a self-correction loop:
 *   Step A — generate code via the live 9Router gateway.
 *   Step B — extract files and validate (JS syntax + required UI bindings /
 *            error boundary in index.html).
 *   Step C — if validation fails, build a `[REFLECTION/FIX REQUIRED]` prompt
 *            that carries the failure details AND the model's previous (flawed)
 *            output, then query the model again with that feedback.
 *   Step D — retries capped at MAX_SELF_CORRECT_ATTEMPTS per test case.
 *
 * Pure and deterministic: `runCorrectionLoop` takes an injected `fetch` +
 * `extract`, so unit tests can drive it with fake responses (no network).
 */
import * as ts from 'typescript';

/** Cap on correction cycles per test case (attempt 0 = initial generation). */
export const MAX_SELF_CORRECT_ATTEMPTS = 3;

export interface CaseFile {
  name: string;
  content: string;
}

export interface ValidationResult {
  ok: boolean;
  issues: string[];
}

/** Source-level range helper for readable syntax error line numbers. */
function firstErrorLine(diag: ts.Diagnostic): number {
  if (!diag.file || diag.start === undefined) return 0;
  return diag.file.getLineAndCharacterOfPosition(diag.start).line + 1;
}

/**
 * In-memory JS syntax check via TypeScript transpile (no temp files).
 * Catches syntax errors (unbalanced braces, malformed statements); semantic
 * type errors are outside scope for loose model output.
 */
export function syntaxCheck(code: string): { ok: boolean; firstError: string } {
  const out = ts.transpileModule(code, {
    fileName: 'probe.js',
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
      allowJs: true,
    },
    reportDiagnostics: true,
  });
  const errors = (out.diagnostics || []).filter(d => d.category === ts.DiagnosticCategory.Error);
  if (errors.length === 0) return { ok: true, firstError: '' };
  const first = errors[0];
  const message = typeof first.messageText === 'string' ? first.messageText : first.messageText.messageText;
  return { ok: false, firstError: `line ${firstErrorLine(first)}: ${message}` };
}

/**
 * Structural validation of a generated bundle:
 *   - non-empty file list,
 *   - an index.html entry that carries a runtime error boundary and a visible
 *     UI binding (never a headless/blank output),
 *   - every .js parses cleanly.
 */
export function validateGeneratedOutput(files: CaseFile[]): ValidationResult {
  const issues: string[] = [];
  if (files.length === 0) return { ok: false, issues: ['No files extracted from model output'] };

  const html = files.find(f => /\.html?$/i.test(f.name));
  if (!html) {
    issues.push('Missing HTML entry file (index.html) in output');
  } else {
    const c = html.content;
    if (!/hysa-error-overlay/.test(c) && !/addEventListener\(\s*['"]error['"]/.test(c)) {
      issues.push('index.html missing runtime error boundary (hysa-error-overlay)');
    }
    if (!/<script/i.test(c)) {
      issues.push('index.html has no <script> tag to run logic');
    }
    if (!/<canvas|id=|class=|input|button/.test(c)) {
      issues.push('index.html has no visible UI binding (no canvas/container/controls)');
    }
    const referenced = [...c.matchAll(/<script[^>]*src\s*=\s*["']([^"']+)["']/gi)].map(m => m[1]);
    const hasJs = files.some(f => /\.js$/i.test(f.name));
    if (referenced.length === 0 && !hasJs) {
      issues.push('No JS asset referenced by index.html or provided as a file');
    }
  }

  for (const f of files) {
    if (/\.js$/i.test(f.name)) {
      const r = syntaxCheck(f.content);
      if (!r.ok) issues.push(`${f.name}: ${r.firstError}`);
    }
  }
  return { ok: issues.length === 0, issues };
}

/**
 * Builds the `[REFLECTION/FIX REQUIRED]` user message: the validation failures
 * plus the model's previous (flawed) output, so it can diff and repair its own
 * code. The prior output is truncated to a bounded size for token safety.
 */
export function buildReflectionPrompt(previousRaw: string, issues: string[]): string {
  const bullets = issues.map(i => `- ${i}`).join('\n');
  const truncated =
    previousRaw.length > 24_000 ? previousRaw.slice(0, 24_000) + '\n…[truncated for context]' : previousRaw;
  return `[REFLECTION/FIX REQUIRED]

Your previous submission failed validation. Provide a COMPLETE corrected output using the === FILE: <name> === protocol with fenced code blocks. Do not summarize — emit the full corrected files (index.html + JS/CSS as required).

Validation issues found:
${bullets}

Your previous (flawed) output for reference:
\`\`\`text
${truncated}
\`\`\``;
}

export interface FetchResult {
  raw: string;
  live?: {
    model: string;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    durationMs: number;
  } | null;
}

export interface CorrectionHistoryEntry {
  /** 0-based generation index (0 = initial attempt without feedback). */
  attempt: number;
  rawChars: number;
  fileCount: number;
  issues: string[];
}

export interface SelfCorrectionResult {
  raw: string;
  files: CaseFile[];
  /** Number of failed→corrected cycles before passing (0 if first pass won). */
  retriesCount: number;
  history: CorrectionHistoryEntry[];
  /** Remaining issues when the retry budget was exhausted (empty on pass). */
  issues: string[];
  live: FetchResult['live'];
}

const DEFAULT_FEEDBACK = buildReflectionPrompt;

/**
 * Wraps generation with validation-and-retry.
 *
 * @param fetch   (feedback?: string) => generated raw output. The first call
 *                has no feedback; each failed attempt re-queries with the
 *                reflection prompt built from the previous flawed output.
 * @param extract raw text => extracted files (=== FILE: protocol, with any
 *                loose fallback) so validation runs on real deliverables.
 * @param validateRaw raw-text validation (e.g. mandatory HIL planning block)
 *                that runs BEFORE file extraction; its issues are combined into
 *                the same feedback as file-level issues.
 * @param buildFeedback pluggable reflection-prompt builder (defaults to the
 *                generic `[REFLECTION/FIX REQUIRED]` prompt). Consumers can
 *                route to a specialization (e.g. HIL structure recap).
 */
export async function runCorrectionLoop(opts: {
  fetch: (feedback?: string) => Promise<FetchResult>;
  extract: (raw: string) => CaseFile[];
  validate?: (files: CaseFile[]) => ValidationResult;
  validateRaw?: (raw: string) => ValidationResult;
  buildFeedback?: (previousRaw: string, issues: string[]) => string;
  maxRetries?: number;
}): Promise<SelfCorrectionResult> {
  const validate = opts.validate ?? validateGeneratedOutput;
  const validateRaw = opts.validateRaw;
  const buildFeedback = opts.buildFeedback ?? DEFAULT_FEEDBACK;
  const maxRetries = opts.maxRetries ?? MAX_SELF_CORRECT_ATTEMPTS;

  let raw = '';
  let files: CaseFile[] = [];
  let lastLive: FetchResult['live'] = null;
  let pendingIssues: string[] = [];
  let retries = 0;
  const history: CorrectionHistoryEntry[] = [];

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const feedback = attempt === 0 ? undefined : buildFeedback(raw, pendingIssues);
    const result = await opts.fetch(feedback);
    raw = result.raw;
    if (result.live) lastLive = result.live;
    const rawV = validateRaw ? validateRaw(raw) : { ok: true, issues: [] as string[] };
    files = opts.extract(raw);
    const v = validate(files);
    pendingIssues = [...rawV.issues, ...v.issues];
    const ok = rawV.ok && v.ok;
    history.push({ attempt, rawChars: raw.length, fileCount: files.length, issues: pendingIssues });
    if (ok) break;
    if (attempt < maxRetries) retries++;
  }

  return { raw, files, retriesCount: retries, history, issues: pendingIssues, live: lastLive };
}