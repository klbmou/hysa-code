export interface VerificationCommand {
  kind: string;
  command: string;
  timeoutMs?: number;
}

export interface VerificationPlan {
  taskKind: string;
  commands: VerificationCommand[];
}
