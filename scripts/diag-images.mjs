#!/usr/bin/env node
/**
 * Trimmed repeat of the image diagnostics:
 *   node scripts/diag-images.mjs   (or: npm run diag:images)
 *
 * Prints a short plain-language verdict and never prints the full model list
 * or any image payload.
 */
const ROOT = (process.env.NINEROUTER_URL || 'http://localhost:20128').replace(/\/+$/, '').replace(/\/v1$/i, '');
const API = `${ROOT}/v1`;

async function main() {
  console.log(`9Router: ${ROOT}`);

  let chatModels = 0;
  try {
    const res = await fetch(`${API}/models`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) {
      console.log(`VERDICT: 9Router is not reachable (GET /v1/models -> ${res.status}). Start it and retry.`);
      process.exitCode = 1;
      return;
    }
    const json = await res.json();
    chatModels = Array.isArray(json.data) ? json.data.length : 0;
  } catch {
    console.log('VERDICT: 9Router is not reachable. Start it (or check NINEROUTER_URL) and retry.');
    process.exitCode = 1;
    return;
  }
  console.log(`chat models: ${chatModels}`);

  let imageModels = [];
  try {
    const res = await fetch(`${API}/models/image`, { signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      const json = await res.json();
      imageModels = (json.data || []).map((m) => m.id).filter(Boolean);
    }
    console.log(`image models: ${imageModels.length}`);
  } catch {
    console.log('image models: 0 (endpoint failed)');
  }
  if (imageModels.length === 0) {
    console.log('VERDICT: no image model is exposed by 9Router. Connect an image provider in the 9Router dashboard.');
    process.exitCode = 1;
    return;
  }

  const model = process.env.HYSA_IMAGE_MODEL || imageModels[0];
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.NINEROUTER_API_KEY) headers['Authorization'] = `Bearer ${process.env.NINEROUTER_API_KEY}`;
  const res = await fetch(`${API}/images/generations`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, prompt: 'a red apple', n: 1 }),
    signal: AbortSignal.timeout(45000),
  }).catch(() => null);

  if (!res) {
    console.log('VERDICT: the image request could not be sent (network/timeout).');
    process.exitCode = 1;
    return;
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    let msg = '';
    try {
      msg = JSON.parse(text)?.error?.message || '';
    } catch {
      msg = text.slice(0, 120);
    }
    console.log(`generate (${model}): HTTP ${res.status} ${msg.slice(0, 120)}`);
    if (res.status === 401 || res.status === 403) {
      console.log('VERDICT: 9Router rejects the image request (auth). Configure the image provider/key in the 9Router dashboard or set NINEROUTER_API_KEY.');
    } else {
      console.log('VERDICT: 9Router could not generate an image with this model.');
    }
    process.exitCode = 1;
    return;
  }

  let kind = 'unknown';
  let length = text.length;
  try {
    const json = JSON.parse(text);
    const item = json.data?.[0] || {};
    kind = item.b64_json ? 'base64' : item.url ? 'url' : 'unknown';
    length = item.b64_json ? item.b64_json.length : (item.url || '').length;
  } catch {
    kind = 'non-json';
  }
  console.log(`generate (${model}): OK, payload=${kind}, length=${length}`);
  console.log('VERDICT: image generation works through 9Router.');
}

main().catch((err) => {
  console.log(`VERDICT: unexpected failure (${String(err.message || err).slice(0, 160)}).`);
  process.exitCode = 1;
});
