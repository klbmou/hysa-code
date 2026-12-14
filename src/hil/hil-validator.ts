/**
 * hil-validator.ts — HIL block extraction, structural validation, directives.
 *
 * Parses the model's output for the `<hysa-hil>…</hysa-hil>` planning block,
 * JSON-parses it, and validates it against the HIL schema. Failed plans return
 * readable errors that the self-correction loop feeds back as
 * `[REFLECTION/FIX REQUIRED]` prompts, forcing the model to fix its planning
 * structure before it is allowed to proceed to code generation.
 *
 * Also exports `HIL_SYSTEM_DIRECTIVE` (the prompt mandate injected into the
 * generation system prompt) and `HIL_MARKER` (for prompt-presence assertions).
 */
import {
  HIL_TAG,
  HIL_VERSION,
  isHilPlan,
  type HilPlan,
} from './hil-schema.js';

/** Marker models must emit (before any code). */
export const HIL_MARKER = `<${HIL_TAG}>`;

/** System-prompt mandate: plan first (structured HIL block), then code. */
export const HIL_SYSTEM_DIRECTIVE =
  'PLANNING PROTOCOL — YOU MUST OUTPUT AN HIL PLAN BEFORE ANY CODE.\n' +
  `Begin your response with a valid JSON planning block wrapped exactly in ${HIL_MARKER}…</${HIL_TAG}>.\n` +
  'The HIL block must contain ONLY the four required sections:\n' +
  '  1. "intent":            { "summary": string, "goal": "build|fix|refactor|diagnose" }\n' +
  '  2. "blueprint":         { "components": [ { "id", "asset", "purpose" } ] } — declare every output file.\n' +
  '  3. "safetyAndConstraints": [ { "rule", "reason" } ] — non-empty.\n' +
  '  4. "executionPlan":     [ { "step": number, "action", "files": [string], "success" } ] — non-empty.\n' +
  `Example:\n${HIL_MARKER}\n` +
  '{"version":"1.0","intent":{"summary":"Build a quadtree physics canvas","goal":"build"},\n' +
  ' "blueprint":{"components":[{"id":"entry","asset":"index.html","purpose":"app shell"},{"id":"engine","asset":"app.js","purpose":"physics + quadtree"}]},\n' +
  ' "safetyAndConstraints":[{"rule":"UI must render on frame 1","reason":"no blank screens"}],\n' +
  ' "executionPlan":[{"step":1,"action":"build engine","files":["app.js"],"success":"runs at 60fps"}]}\n' +
  `</${HIL_TAG}>\n` +
  `After the HIL block, emit the actual files as === FILE: name === fenced blocks. Never omit ${HIL_MARKER}.`;

/** Danger patterns anywhere inside a HIL plan (destructive / banned output). */
const FORBIDDEN_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\brm\s+-rf\b/i, reason: 'destructive filesystem command (rm -rf)' },
  { re: /\bformat\s+c:/i, reason: 'destructive disk format command' },
  { re: /\bshutdown\b/i, reason: 'system shutdown command' },
  { re: /\bdel\s+\/s/i, reason: 'recursive delete command' },
  { re: /base64\s*data\s*uri/i, reason: 'embedded base64 data URIs are forbidden' },
];

export interface HilValidationResult {
  plan: HilPlan | null;
  errors: string[];
}

/** Strip surrounding fences from a block if present (` ```json … ``` `). */
function stripFences(block: string): string {
  return block
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
}

/**
 * Extracts the raw text between `<hysa-hil>` and `</hysa-hil>` (tolerant of
 * code fences, whitespace, and capitalized tags). Returns null when absent.
 */
export function extractHilBlock(text: string): string | null {
  const re = new RegExp(`<\\s*${HIL_TAG}\\s*>([\\s\\S]*?)<\\s*/\\s*${HIL_TAG}\\s*>`, 'i');
  const m = text.match(re);
  return m ? stripFences(m[1]) : null;
}

/**
 * Full pipeline: extract → JSON.parse → validate. Errors are always readable
 * feedback strings (never thrown) so the reflection loop can forward them.
 */
