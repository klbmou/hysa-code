import { randomUUID } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { BrainEventKind } from './types.js';

const SECRET_PATTERN = /sk-[a-zA-Z0-9]{12,}|-----BEGIN(?: RSA)? PRIVATE KEY-----|ghp_[a-zA-Z0-9]{36}|api[-_]?key['":]?\s*['"][a-zA-Z0-9_\-]{16,}/gi;
const REDACTED = '[REDACTED]';

export interface WebSession {
  sessionId: string;
  createdAt: string;
  messageCount: number;
}

const sessions = new Map<string, WebSession>();
let sessionCounter = 0;

export function createWebSessionId(): string {
  return `ws_${Date.now()}_${randomUUID().slice(0, 8)}`;
}

function hasSecrets(text: string): boolean {
  SECRET_PATTERN.lastIndex = 0;
  return SECRET_PATTERN.test(text);
}

function truncateHeadTail(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const marker = '\n... [truncated] ...\n';
  const overhead = marker.length;
  const available = maxLen - overhead;
  if (available <= 0) return '... [truncated] ...';
  const head = Math.floor(available * 0.6);
  const tail = available - head;
  return text.slice(0, head) + marker + text.slice(-tail);
}

export function summarizeMessageForMemory(text: string, maxLen = 500): string {
  const trimmed = (text || '').trim();
  if (!trimmed) return '';
  if (hasSecrets(trimmed)) return REDACTED;
  return truncateHeadTail(trimmed, maxLen);
}

export function summarizeAssistantResponse(text: string, maxLen = 500): string {
  const trimmed = (text || '').trim();
  if (!trimmed) return '';
  if (hasSecrets(trimmed)) return REDACTED;
  return truncateHeadTail(trimmed, maxLen);
}

export function getOrCreateWebSession(sessionId?: string): WebSession {
  if (sessionId && sessions.has(sessionId)) {
    const session = sessions.get(sessionId)!;
    session.messageCount += 1;
    return session;
  }

  const id = sessionId || createWebSessionId();
  const session: WebSession = {
    sessionId: id,
    createdAt: new Date().toISOString(),
    messageCount: 0,
  };
  sessions.set(id, session);
  sessionCounter += 1;
  return session;
}

export function getWebSessionCount(): number {
  return sessionCounter;
}

interface WebChatTurnInput {
  sessionId: string;
  userMessage: string;
  assistantResponse: string;
  taskKind?: string;
  language?: string;
  provider?: string;
  model?: string;
  usedSearch?: boolean;
  messageCount: number;
}

export async function recordWebChatTurn(input: WebChatTurnInput): Promise<void> {
  try {
    const brainDir = join(process.cwd(), '.hysa', 'brain');
    if (!existsSync(brainDir)) {
      await mkdir(brainDir, { recursive: true });
    }

    const now = new Date().toISOString();
    const tags = [input.taskKind || 'chat'];
    if (input.usedSearch) tags.push('search-used');

    const event = {
      id: `web_${Date.now()}_${randomUUID().slice(0, 8)}`,
      timestamp: now,
      kind: 'task_completed' as BrainEventKind,
      title: `Web chat: ${input.taskKind || 'general'}`,
      summary: summarizeMessageForMemory(input.userMessage, 300),
      provider: input.provider,
      model: input.model,
      tags,
      metadata: {
        sessionId: input.sessionId,
        language: input.language || 'english',
        messageCount: input.messageCount,
      },
    };

    const logLine = JSON.stringify(event) + '\n';
    await appendFile(join(brainDir, 'experience-log.jsonl'), logLine, 'utf-8');
  } catch {
    // Non-fatal write failure
  }
}
