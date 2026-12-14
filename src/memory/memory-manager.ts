import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { getActiveWorkspaceRoot } from '../web/workspace.js';

export interface ResolvedIssue {
  issue: string;
  solution: string;
  date: string;
}

export interface WorkspaceMemory {
  projectName: string;
  techStack: string[];
  architecturalDecisions: string[];
  resolvedIssues: ResolvedIssue[];
  customPreferences: string[];
}

export type MemoryUpdateType =
  | 'tech_stack'
  | 'architectural_rule'
  | 'resolved_bug'
  | 'preference'
  | 'project_name';

export interface WorkspaceMemoryUpdate {
  type: MemoryUpdateType;
  content?: string;
  issue?: string;
  solution?: string;
  date?: string;
}

export const MEMORY_BLOCK_TITLE = '[HYSA WORKSPACE LONG-TERM MEMORY]';
export const MEMORY_DIR_NAME = '.hysa';
export const MEMORY_FILE_NAME = 'memory.json';

export function createEmptyMemory(): WorkspaceMemory {
  return {
    projectName: '',
    techStack: [],
    architecturalDecisions: [],
    resolvedIssues: [],
    customPreferences: [],
  };
}

export function getMemoryFilePath(workspaceRoot?: string): string {
  const root = workspaceRoot || getActiveWorkspaceRoot();
  return resolve(root, MEMORY_DIR_NAME, MEMORY_FILE_NAME);
}

export function ensureMemoryFile(workspaceRoot?: string): { path: string; created: boolean } {
  const filePath = getMemoryFilePath(workspaceRoot);
  if (existsSync(filePath)) {
    return { path: filePath, created: false };
  }
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(createEmptyMemory(), null, 2), 'utf-8');
  return { path: filePath, created: true };
}

function isResolvedIssue(value: unknown): value is ResolvedIssue {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.issue === 'string' && typeof v.solution === 'string' && typeof v.date === 'string';
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
}

function normalizeMemory(parsed: unknown): WorkspaceMemory {
  if (!parsed || typeof parsed !== 'object') return createEmptyMemory();
  const p = parsed as Record<string, unknown>;
  return {
    projectName: typeof p.projectName === 'string' ? p.projectName : '',
    techStack: stringArray(p.techStack),
    architecturalDecisions: stringArray(p.architecturalDecisions),
    resolvedIssues: Array.isArray(p.resolvedIssues) ? p.resolvedIssues.filter(isResolvedIssue) : [],
    customPreferences: stringArray(p.customPreferences),
  };
}

export function readWorkspaceMemory(workspaceRoot?: string): WorkspaceMemory {
  const filePath = getMemoryFilePath(workspaceRoot);
  if (!existsSync(filePath)) return createEmptyMemory();
  try {
    return normalizeMemory(JSON.parse(readFileSync(filePath, 'utf-8')));
  } catch {
    return createEmptyMemory();
  }
}

export function saveWorkspaceMemory(memory: WorkspaceMemory, workspaceRoot?: string): void {
  const filePath = getMemoryFilePath(workspaceRoot);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(memory, null, 2), 'utf-8');
}

export function hasMemoryContent(memory: WorkspaceMemory): boolean {
  return (
    memory.projectName.trim().length > 0 ||
    memory.techStack.length > 0 ||
    memory.architecturalDecisions.length > 0 ||
    memory.resolvedIssues.length > 0 ||
    memory.customPreferences.length > 0
  );
}

export function hasWorkspaceMemory(workspaceRoot?: string): boolean {
  return hasMemoryContent(readWorkspaceMemory(workspaceRoot));
}

export function applyWorkspaceMemoryUpdate(
  update: WorkspaceMemoryUpdate,
  workspaceRoot?: string,
): WorkspaceMemory {
  const memory = readWorkspaceMemory(workspaceRoot);
  const text = (update.content || '').trim();
  switch (update.type) {
    case 'project_name':
      if (text.length > 0) memory.projectName = text;
      break;
    case 'tech_stack':
      if (text.length > 0 && !memory.techStack.includes(text)) memory.techStack.push(text);
      break;
    case 'architectural_rule':
      if (text.length > 0 && !memory.architecturalDecisions.includes(text)) {
        memory.architecturalDecisions.push(text);
      }
      break;
    case 'preference':
      if (text.length > 0 && !memory.customPreferences.includes(text)) {
        memory.customPreferences.push(text);
      }
      break;
    case 'resolved_bug': {
      const issueText = (update.issue || '').trim();
      const solutionText = (update.solution || '').trim();
      if (issueText.length > 0 && solutionText.length > 0) {
        memory.resolvedIssues.push({
          issue: issueText,
          solution: solutionText,
          date: update.date || new Date().toISOString().slice(0, 10),
        });
      }
      break;
    }
  }
  saveWorkspaceMemory(memory, workspaceRoot);
  return memory;
}

export function buildWorkspaceMemoryBlock(memory: WorkspaceMemory): string {
  const lines: string[] = [];
  if (memory.techStack.length > 0) {
    lines.push(`Project Stack: ${memory.techStack.join(', ')}`);
  }
  if (memory.architecturalDecisions.length > 0) {
    lines.push(`Architectural Rules: ${memory.architecturalDecisions.join(' | ')}`);
  }
  if (memory.resolvedIssues.length > 0) {
    const fixes = memory.resolvedIssues
      .map(r => `${r.issue}: ${r.solution}${r.date ? ` (${r.date})` : ''}`)
      .join(' | ');
    lines.push(`Known Past Fixes: ${fixes}`);
  }
  if (lines.length === 0) return '';
  return [MEMORY_BLOCK_TITLE, ...lines].join('\n');
}

export function injectWorkspaceMemory(prompt: string, workspaceRoot?: string): string {
  const block = buildWorkspaceMemoryBlock(readWorkspaceMemory(workspaceRoot));
  if (!block) return prompt;
  return `${prompt}\n\n${block}`;
}