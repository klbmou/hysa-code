export type OrchestrationTaskKind =
  | 'simple_chat'
  | 'code_review'
  | 'search'
  | 'planning'
  | 'long_context'
  | 'debugging'
  | 'general_qa'
  | 'coding_qa'
  | 'code_edit'
  | 'project_scan'
  | 'web_research'
  | 'browser_task'
  | 'image_vision'
  | 'skill_task'
  | 'long_reasoning'
  | 'arabic_explanation'
  | 'debug_error'
  | 'code_explain'
  | 'unknown';

export interface OrchestrationPlan {
  taskKind: string;
  workerRoles: string[];
  messages?: { role: string; content: string }[];
  requiredCapabilities?: string[];
}
