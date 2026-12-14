import { loadConfig, ROUTER_AUTO_MODEL } from '../config/keys.js';
import type { HysaConfig } from '../config/keys.js';

/**
 * Routed image generation.
 *
 * HYSA generates images by sending a REAL API request to the 9Router gateway
 * (POST <NINEROUTER_URL>/v1/images/generations) and WAITS for the actual data.
 *
 * The result is delivered as a base64 data URL when possible so the frontend
 * renders the image instantly inline — never a broken external link.
 *
 * 9Router is the ONLY allowed backend. The model we send is either a dedicated
 * image model (HYSA_IMAGE_MODEL) or the router's auto-routing token so 9Router
 * picks its best currently-credentialed image connector. We never send the
 * active chat text model (deepseek, gemini, etc.) — 9Router drops image
 * requests sent with a text model, which is exactly why image traffic never
 * registered on the dashboard.
 *
 * If 9Router fails or is unconfigured, a strict error is returned. There are no
 * external/no-auth fallbacks (no direct OpenAI, no Pollinations).
 */

export interface RoutedImageResult {
  /** Preferred URL for rendering — a base64 data URL when bytes were obtained. */
  imageUrl?: string;
  /** Raw base64 data URL (present when we fetched real bytes). */
  imageDataUrl?: string;
  model?: string;
  provider?: string;
  error?: string;
  durationMs?: number;
}

const IMAGE_API_TIMEOUT_MS = 45000;
const IMAGE_DOWNLOAD_TIMEOUT_MS = 20000;

// When no dedicated image model is configured, we do NOT force a specific
// vendor model (e.g. dall-e-3). 9Router is a Smart Router/Aggregator with its
// own internal providers (Cloudflare, Gemini, Stability, etc.) that auto-route
// image requests. Passing the router's auto-routing token lets 9Router choose
// the best currently-credentialed image connector, so the user never has to
// hardcode an image model in .env.
const DEFAULT_IMAGE_MODEL = ROUTER_AUTO_MODEL; // 'auto' — let 9Router auto-route

// Defense-in-depth guard. 9Router is the only backend, but if a misbehaving
// proxy ever returned a banned host (e.g. Pollinations) we reject it on sight
// rather than hand it to the browser.
const BANNED_IMAGE_HOST_PATTERNS = [
  /image\.pollinations\.ai/i,
  /pollinations\.ai/i,
];

// A text/chat model won't generate images and 9Router drops such payloads.
// Guard so we never accidentally send a text model to the image endpoint.
// NOTE: no /g flag — .test() must be stateless/deterministic.
const KNOWN_TEXT_MODEL_HINTS = /deepseek|gemini|claude|gpt-4o-mini|gpt-4o\b|llama|qwen|mistral|grok|nano-|chat/i;

type ImageConfigShape = Pick<HysaConfig, 'ninerouterRootUrl' | 'ninerouterBaseUrl' | 'openaiRouterBaseUrl' | 'apiKeys'>;

interface ImageProviderCandidate {
  provider: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
}

// Resolve the single 9Router candidate. The backend base URL and key are read
// from BOTH environment variables AND the config manager, matching how the rest
// of the app resolves its 9Router/Router endpoint. The app may store the 9Router
// under `NINEROUTER_URL`/`ninerouterBaseUrl` OR under the OpenAI-Router fields
// (`openaiRouterBaseUrl`) — both point at the same gateway. Priority order:
//   1. NINEROUTER_URL env + NINEROUTER_API_KEY env
//   2. config.ninerouterRootUrl / config.ninerouterBaseUrl + config.apiKeys.ninerouter
//   3. HYSA_OPENAI_ROUTER_BASE_URL env / config.openaiRouterBaseUrl + apiKeys.openai_router
// The image model comes ONLY from the dedicated image model env var
// (HYSA_IMAGE_MODEL). When unset we default to the router's auto-routing token
// ("auto") so 9Router picks the best currently-credentialed image connector —
// never a hardcoded vendor model, and never the active chat text model
// (NINEROUTER_MODEL). If the configured image model looks like a text model,
// reset to auto-routing.
function resolveCandidate(config: ImageConfigShape): ImageProviderCandidate | null {
  const envUrl = process.env.NINEROUTER_URL?.replace(/\/+$/, '');
  const cfgUrl = (
    config.ninerouterBaseUrl ||
    config.ninerouterRootUrl ||
    config.openaiRouterBaseUrl
  )?.replace(/\/+$/, '');
  const openAiRouterEnvUrl = process.env.HYSA_OPENAI_ROUTER_BASE_URL?.replace(/\/+$/, '');

  const nrBase = envUrl || cfgUrl || openAiRouterEnvUrl;
  if (nrBase) {
    const key = process.env.NINEROUTER_API_KEY?.trim()
      || config.apiKeys?.ninerouter
      || config.apiKeys?.openai_router;

    let imageModel = process.env.HYSA_IMAGE_MODEL?.trim() || DEFAULT_IMAGE_MODEL;
    if (KNOWN_TEXT_MODEL_HINTS.test(imageModel)) {
      console.log(`[ImageGen] Rejecting text-looking image model "${imageModel}" — using default image model "${DEFAULT_IMAGE_MODEL}"`);
      imageModel = DEFAULT_IMAGE_MODEL;
    }

    return {
      provider: '9Router',
      baseUrl: nrBase,
      apiKey: key,
      model: imageModel,
    };
  }

  console.log(
    `[ImageGen] No 9Router base URL found. Checked: env NINEROUTER_URL=${String(process.env.NINEROUTER_URL)} | config.ninerouterRootUrl=${String(config.ninerouterRootUrl)} | config.ninerouterBaseUrl=${String(config.ninerouterBaseUrl)} | config.openaiRouterBaseUrl=${String(config.openaiRouterBaseUrl)} | env HYSA_OPENAI_ROUTER_BASE_URL=${String(openAiRouterEnvUrl)}`,
  );
  return null;
}

