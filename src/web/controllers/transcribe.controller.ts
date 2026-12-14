import { loadConfig } from '../../config/keys.js';

export type SttProviderName = 'groq' | 'openai';

export interface SttProvider {
  name: SttProviderName;
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface TranscribeRequest {
  audio?: unknown;
  mimeType?: unknown;
  language?: unknown;
}

export interface TranscribeResult {
  status: number;
  body: Record<string, unknown>;
}

export interface TranscribeDependencies {
  fetchImpl: typeof fetch;
  resolveSttProvider: () => SttProvider | null;
  maxAudioBytes?: number;
}

export const DEFAULT_MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 45_000;
const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const OPENAI_BASE_URL = 'https://api.openai.com/v1';
const BASE64_RE = /^[A-Za-z0-9+/\r\n]+={0,2}$/;

function loadConfigSafe() {
  try {
    return loadConfig();
  } catch {
    return null;
  }
}

function firstNonEmpty(...values: (string | undefined)[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export function resolveSttProvider(): SttProvider | null {
  const config = loadConfigSafe();
  const groqKey = firstNonEmpty(process.env.GROQ_API_KEY, config?.apiKeys?.groq);
  if (groqKey) {
    return { name: 'groq', apiKey: groqKey, baseUrl: GROQ_BASE_URL, model: 'whisper-large-v3' };
  }
  const openaiKey = firstNonEmpty(process.env.OPENAI_API_KEY, config?.apiKeys?.openai);
  if (openaiKey) {
    return { name: 'openai', apiKey: openaiKey, baseUrl: OPENAI_BASE_URL, model: 'whisper-1' };
  }
  return null;
}

function stripDataUrl(value: string): string {
  const match = /^data:[^;]+;base64,([\s\S]+)$/.exec(value);
  return match ? match[1] : value;
}

function normalizeMime(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return 'audio/m4a';
  if (typeof value !== 'string') return null;
  const mime = value.trim().toLowerCase();
  return mime.startsWith('audio/') ? mime : null;
}

function audioFileNameFor(mime: string): string {
  if (mime === 'audio/m4a' || mime === 'audio/x-m4a' || mime === 'audio/mp4') return 'recording.m4a';
  if (mime === 'audio/wav' || mime === 'audio/x-wav' || mime === 'audio/wave') return 'recording.wav';
  if (mime === 'audio/webm') return 'recording.webm';
  if (mime === 'audio/mpeg' || mime === 'audio/mp3') return 'recording.mp3';
  if (mime === 'audio/ogg' || mime === 'audio/opus') return 'recording.ogg';
  if (mime === 'audio/flac') return 'recording.flac';
  return 'recording.m4a';
}

function normalizeLanguage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const language = value.trim();
  return /^[a-z]{2}$/i.test(language) ? language.toLowerCase() : null;
}

function truncate(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function fail(status: number, code: string, error: string): TranscribeResult {
  return { status, body: { ok: false, code, error } };
}

export function createTranscribeHandler(deps: TranscribeDependencies) {
  const maxAudioBytes = deps.maxAudioBytes ?? DEFAULT_MAX_AUDIO_BYTES;

  return async function handleTranscribe(request: TranscribeRequest): Promise<TranscribeResult> {
    const rawAudio = typeof request?.audio === 'string' ? request.audio.trim() : '';
    if (!rawAudio) {
      return fail(400, 'invalid_request', 'Missing audio payload (base64 string).');
    }

    const base64 = stripDataUrl(rawAudio).replace(/\s+/g, '');
    if (!base64 || !BASE64_RE.test(base64)) {
      return fail(400, 'invalid_request', 'Audio payload is not valid base64.');
    }

    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0) {
      return fail(400, 'invalid_request', 'Audio payload is not valid base64.');
    }
    if (buffer.length > maxAudioBytes) {
      return fail(
        413,
        'audio_too_large',
        `Audio exceeds the ${Math.round(maxAudioBytes / (1024 * 1024))}MB limit.`,
      );
    }

    const mimeType = normalizeMime(request.mimeType);
    if (!mimeType) {
      return fail(400, 'invalid_request', 'mimeType must be an audio/* value.');
    }

    const provider = deps.resolveSttProvider();
    if (!provider) {
      return fail(
        501,
        'no_stt_provider',
        'No speech-to-text provider configured. Set GROQ_API_KEY or OPENAI_API_KEY on the HYSA server.',
      );
    }

    try {
      const form = new FormData();
      form.append('file', new Blob([buffer], { type: mimeType }), audioFileNameFor(mimeType));
      form.append('model', provider.model);
      form.append('response_format', 'json');
      const language = normalizeLanguage(request.language);
      if (language) form.append('language', language);

      const res = await deps.fetchImpl(`${provider.baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${provider.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      const payloadText = await res.text();
      if (!res.ok) {
        return fail(
          502,
          'transcription_failed',
          `Transcription provider error (${res.status}): ${truncate(payloadText, 300)}`,
        );
      }

      let parsed: { text?: unknown } = {};
      try {
        parsed = JSON.parse(payloadText) as { text?: unknown };
      } catch {
        // fall through to empty-text handling
      }
      const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
      if (!text) {
        return fail(502, 'transcription_failed', 'Transcription provider returned an empty result.');
      }

      return { status: 200, body: { ok: true, text, provider: provider.name, model: provider.model } };
    } catch (err: unknown) {
      const e = err as Error;
      const message =
        e.name === 'TimeoutError' || e.name === 'AbortError'
          ? 'Transcription request timed out.'
          : e.message || 'Transcription request failed.';
      return fail(502, 'transcription_failed', message);
    }
  };
}

export const handleTranscribe = createTranscribeHandler({
  fetchImpl: fetch,
  resolveSttProvider,
});
