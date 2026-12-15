# NAGHAM INTEGRATION

How an external app (e.g. HYSA1 on Render) talks to the Nagham surface that runs
on the owner's PC behind a Cloudflare Tunnel.

## Architecture (recommended pattern)

```
mobile / web client
        │  (no API key, ever)
        ▼
external app backend  (Render)          ← holds the key in an env var
        │  HTTPS + x-api-key
        ▼
https://nagham.example.com              ← Cloudflare Tunnel
        │
        ▼
127.0.0.1:8788  public Nagham server     ← ONLY /api/nagham/* + /api/health
        │
        ▼
LLM client layer
```

The external app's **backend** calls the tunnel hostname server-side and holds
the key. The mobile/web client talks only to that backend. Never ship the key in
a browser or mobile bundle.

The coding server (port 10000, file access, `/api/run`, config) is loopback-only
and is **never** reachable through the tunnel.

## Authentication

- Header only: `x-api-key: <key>` or `Authorization: Bearer <key>`.
- The query string is ignored (`?api_key=` is rejected).
- Keys are per client and configured on the server as
  `HYSA_NAGHAM_API_KEYS=key-one,key-two`.
- The key must live in the external backend's environment (e.g. Render env var
  `HYSA_NAGHAM_API_KEY`), never in client code.

## Endpoints

### `GET /api/health`

No key. Minimal liveness only.

```json
{ "status": "ok" }
```

### `POST /api/nagham/chat`

Request (`Content-Type: application/json`, max 256KB):

```json
{ "messages": [{ "role": "user", "content": "مرحبا" }], "userName": "optional" }
```

`{ "message": "مرحبا" }` is also accepted as shorthand for a single user turn.
`role` must be `user` or `assistant`. Do not send a system prompt: the persona is
fixed server-side.

Success `200`:

```json
{ "ok": true, "message": "أهلًا بك.", "requestId": "1f2e3d4c" }
```

Error (any non-2xx):

```json
{ "ok": false, "error": "NAGHAM_RATE_LIMITED", "message": "طلبات كثيرة بسرعة. انتظر لحظة قصيرة ثم جرّب مرة أخرى.", "requestId": "1f2e3d4c" }
```

The `message` is already a friendly Arabic sentence; show it to the user as-is.
Do not show `error` or `requestId` alone.

### `POST /api/nagham/stream`

Same request/guards, `text/event-stream` response:

```
event: token
data: {"text":"أهلًا"}

event: done
data: {"requestId":"1f2e3d4c"}
```

- `: heartbeat` comment every 15s (ignore it).
- `event: error` with `data: {"error","message","requestId"}` - always a safe
  message, never a partial raw error.
- Headers: `Cache-Control: no-cache`, `X-Accel-Buffering: no`.

## Error codes

| HTTP | error | Meaning | Retry? |
| --- | --- | --- | --- |
| 400 | `NAGHAM_BAD_REQUEST` | Empty/invalid body | No - fix the request |
| 401 | `NAGHAM_UNAUTHORIZED` | Missing/wrong key | No - check the key |
| 403 | `ORIGIN_NOT_ALLOWED` | Origin not in the allowlist | No |
| 413 | `PAYLOAD_TOO_LARGE` | Body > 256KB | No - shorten |
| 429 | `NAGHAM_RATE_LIMITED` | Per-key/per-IP limit | Yes - respect `Retry-After` |
| 503 | `NAGHAM_BUSY` | Concurrency cap reached | Yes - backoff |
| 503 | `NAGHAM_PROVIDER_DOWN` | Upstream provider down | Yes - backoff |
| 504 | `NAGHAM_TIMEOUT` | Upstream timeout | Yes - backoff |
| 500 | `NAGHAM_INTERNAL` | Unexpected | Yes - once |

## Retry rules

- Retry only 429/503/504 (and 500 once) with exponential backoff
  (1s, 2s, 4s, max 3 attempts). Honor `Retry-After` when present.
- Never retry 400/401/403/413.
- A chat turn keeps no server state, so retrying the same request is safe.
- For streams: if the connection drops before `event: done`, retry the whole
  request (do not stitch partial text).

## Offline handling (PC off)

When the owner's PC is off, Cloudflare cannot reach the origin and returns its
own **HTML** error page (e.g. HTTP 530, error 1033). That is not an API
response:

- Treat any non-JSON response (or `Content-Type` not containing
  `application/json`) as **offline**.
- Never parse or display the Cloudflare HTML.
- Show a friendly state, e.g. "نغم غير متصلة الآن، حاول لاحقًا."
- The same applies to network/DNS failures and timeouts.

## Key rotation

1. Generate a new key.
2. Append it on the server: `HYSA_NAGHAM_API_KEYS=old,new` (restart the public
   server, or reload the env through PM2).
3. Deploy the external backend with the new key.
4. Remove the old key from `HYSA_NAGHAM_API_KEYS` and restart.
5. Revoke the old key everywhere it was stored.

No downtime: both keys are valid between steps 2 and 4.

## Default limits

Per key and per IP: 20 requests/minute. Concurrency: 2 in-flight requests.
Timeout: 60s. These come from the Nagham persona definition
(`src/personas/nagham.ts`) and can be tuned with environment variables:

| Variable | Default |
| --- | --- |
| `HYSA_NAGHAM_RATE_PER_KEY` | 20 |
| `HYSA_NAGHAM_RATE_PER_IP` | 20 |
| `HYSA_NAGHAM_CONCURRENCY` | 2 |

An external backend that serves many end users through one key can send an
optional `x-hysa-user: <opaque-id>` header (max 64 chars, `[A-Za-z0-9_-]`) so
each end user gets its own per-key budget. The header is untrusted metadata
for rate limiting only; it never grants access.

## What not to do

- Do not embed the key in web/mobile bundles or commit it.
- Do not call the coding server or any other port through the tunnel.
- Do not send system prompts, app ids, tool definitions or file paths.
- Do not retry on 4xx (except 429).
