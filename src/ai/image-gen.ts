import { loadConfig } from '../config/keys.js';
import type { HysaConfig } from '../config/keys.js';
import { toNinerouterApiBaseUrl } from './ninerouter.js';

/**
 * Routed image generation through 9Router.
 *
 * POST <NINEROUTER_URL>/v1/images/generations and wait for the real data. The
 * result is a base64 data URL when possible so the UI renders it inline.
 *
 * 9Router is the ONLY allowed backend. The model comes from HYSA_IMAGE_MODEL or
 * from 9Router's own image model list (/v1/models/image); we NEVER send 'auto'
 * and never send a chat text model.
 */

export type ImageErrorCode =
  | 'IMAGE_NO_BASE_URL'
  | 'IMAGE_NO_PROVIDER'
  | 'IMAGE_AUTH'
  | 'IMAGE_RATE_LIMITED'
  | 'IMAGE_TIMEOUT'
  | 'IMAGE_UPSTREAM'
  | 'IMAGE_BAD_PAYLOAD'
  | 'IMAGE_TOO_LARGE'
  | 'IMAGE_BANNED_HOST';

export interface RoutedImageResult {
  /** Preferred URL for rendering - a base64 data URL when bytes were obtained. */
  imageUrl?: string;
  /** Raw base64 data URL (present when we fetched real bytes). */
  imageDataUrl?: string;
  model?: string;
  provider?: string;
  /** Stable error code for the UI. */
  code?: ImageErrorCode;
  /** Friendly, user-facing message. */
  error?: string;
  durationMs?: number;
}

const IMAGE_API_TIMEOUT_MS = 45000;
const IMAGE_DOWNLOAD_TIMEOUT_MS = 20000;
const MAX_DATA_URL_BYTES = 6 * 1024 * 1024;

const FRIENDLY: Record<ImageErrorCode, string> = {
  IMAGE_NO_BASE_URL: 'خدمة الصور غير مهيأة. اضبط عنوان 9Router أولًا.',
  IMAGE_NO_PROVIDER: 'لا يوجد نموذج صور متاح حاليًا. جرّب لاحقًا.',
  IMAGE_AUTH: 'تعذّر الوصول إلى خدمة الصور. تحقّق من إعداد المفتاح.',
  IMAGE_RATE_LIMITED: 'طلبات كثيرة للصور. انتظر لحظة ثم جرّب مرة أخرى.',
  IMAGE_TIMEOUT: 'استغرق إنشاء الصورة وقتًا أطول من المتوقع. جرّب مرة أخرى.',
  IMAGE_UPSTREAM: 'تعذّر إنشاء الصورة الآن. جرّب مرة أخرى.',
  IMAGE_BAD_PAYLOAD: 'وصل رد غير مفهوم من خدمة الصور. جرّب مرة أخرى.',
  IMAGE_TOO_LARGE: 'الصورة الناتجة كبيرة جدًا.',
  IMAGE_BANNED_HOST: 'مصدر الصورة غير مسموح.',
};

export function friendlyImageError(code: ImageErrorCode): string {
  return FRIENDLY[code] || FRIENDLY.IMAGE_UPSTREAM;
}

// Defense-in-depth guard: 9Router is the only backend, but if a misbehaving
// proxy returned a banned host we reject it rather than hand it to the browser.
const BANNED_IMAGE_HOST_PATTERNS = [/image\.pollinations\.ai/i, /pollinations\.ai/i];

// A text/chat model won't generate images. No /g flag: .test() must be stateless.
const KNOWN_TEXT_MODEL_HINTS = /deepseek|gemini|claude|gpt-4o-mini|gpt-4o\b|llama|qwen|mistral|grok-2\b|nano-|chat/i;

type ImageConfigShape = Pick<HysaConfig, 'ninerouterRootUrl' | 'ninerouterBaseUrl' | 'openaiRouterBaseUrl' | 'apiKeys'>;

interface ImageProviderCandidate {
  baseUrl: string;
  apiKey?: string;
}

/** Resolve the 9Router API base URL (always ending in exactly one /v1). */
export function resolveImageBaseUrl(config: ImageConfigShape = { apiKeys: {} } as ImageConfigShape, env: NodeJS.ProcessEnv = process.env): string | null {
  const raw =
    env.NINEROUTER_URL ||
    env.HYSA_OPENAI_ROUTER_BASE_URL ||
    config.ninerouterBaseUrl ||
    config.ninerouterRootUrl ||
    config.openaiRouterBaseUrl;
  if (!raw || !raw.trim()) return null;
  return toNinerouterApiBaseUrl(raw);
}

