export interface PendingAgentAction {
  actionId: string;
  tool: 'replace_block' | 'write_file';
  path: string;
  targetSnippet: string;
  replacementSnippet: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: number;
  resolve?: (approved: boolean) => void;
}

const pendingActions = new Map<string, PendingAgentAction>();

export function createPendingAction(params: {
  tool: 'replace_block' | 'write_file';
  path: string;
  targetSnippet: string;
  replacementSnippet: string;
}): { action: PendingAgentAction; promise: Promise<boolean> } {
  const actionId = `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  let resolver!: (approved: boolean) => void;
  const promise = new Promise<boolean>((res) => {
    resolver = res;
  });

  const action: PendingAgentAction = {
    actionId,
    tool: params.tool,
    path: params.path,
    targetSnippet: params.targetSnippet,
    replacementSnippet: params.replacementSnippet,
    status: 'pending',
    createdAt: Date.now(),
    resolve: resolver,
  };

  pendingActions.set(actionId, action);
  return { action, promise };
}

export function getPendingAction(actionId: string): PendingAgentAction | undefined {
  return pendingActions.get(actionId);
}

export function listPendingActions(): PendingAgentAction[] {
  return Array.from(pendingActions.values());
}

export function resolvePendingAction(actionId: string, approved: boolean): { ok: boolean; action?: PendingAgentAction; error?: string } {
  const action = pendingActions.get(actionId);
  if (!action) {
    return { ok: false, error: `Action "${actionId}" not found or already resolved` };
  }
  if (action.status !== 'pending') {
    return { ok: false, error: `Action "${actionId}" is already ${action.status}` };
  }

  action.status = approved ? 'approved' : 'rejected';
  if (action.resolve) {
    action.resolve(approved);
  }
  return { ok: true, action };
}

export function clearPendingActions(): void {
  pendingActions.clear();
}