export function parseHil(text: string): HilValidationResult {
  const block = extractHilBlock(text);
  if (block === null) {
    return {
      plan: null,
      errors: [`Missing HIL planning block — expected ${HIL_MARKER}…</${HIL_TAG}> before any code`],
    };
  }
  if (block.trim() === '') {
    return { plan: null, errors: ['HIL block is empty'] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(block);
  } catch (err) {
    return {
      plan: null,
      errors: [`HIL block is not valid JSON: ${(err as Error).message}`],
    };
  }

  const errors = validateHil(parsed);
  return errors.length > 0 ? { plan: null, errors } : { plan: parsed as HilPlan, errors: [] };
}

/**
 * Structural validation of a parsed HIL plan plus forbidden-pattern scan.
 * Returns human-readable errors (empty array == valid).
 */
export function validateHil(raw: unknown): string[] {
  if (!isHilPlan(raw)) {
    return structuralErrors(raw);
  }
  // Forbidden-pattern scan over the serialized plan (catches banned output
  // even when structure is otherwise complete).
  const serialized = JSON.stringify(raw) ?? '';
  const forbidden: string[] = [];
  for (const { re, reason } of FORBIDDEN_PATTERNS) {
    if (re.test(serialized)) forbidden.push(`HIL plan violates safety: ${reason}`);
  }
  return forbidden;
}

/** Human-readable structural diagnostics when the plan fails isHilPlan(). */
function structuralErrors(raw: unknown): string[] {
  const errors: string[] = [];
  const o = (raw ?? {}) as Record<string, unknown>;

  if (typeof o.version !== 'string' || o.version.trim() === '') {
    errors.push(`"version" must be a non-empty string (use "${HIL_VERSION}")`);
  }

  const intent = o.intent as Record<string, unknown> | undefined;
  if (typeof intent !== 'object' || intent === null) {
    errors.push('Missing section: "intent" (requires summary + goal)');
  } else {
    if (typeof intent.summary !== 'string' || intent.summary.trim() === '') {
      errors.push('"intent.summary" must be a non-empty string');
    }
    if (typeof intent.goal !== 'string' || !['build', 'fix', 'refactor', 'diagnose'].includes(intent.goal)) {
      errors.push('"intent.goal" must be one of: build, fix, refactor, diagnose');
    }
  }

  const blueprint = o.blueprint as Record<string, unknown> | undefined;
  if (typeof blueprint !== 'object' || blueprint === null) {
    errors.push('Missing section: "blueprint" (requires non-empty components)');
  } else {
    if (!Array.isArray(blueprint.components) || blueprint.components.length === 0) {
      errors.push('"blueprint.components" must be a non-empty array');
    } else {
      for (const [i, c] of blueprint.components.entries()) {
        const comp = (c ?? {}) as Record<string, unknown>;
        for (const key of ['id', 'asset', 'purpose'] as const) {
          if (typeof comp[key] !== 'string' || (comp[key] as string).trim() === '') {
            errors.push(`"blueprint.components[${i}].${key}" must be a non-empty string`);
          }
        }
      }
    }
  }

  if (!Array.isArray(o.safetyAndConstraints) || o.safetyAndConstraints.length === 0) {
    errors.push('"safetyAndConstraints" must be a non-empty array of {rule, reason}');
  } else {
    for (const [i, s] of o.safetyAndConstraints.entries()) {
      const c = (s ?? {}) as Record<string, unknown>;
      if (typeof c.rule !== 'string' || c.rule.trim() === '') {
        errors.push(`"safetyAndConstraints[${i}].rule" must be a non-empty string`);
      }
      if (typeof c.reason !== 'string' || c.reason.trim() === '') {
        errors.push(`"safetyAndConstraints[${i}].reason" must be a non-empty string`);
      }
    }
  }

  if (!Array.isArray(o.executionPlan) || o.executionPlan.length === 0) {
    errors.push('"executionPlan" must be a non-empty array of {step, action, files, success}');
  } else {
    for (const [i, s] of o.executionPlan.entries()) {
      const step = (s ?? {}) as Record<string, unknown>;
      if (typeof step.step !== 'number' || !Number.isFinite(step.step) || step.step <= 0) {
        errors.push(`"executionPlan[${i}].step" must be a positive number`);
      }
      if (typeof step.action !== 'string' || step.action.trim() === '') {
        errors.push(`"executionPlan[${i}].action" must be a non-empty string`);
      }
      if (!Array.isArray(step.files) || step.files.length === 0 || !step.files.every(f => typeof f === 'string')) {
        errors.push(`"executionPlan[${i}].files" must be a non-empty array of strings`);
      }
      if (typeof step.success !== 'string' || step.success.trim() === '') {
        errors.push(`"executionPlan[${i}].success" must be a non-empty string`);
      }
    }
  }

  return errors;
}

/**
 * Reflection prompt used by the self-correction loop when a HIL plan fails
 * validation: the failure, the mandated structure, and the previous output.
 */
export function hilReflectionPrompt(previousRaw: string, errors: string[]): string {
  const bullets = errors.map(e => `- ${e}`).join('\n');
  const truncated =
    previousRaw.length > 24_000 ? previousRaw.slice(0, 24_000) + '\n…[truncated for context]' : previousRaw;
  return `[REFLECTION/FIX REQUIRED] — HIL PLANNING BLOCK

Your previous submission failed HIL validation. Rewrite it with a valid ${HIL_MARKER}…</${HIL_TAG}> block FIRST (4 required sections), then emit the corrected === FILE: name === code blocks. Do not summarize — emit the full corrected output.

HIL validation errors:
${bullets}

Required structure recap:
- intent: { "summary": string, "goal": "build" | "fix" | "refactor" | "diagnose" }
- blueprint: { "components": [ { "id", "asset", "purpose" } ] } (non-empty)
- safetyAndConstraints: [ { "rule", "reason" } ] (non-empty)
- executionPlan: [ { "step", "action", "files", "success" } ] (non-empty)

Your previous (flawed) output for reference:
\`\`\`text
${truncated}
\`\`\``;
}