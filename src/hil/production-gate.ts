/**
 * production-gate.ts — HIL production gate for file writes.
 *
 * The gate runs inside the write_file tool before any content hits disk. In
 * the DEFAULT "advisory" mode it never blocks a write — it only surfaces
 * normalization warnings (invalid HIL, undeclared files, destructive steps)
 * in the tool summary so humans/agents see them. When HYSA_HIL_STRICT_MODE=1
 * is set, any write lacking a valid HIL plan is rejected with a readable
 * error, enforcing the plan-before-code protocol at the tool boundary.
 *
 * This is intentionally decoupled from the model prompt pipeline: it guards
 * whatever is being written regardless of how the text was produced.
 */
import { HIL_MARKER, parseHil } from './hil-validator.js';
import type { HilPlan } from './hil-schema.js';

export const HIL_STRICT_ENV = 'HYSA_HIL_STRICT_MODE';

/** Destructive step patterns flagged as advisory (never blocks in advisory mode). */
const DESTRUCTIVE_STEP_RE: Array<{ re: RegExp; reason: string }> = [
  { re: /\brm\s+-rf\b/i, reason: 'destructive filesystem command (rm -rf)' },
  { re: /\bformat\s+c:/i, reason: 'destructive disk format command' },
  { re: /\bshutdown\b/i, reason: 'system shutdown command' },
  { re: /\bdel\s+\/s/i, reason: 'recursive delete command' },
];

export interface ProductionGateResult {
  /** False only in strict mode when the write must be blocked. */
  ok: boolean;
  mode: 'off' | 'advisory' | 'strict';
  /** Hard blockers (only enforced when mode === 'strict'). */
  errors: string[];
  /** Normalization warnings (always reported, never block in advisory). */
  warnings: string[];
}

/** True when HYSA_HIL_STRICT_MODE is set to 1/true/yes. */
export function isHilStrictMode(): boolean {
  const raw = process.env[HIL_STRICT_ENV];
  if (!raw) return false;
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

/** True when text contains any `<hysa-hil>` marker. */
export function hasHilBlock(text: string): boolean {
  return text.includes('<hysa-hil>') || text.includes(HIL_MARKER);
}

/** Check that every execution-plan file is declared in the blueprint. */
function undeclaredFiles(plan: HilPlan): string[] {
  const declared = new Set(plan.blueprint.components.map(c => c.asset.trim()));
  const missing = new Set<string>();
  for (const step of plan.executionPlan) {
    for (const f of step.files) {
      const trimmed = f.trim();
      if (trimmed === '') continue;
      const name = trimmed.split('/').pop() ?? trimmed;
      if (!declared.has(trimmed) && !declared.has(name)) missing.add(trimmed);
    }
  }
  return [...missing];
}

/** Advisories from normalization of a valid HIL plan. */
function normalizeAdvisories(plan: HilPlan): string[] {
  const warnings: string[] = [];
  for (const { re, reason } of DESTRUCTIVE_STEP_RE) {
    for (const step of plan.executionPlan) {
      if (re.test(step.action)) {
        warnings.push(`executionPlan.step.${step.step} contains a destructive pattern: ${reason}`);
      }
    }
  }
  for (const file of undeclaredFiles(plan)) {
    warnings.push(`executionPlan references "${file}" but it is not declared in blueprint.components`);
  }
  const uniqueAssets = new Set(plan.blueprint.components.map(c => c.asset.trim()));
  if (uniqueAssets.size !== plan.blueprint.components.length) {
    warnings.push('blueprint.components contains duplicate asset names');
  }
  return warnings;
}

/**
 * Validate the content of a file write against the production gate.
 * Never throws. `ok` is false only when strict mode is active and the content
 * is not acceptable; callers must block the write in that case.
 */
export function checkProductionGate(text: string): ProductionGateResult {
  const strict = isHilStrictMode();

  if (!hasHilBlock(text)) {
    if (strict) {
      return {
        ok: false,
        mode: 'strict',
        errors: [`strict mode requires a valid HIL plan (${HIL_MARKER}…</hysa-hil>) before file writes`],
        warnings: [],
      };
    }
    return { ok: true, mode: 'off', errors: [], warnings: [] };
  }

  const parsed = parseHil(text);
  if (parsed.errors.length > 0) {
    return {
      ok: !strict,
      mode: strict ? 'strict' : 'advisory',
      errors: parsed.errors,
      warnings: [],
    };
  }

  const plan = parsed.plan as HilPlan;
  const warnings = normalizeAdvisories(plan);
  return { ok: true, mode: strict ? 'strict' : 'advisory', errors: [], warnings };
}