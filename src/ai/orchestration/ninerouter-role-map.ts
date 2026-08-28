import type { OrchestrationTaskKind } from './types.js';

export function scoreNinerouterModelForPlan(
  model: string,
  taskKind: OrchestrationTaskKind,
): { score: number; reason: string } {
  const normalized = model.toLowerCase();

  if (normalized.includes('deepseek') && (taskKind === 'code_edit' || taskKind === 'coding_qa')) {
    return { score: 100, reason: 'DeepSeek preferred for coding tasks' };
  }

  if (normalized.includes('gemini') && normalized.includes('flash')) {
    return { score: 80, reason: 'Gemini Flash good balance for general tasks' };
  }

  if (normalized.includes('free')) {
    return { score: 50, reason: 'Free model fallback' };
  }

  return { score: 10, reason: 'default ranking' };
}