function resolveCandidate(config: ImageConfigShape): ImageProviderCandidate | null {
  const baseUrl = resolveImageBaseUrl(config);
  if (!baseUrl) return null;
  const apiKey =
    process.env.NINEROUTER_API_KEY?.trim() ||
    config.apiKeys?.ninerouter ||
    config.apiKeys?.openai_router;
  return { baseUrl, apiKey };
}

// Image model discovery is cached: 9Router's /v1/models/image list.
let cachedImageModels: { baseUrl: string; models: string[]; at: number } | null = null;
const IMAGE_MODEL_CACHE_TTL_MS = 60_000;

export function clearImageModelCache(): void {
  cachedImageModels = null;
}

export async function discoverImageModels(baseUrl: string, apiKey?: string): Promise<string[]> {
  if (cachedImageModels && cachedImageModels.baseUrl === baseUrl && Date.now() - cachedImageModels.at < IMAGE_MODEL_CACHE_TTL_MS) {
    return cachedImageModels.models;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  timer.unref?.();
  try {
    const headers: Record<string, string> = {};
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    const res = await fetch(`${baseUrl}/models/image`, { headers, signal: controller.signal });
    if (!res.ok) return [];
    const json = (await res.json()) as { data?: Array<{ id?: string }> };
    const models = (json.data || []).map((m) => m.id).filter((id): id is string => typeof id === 'string' && id.length > 0);
    cachedImageModels = { baseUrl, models, at: Date.now() };
    return models;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** Resolve the image model: HYSA_IMAGE_MODEL, else the first discovered one. */
export async function resolveImageModel(baseUrl: string, apiKey?: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const configured = env.HYSA_IMAGE_MODEL?.trim();
  if (configured) {
    if (KNOWN_TEXT_MODEL_HINTS.test(configured)) return null;
    return configured;
  }
  const discovered = await discoverImageModels(baseUrl, apiKey);
  return discovered[0] || null;
}

/** Strip anything key-like and cap the length of an upstream error message. */
export function sanitizeUpstreamMessage(message: string): string {
  return (message || '')
    .replace(/sk-[a-zA-Z0-9]{8,}/g, 'sk-***')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer ***')
    .replace(/[A-Za-z]:\\[^\s"']+/g, '<path>')
    .slice(0, 160);
}

function classifyHttpStatus(status: number): ImageErrorCode {
  if (status === 401 || status === 403) return 'IMAGE_AUTH';
  if (status === 429) return 'IMAGE_RATE_LIMITED';
  if (status === 408 || status === 504) return 'IMAGE_TIMEOUT';
  return 'IMAGE_UPSTREAM';
}

async function callImagesGenerations(
  candidate: ImageProviderCandidate,
  model: string,
  prompt: string,
): Promise<{ dataUrl?: string; url?: string; code?: ImageErrorCode; detail?: string }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), IMAGE_API_TIMEOUT_MS);
  timeoutId.unref?.();
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (candidate.apiKey) headers['Authorization'] = `Bearer ${candidate.apiKey}`;

    const res = await fetch(`${candidate.baseUrl}/images/generations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, prompt, n: 1, size: '1024x1024' }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      let upstream = '';
      try {
        upstream = (JSON.parse(bodyText)?.error?.message as string) || '';
      } catch {
        upstream = bodyText;
      }
      return { code: classifyHttpStatus(res.status), detail: sanitizeUpstreamMessage(upstream || `HTTP ${res.status}`) };
    }

    const data = (await res.json().catch(() => null)) as { data?: Array<{ b64_json?: string; url?: string }> } | null;
    const item = data?.data?.[0];
    if (!item) return { code: 'IMAGE_BAD_PAYLOAD' };

    if (item.b64_json) {
      const dataUrl = `data:image/png;base64,${item.b64_json}`;
      if (dataUrl.length > MAX_DATA_URL_BYTES) return { code: 'IMAGE_TOO_LARGE' };
      return { dataUrl };
    }
    if (item.url) {
      if (BANNED_IMAGE_HOST_PATTERNS.some((re) => re.test(item.url!))) return { code: 'IMAGE_BANNED_HOST' };
      return { url: item.url };
    }
    return { code: 'IMAGE_BAD_PAYLOAD' };
  } catch (err: unknown) {
    const aborted = (err as Error)?.name === 'AbortError';
    return { code: aborted ? 'IMAGE_TIMEOUT' : 'IMAGE_UPSTREAM', detail: sanitizeUpstreamMessage((err as Error).message) };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function downloadAsDataUrl(url: string): Promise<{ dataUrl?: string; code?: ImageErrorCode }> {
  if (BANNED_IMAGE_HOST_PATTERNS.some((re) => re.test(url))) return { code: 'IMAGE_BANNED_HOST' };
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), IMAGE_DOWNLOAD_TIMEOUT_MS);
  timeoutId.unref?.();
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        'User-Agent': 'Mozilla/5.0 HYSA-Web-ImageProxy/1.0',
      },
      signal: controller.signal,
    });
    if (!res.ok) return { code: 'IMAGE_UPSTREAM' };
    const contentType = res.headers.get('content-type') || 'image/png';
    if (!contentType.startsWith('image/')) return { code: 'IMAGE_BAD_PAYLOAD' };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1000) return { code: 'IMAGE_BAD_PAYLOAD' };
    const dataUrl = `data:${contentType};base64,${buf.toString('base64')}`;
    if (dataUrl.length > MAX_DATA_URL_BYTES) return { code: 'IMAGE_TOO_LARGE' };
    return { dataUrl };
  } catch (err: unknown) {
    const aborted = (err as Error)?.name === 'AbortError';
    return { code: aborted ? 'IMAGE_TIMEOUT' : 'IMAGE_UPSTREAM' };
  } finally {
    clearTimeout(timeoutId);
  }
}

/** Status used by /api/image/status (no network call beyond cached discovery). */
export async function getImageStatus(): Promise<{ available: boolean; reason: string; model?: string; code?: ImageErrorCode }> {
  let config: ImageConfigShape;
  try {
    config = loadConfig() ?? ({ apiKeys: {} } as ImageConfigShape);
  } catch {
    config = { apiKeys: {} } as ImageConfigShape;
  }
  const candidate = resolveCandidate(config);
  if (!candidate) return { available: false, reason: friendlyImageError('IMAGE_NO_BASE_URL'), code: 'IMAGE_NO_BASE_URL' };
  const model = await resolveImageModel(candidate.baseUrl, candidate.apiKey);
  if (!model) return { available: false, reason: friendlyImageError('IMAGE_NO_PROVIDER'), code: 'IMAGE_NO_PROVIDER' };
  return { available: true, reason: 'ok', model };
}

/** Generate an image through 9Router. Returns stable codes plus a friendly message. */
export async function generateImage(prompt: string): Promise<RoutedImageResult> {
  const start = Date.now();
  const cleanPrompt = (prompt || '').trim();
  if (!cleanPrompt) {
    return { code: 'IMAGE_BAD_PAYLOAD', error: 'الطلب فارغ. اكتب وصف الصورة.', durationMs: 0 };
  }

  let config: ImageConfigShape;
  try {
    config = loadConfig() ?? ({ apiKeys: {} } as ImageConfigShape);
  } catch {
    config = { apiKeys: {} } as ImageConfigShape;
  }

  const candidate = resolveCandidate(config);
  if (!candidate) {
    return { code: 'IMAGE_NO_BASE_URL', error: friendlyImageError('IMAGE_NO_BASE_URL'), durationMs: Date.now() - start };
  }

  const model = await resolveImageModel(candidate.baseUrl, candidate.apiKey);
  if (!model) {
    return { code: 'IMAGE_NO_PROVIDER', error: friendlyImageError('IMAGE_NO_PROVIDER'), durationMs: Date.now() - start };
  }

  const attempt = await callImagesGenerations(candidate, model, cleanPrompt);
  if (attempt.dataUrl) {
    return { imageUrl: attempt.dataUrl, imageDataUrl: attempt.dataUrl, model, provider: '9Router', durationMs: Date.now() - start };
  }
  if (attempt.url) {
    const fetched = await downloadAsDataUrl(attempt.url);
    if (fetched.dataUrl) {
      return { imageUrl: fetched.dataUrl, imageDataUrl: fetched.dataUrl, model, provider: '9Router', durationMs: Date.now() - start };
    }
    return { code: fetched.code || 'IMAGE_UPSTREAM', error: friendlyImageError(fetched.code || 'IMAGE_UPSTREAM'), durationMs: Date.now() - start };
  }

  const code = attempt.code || 'IMAGE_UPSTREAM';
  return { code, error: friendlyImageError(code), durationMs: Date.now() - start };
}
