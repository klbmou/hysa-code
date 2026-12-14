import { naghamPersona, NAGHAM_PERSONA_ID } from '../personas/nagham.js';

export const NAGHAM_APP_ID = NAGHAM_PERSONA_ID;

export interface NaghamWorkspaceContext {
  type?: string;
  fileCount?: number;
  tree?: string;
}

export interface NaghamPromptOptions {
  userName?: string;
  workspace?: NaghamWorkspaceContext;
}

export function isNaghamClient(app: unknown): boolean {
  return typeof app === 'string' && app.trim().toLowerCase() === NAGHAM_APP_ID;
}

/**
 * Legacy entry point kept for existing callers. The persona registry is the
 * single source of truth.
 */
export function buildNaghamSystemPrompt(options: NaghamPromptOptions = {}): string {
  return naghamPersona.buildSystemPrompt({ userName: options.userName, workspace: options.workspace });
}
