/**
 * hil-schema.ts — HIL (HYSA Intermediate Language) structural schema.
 *
 * HIL is a structured JSON planning block that models emit BEFORE writing any
 * execution code, enforcing rule-driven planning on the generation pipeline.
 * A HIL plan has a fixed four-section shape:
 *
 *   <hysa-hil>
 *   {
 *     "version": "1.0",
 *     "intent":        { summary, goal, audience? },
 *     "blueprint":     { components[ {id, asset, purpose, dependencies?} ], dataModel?, ui? },
 *     "safetyAndConstraints": [ { rule, forbidden?, reason } ],
 *     "executionPlan": [ { step, action, files, success } ]
 *   }
 *   </hysa-hil>
 *
 * The schema is structural (runtime-validated, no JSON-schema dependency):
 * type guards produced here are consumed by `hil-validator.ts`.
 */

export const HIL_VERSION = '1.0';
export const HIL_TAG = 'hysa-hil';

/** Dispatch: what the model intends to deliver in this generation. */
export interface HilIntent {
  /** One-line, plain-language summary of the deliverable. */
  summary: string;
  goal: 'build' | 'fix' | 'refactor' | 'diagnose';
  /** Who/what the output serves (optional). */
  audience?: string;
}

/** One file/asset in the blueprint. */
export interface HilComponent {
  /** Stable identifier (slug) referenced from the execution plan. */
  id: string;
  /** Output file name, e.g. "index.html", "app.js", "style.css". */
  asset: string;
  /** Why this component exists. */
  purpose: string;
  /** Other component ids this one depends on (optional). */
  dependencies?: string[];
}

export interface HilBlueprint {
  /** Every deliverable file, declared up-front. */
  components: HilComponent[];
  /** Conceptual data structures (CRDT sets, state vectors, etc.). */
  dataModel?: string[];
  /** Explicit visual/UI bindings that prove the output renders (DOM targets). */
  ui?: string[];
}

/** A hard rule the generated code must obey. */
export interface HilSafetyConstraint {
  /** What the rule forbids/requires, human readable. */
  rule: string;
  /** Patterns this constraint prohibits (optional). */
  forbidden?: string[];
  /** Why the constraint exists. */
  reason: string;
}

export interface HilExecutionStep {
  /** 1-based ordering of the plan. */
  step: number;
  /** What gets built in this step. */
  action: string;
  /** Component ids (or file names) produced here. */
  files: string[];
  /** How the step's outcome is verified. */
  success: string;
}

/** The four-section HIL plan document. */
export interface HilPlan {
  version: string;
  intent: HilIntent;
  blueprint: HilBlueprint;
  safetyAndConstraints: HilSafetyConstraint[];
  executionPlan: HilExecutionStep[];
}

export const HIL_GOALS = ['build', 'fix', 'refactor', 'diagnose'] as const;
export type HilGoal = (typeof HIL_GOALS)[number];

/** Minimal structural type-guards (runtime, dependency-free). */

export function isHilIntent(v: unknown): v is HilIntent {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.summary === 'string' &&
    o.summary.trim().length > 0 &&
    typeof o.goal === 'string' &&
    (HIL_GOALS as readonly string[]).includes(o.goal) &&
    (o.audience === undefined || typeof o.audience === 'string')
  );
}

export function isHilComponent(v: unknown): v is HilComponent {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.id === 'string' && o.id.trim().length > 0 &&
    typeof o.asset === 'string' && o.asset.trim().length > 0 &&
    typeof o.purpose === 'string' && o.purpose.trim().length > 0 &&
    (o.dependencies === undefined ||
      (Array.isArray(o.dependencies) && o.dependencies.every(d => typeof d === 'string')))
  );
}

export function isHilBlueprint(v: unknown): v is HilBlueprint {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.components) || o.components.length === 0 || !o.components.every(isHilComponent)) {
    return false;
  }
  if (o.dataModel !== undefined && !(Array.isArray(o.dataModel) && o.dataModel.every(d => typeof d === 'string'))) {
    return false;
  }
  if (o.ui !== undefined && !(Array.isArray(o.ui) && o.ui.every(u => typeof u === 'string'))) {
    return false;
  }
  return true;
}

export function isHilSafetyConstraint(v: unknown): v is HilSafetyConstraint {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.rule === 'string' && o.rule.trim().length > 0 &&
    typeof o.reason === 'string' && o.reason.trim().length > 0 &&
    (o.forbidden === undefined ||
      (Array.isArray(o.forbidden) && o.forbidden.every(f => typeof f === 'string')))
  );
}

export function isHilExecutionStep(v: unknown): v is HilExecutionStep {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.step === 'number' && Number.isFinite(o.step) && o.step > 0 &&
    typeof o.action === 'string' && o.action.trim().length > 0 &&
    Array.isArray(o.files) && o.files.length > 0 && o.files.every(f => typeof f === 'string') &&
    typeof o.success === 'string' && o.success.trim().length > 0
  );
}

export function isHilPlan(v: unknown): v is HilPlan {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.version === 'string' &&
    isHilIntent(o.intent) &&
    isHilBlueprint(o.blueprint) &&
    Array.isArray(o.safetyAndConstraints) &&
    o.safetyAndConstraints.length > 0 &&
    o.safetyAndConstraints.every(isHilSafetyConstraint) &&
    Array.isArray(o.executionPlan) &&
    o.executionPlan.length > 0 &&
    o.executionPlan.every(isHilExecutionStep)
  );
}