async function callImagesGenerations(
  candidate: ImageProviderCandidate,
  prompt: string,
): Promise<{ dataUrl?: string; url?: string; error?: string }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), IMAGE_API_TIMEOUT_MS);
  timeoutId.unref?.();
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (candidate.apiKey) headers['Authorization'] = `Bearer ${candidate.apiKey}`;

    console.log(`[WebImage] POST ${candidate.baseUrl}/images/generations (model=${candidate.model})`);
    const res = await fetch(`${candidate.baseUrl}/images/generations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: candidate.model,
        prompt,
        n: 1,
        size: '1024x1024',
      }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      console.log(`[WebImage] ${candidate.provider} returned ${res.status}: ${bodyText.slice(0, 220)}`);
      return { error: `${candidate.provider} image endpoint returned ${res.status}` };
    }

    const data = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }>; error?: { message?: string } };
    const item = data?.data?.[0];
    if (!item) {
      const apiErr = data?.error?.message || 'no image data in response';
      console.log(`[WebImage] ${candidate.provider} → ${apiErr}`);
      return { error: `${candidate.provider}: ${apiErr}` };
    }

    if (item.b64_json) {
      const dataUrl = `data:image/png;base64,${item.b64_json}`;
      console.log(`[WebImage] ${candidate.provider} OK (base64 ${(item.b64_json.length / 1024).toFixed(0)} KB)`);
      return { dataUrl };
    }

    if (item.url) {
      const candidateUrl = item.url;
      if (BANNED_IMAGE_HOST_PATTERNS.some(re => re.test(candidateUrl))) {
        console.log(`[WebImage] ${candidate.provider} returned a banned image host — rejected (no pollinations fallback allowed)`);
        return { error: `${candidate.provider} returned a non-allowed image host` };
      }
      return { url: candidateUrl };
    }

    return { error: `${candidate.provider}: unexpected image payload` };
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    const msg = (err as Error).message;
    console.log(`[WebImage] ${candidate.provider} request failed: ${msg}`);
    return { error: `${candidate.provider} request failed: ${msg}` };
  }
}

async function downloadAsDataUrl(url: string, label: string): Promise<{ dataUrl?: string; error?: string }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), IMAGE_DOWNLOAD_TIMEOUT_MS);
  timeoutId.unref?.();
  try {
    if (BANNED_IMAGE_HOST_PATTERNS.some(re => re.test(url))) {
      return { error: `${label} returned a banned image host (blocked)` };
    }
    const res = await fetch(url, {
      headers: {
        'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        'User-Agent': 'Mozilla/5.0 HYSA-Web-ImageProxy/1.0',
      },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!res.ok) return { error: `${label} download returned ${res.status}` };
    const contentType = res.headers.get('content-type') || 'image/png';
    if (!contentType.startsWith('image/')) return { error: `${label} returned non-image content-type` };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1000) return { error: `${label} returned an empty/small body (${buf.length} bytes)` };
    const dataUrl = `data:${contentType};base64,${buf.toString('base64')}`;
    console.log(`[WebImage] ${label} OK (${(buf.length / 1024).toFixed(0)} KB, ${contentType})`);
    return { dataUrl };
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    return { error: `${label} download failed: ${(err as Error).message}` };
  }
}

/**
 * Generate an image by sending a real request to the configured provider chain
 * (9Router first) and WAITING for the actual image data. Returns a base64 data
 * URL when bytes were obtained so the frontend can render the image instantly.
 */
export async function generateImage(prompt: string): Promise<RoutedImageResult> {
  const start = Date.now();
  const cleanPrompt = (prompt || '').trim();
  if (!cleanPrompt) return { error: 'Missing image prompt', durationMs: 0 };

  let config: ImageConfigShape;
  try {
    config = loadConfig() ?? ({ apiKeys: {} } as ImageConfigShape);
  } catch {
    config = { apiKeys: {} } as ImageConfigShape;
  }

  const candidate = resolveCandidate(config);
  if (!candidate) {
    console.log('[ImageGen] Guard: no 9Router image provider configured — returning error to UI.');
    return { error: 'No image provider configured (set NINEROUTER_URL)', durationMs: Date.now() - start };
  }

  console.log(`[ImageGen] Attempting 9Router at: ${candidate.baseUrl} | Model: ${candidate.model} | prompt: "${cleanPrompt.slice(0, 80)}"`);
  const attempt = await callImagesGenerations(candidate, cleanPrompt);
  if (attempt.dataUrl) {
    return {
      imageUrl: attempt.dataUrl,
      imageDataUrl: attempt.dataUrl,
      model: candidate.model,
      provider: candidate.provider,
      durationMs: Date.now() - start,
    };
  }
  if (attempt.url) {
    // Fetch the real bytes so the result is guaranteed to render inline.
    const fetched = await downloadAsDataUrl(attempt.url, candidate.provider);
    if (fetched.dataUrl) {
      return {
        imageUrl: fetched.dataUrl,
        imageDataUrl: fetched.dataUrl,
        model: candidate.model,
        provider: candidate.provider,
        durationMs: Date.now() - start,
      };
    }
    console.log(`[WebImage] ${candidate.provider} URL download failed: ${fetched.error}`);
  } else {
    console.log(`[WebImage] ${candidate.provider} attempt failed: ${attempt.error}`);
  }

  return { error: attempt.error || '9Router could not generate the image', durationMs: Date.now() - start };
}