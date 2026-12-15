# IMAGES

Image generation goes through **9Router only**. No image is ever fetched from
another backend.

## Flow

1. `POST /api/image/generate { prompt }` (or a chat message starting with
   `/imagine <prompt>`) calls `generateImage()` in `src/ai/image-gen.ts`.
2. The 9Router base URL is normalized to exactly one `/v1`
   (`toNinerouterApiBaseUrl`) and the request is
   `POST <base>/v1/images/generations`.
3. The model is `HYSA_IMAGE_MODEL` if set, otherwise the first model listed by
   `GET /v1/models/image` (cached for 60s). There is **no** `auto` default and a
   chat text model is never sent.
4. A `b64_json` reply becomes a `data:image/png;base64,...` URL. A `url` reply is
   downloaded once and converted to a data URL (banned hosts rejected, 6MB cap,
   45s timeout).
5. `GET /api/image/status` returns `{ available, reason, model }` for the UI.

Error codes: `IMAGE_NO_BASE_URL`, `IMAGE_NO_PROVIDER`, `IMAGE_AUTH`,
`IMAGE_RATE_LIMITED`, `IMAGE_TIMEOUT`, `IMAGE_UPSTREAM`, `IMAGE_BAD_PAYLOAD`,
`IMAGE_TOO_LARGE`, `IMAGE_BANNED_HOST`. Each comes with a friendly Arabic
message; upstream details are never shown.

## Connecting an image provider in 9Router

1. Open the 9Router dashboard and add an image connector (e.g. a Cloudflare or
   Stability account).
2. Make sure it appears under `GET /v1/models/image`.
3. Optionally pin one: `HYSA_IMAGE_MODEL=cf/@cf/black-forest-labs/flux-1-schnell`.
4. Keys: 9Router needs its own provider credentials. If the gateway itself
   requires a key, set `NINEROUTER_API_KEY` (never in the web bundle).

## Re-running the diagnostics

```powershell
npm run diag:images          # trimmed A1-A4 with a plain-language verdict
npm run smoke:security       # both servers + Nagham checks
```

The web UI hides/disables the image action when `/api/image/status` reports
`available: false`.

## Tested on this machine (2026-12-15)

- `GET /v1/models`: 200 (42 models, no capability metadata).
- `GET /v1/models/image`: 200 (17 image models).
- `POST /v1/images/generations`: 401 "Missing API key" for every model, so the
  app shows the graceful-unavailable message until an image provider/key is
  configured in 9Router.
