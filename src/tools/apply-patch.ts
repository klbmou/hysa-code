import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyPatch } from 'diff';
import type { ToolDefinition } from './types.js';

export interface ApplyPatchInput {
  filePath: string;
  diff: string; // Standard unified diff
}

export const applyPatchTool: ToolDefinition<ApplyPatchInput> = {
  name: 'apply_patch',
  description: 'Applies a unified code patch to a specific file with integrity validation.',
  riskLevel: 'review',
  approvalPolicy: 'requires_approval',
  run: async (input, context) => {
    if (!input.filePath || !input.diff) {
      return { ok: false, summary: 'filePath and diff are required.' };
    }

    const absPath = resolve(context.cwd || process.cwd(), input.filePath);
    if (!existsSync(absPath)) {
      return { ok: false, summary: `File not found: ${absPath}` };
    }

    try {
      const originalContent = readFileSync(absPath, 'utf8');
      
      // Parse the unified diff and apply it
      // applyPatch takes (oldStr, uniDiff)
      const patchedContent = applyPatch(originalContent, input.diff);

      if (patchedContent === false) {
        return { ok: false, summary: 'Failed to apply patch. The diff context blocks did not match the file.' };
      }

      if (context.dryRun) {
        return {
          ok: true,
          summary: 'Dry run successful. Patch is valid and applies cleanly.'
        };
      }

      writeFileSync(absPath, patchedContent, 'utf8');
      return {
        ok: true,
        summary: `Successfully applied patch to ${input.filePath}`
      };
    } catch (err: any) {
      return {
        ok: false,
        summary: `Error applying patch: ${err.message}`
      };
    }
  }
};
