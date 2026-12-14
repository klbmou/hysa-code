/**
 * Browser-side Nagham API client.
 *
 * Talks ONLY to the isolated Nagham surface (/api/nagham/*). It never sends a
 * system prompt, an app field, or an API key: the persona is resolved
 * server-side from the route (same-origin local UI) or the key (tunnel).
 */

export const NAGHAM_CHAT_ENDPOINT = '/api/nagham/chat';
export const NAGHAM_STREAM_ENDPOINT = '/api/nagham/stream';

export const NAGHAM_OFFLINE_MESSAGE = 'نغم غير متصلة الآن، حاول لاحقًا.';
export const NAGHAM_EMPTY_MESSAGE = 'لم يصلني رد هذه المرة. أعيدي السؤال من فضلك.';

export interface NaghamApiErrorBody {
  ok?: boolean;
  error?: string;
  message?: string;
  requestId?: string;
}

export interface AskNaghamOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function friendlyForStatus(status: number): string {
  if (status === 401 || status === 403) return 'لا أستطيع الوصول الآن. تأكدي أن المفتاح صحيح.';
  if (status === 429) return 'طلبات كثيرة بسرعة. انتظر لحظة قصيرة ثم جرّب مرة أخرى.';
  if (status === 413) return 'الرسالة طويلة جدًا. اختصريها قليلًا.';
  if (status === 503 || status === 504) return 'الخدمة غير متاحة مؤقتًا. جرّب بعد قليل.';
  return 'حدث خطأ غير متوقع. جرّب مرة أخرى بعد لحظة.';
}

/** Turn an API error body into one friendly Arabic line (never a raw code). */
export function naghamFriendlyError(status: number, data: NaghamApiErrorBody | null): string {
  const base = data && typeof data.message === 'string' && data.message.trim()
    ? data.message.trim()
    : friendlyForStatus(status);
  const requestId = data?.requestId;
  return requestId ? `${base} (المرجع: ${requestId})` : base;
}

/**
 * Send one message to Nagham and return the reply text.
 *
 * - 2xx JSON: returns `message`.
 * - 4xx/5xx JSON: throws with the friendly Arabic `message` (plus request id).
 * - non-JSON (e.g. a Cloudflare 530/1033 HTML page when the PC is off) or a
 *   network failure: throws the offline message.
 */
export async function askNaghamEndpoint(message: string, options: AskNaghamOptions = {}): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchImpl(NAGHAM_CHAT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: message }] }),
      signal: options.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined,
    });
  } catch {
    throw new Error(NAGHAM_OFFLINE_MESSAGE);
  }

  const contentType = res.headers?.get?.('content-type') || '';
  if (!contentType.includes('application/json')) {
    // Cloudflare error pages are HTML, not JSON.
    throw new Error(NAGHAM_OFFLINE_MESSAGE);
  }

  const data = (await res.json().catch(() => null)) as (NaghamApiErrorBody & { answer?: string }) | null;

  if (!res.ok) {
    throw new Error(naghamFriendlyError(res.status, data));
  }

  const text = (data?.message || data?.answer || '').trim();
  if (!text) {
    throw new Error(NAGHAM_EMPTY_MESSAGE);
  }
  return text;
}
