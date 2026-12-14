// Client helpers + types for the agent endpoints:
//   POST /api/agent/plan-tools
//   POST /api/agent/execute-tools
//   POST /api/agent/multi-step
//
// Architecture rule: the LLM proposals are made and decided by the backend.
// This client only transmits the user's explicit consent (approved/rejected
// action ids) and renders the plans/results the backend returns.

export interface AgentPlanAction {
  id: string;
  toolName: string;
  status: 'ready' | 'requires_approval' | 'blocked' | 'proposed';
  summary: string;
  reason: string;
  approvalRequired: boolean;
  blockedReason?: string;
  inputPreview: string;
}

export interface AgentPlanResponse {
  planId: string;
  planHash: string;
  actions: AgentPlanAction[];
  hasExecutableActions: boolean;
  hasBlockedActions: boolean;
}

export interface AgentActionResult {
  actionId: string;
  status: 'executed' | 'skipped' | 'blocked' | 'failed';
  summary: string;
  outputPreview?: string;
  error?: string;
}

export interface AgentExecuteResponse {
  planId: string;
  planHash: string;
  results: AgentActionResult[];
  toolContextForAi: string;
}

export type AgentDecision = 'CONTINUE' | 'COMPLETE' | 'STOP' | 'BLOCKED' | 'REPLAN';

export interface AgentMultiStepAction {
  actionId: string;
  toolName: string;
  ok: boolean;
  summary: string;
  error?: string;
}

export interface AgentObservation {
  actionId: string;
  toolName: string;
  type: string;
  detail: string;
}

export interface AgentMultiStepStep {
  iteration: number;
  decision: AgentDecision;
  executedActions: AgentMultiStepAction[];
  observations: AgentObservation[];
}

export interface AgentMultiStepResponse {
  stoppedReason: string;
  iterationsUsed: number;
  totalActions: number;
  steps: AgentMultiStepStep[];
  toolContextForAi: string;
  pendingApproval: boolean;
  blocked: boolean;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Agent API ${url} failed (${res.status}): ${text.slice(0, 300)}`);
  }
  const data = (await res.json()) as T & { ok?: boolean; error?: string };
  if (data && data.ok === false) {
    throw new Error(data.error || `Agent API ${url} rejected the request`);
  }
  return data;
}

export async function planAgentTask(message: string, sessionId?: string): Promise<AgentPlanResponse> {
  return postJson<AgentPlanResponse>('/api/agent/plan-tools', { message, sessionId });
}

export async function executeAgentPlan(
  planId: string,
  planHash: string,
  approvedActionIds: string[],
  rejectedActionIds: string[],
): Promise<AgentExecuteResponse> {
  return postJson<AgentExecuteResponse>('/api/agent/execute-tools', {
    planId,
    planHash,
    approvedActionIds,
    rejectedActionIds,
  });
}

export async function runMultiStepTask(
  message: string,
  approvedActionIds: string[] = [],
  maxIterations?: number,
): Promise<AgentMultiStepResponse> {
  return postJson<AgentMultiStepResponse>('/api/agent/multi-step', {
    message,
    source: 'web',
    approvedActionIds,
    maxIterations,
  });
}