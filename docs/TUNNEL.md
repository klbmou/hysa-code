# TUNNEL

The owner's PC is the server. The tunnel exposes **only** the Nagham surface;
the coding server is never tunneled.

## Two surfaces

| Process | Port | Bind | Exposed to |
| --- | --- | --- | --- |
| Coding server (`startWebServer`) | `PORT` (default 10000) | `127.0.0.1` | Local machine only |
| Public Nagham server (`startPublicServer`) | `HYSA_PUBLIC_PORT` (default 8788) | `127.0.0.1` | The tunnel |

The tunnel must point at the **public** port (8788) only. The coding server,
with file access, config, `/api/run` and the tool pipeline, stays loopback.

Both are started together by `src/web/tunnel-start.ts`, supervised by the
Existing `ServerWatchdog` (`startServerWithWatchdog`, restart in < 2s):

```powershell
node .\node_modules\tsx\dist\cli.mjs src\web\tunnel-start.ts
```

Environment:

```powershell
$env:HYSA_NAGHAM_API_KEYS = "key-one,key-two"   # per-client keys, header only (scripts/gen-key.mjs)
$env:HYSA_ALLOWED_ORIGINS = "https://nagham.example.com"
$env:HYSA_ALLOWED_HOSTS = "nagham.example.com"  # or set HYSA_PUBLIC_URL
$env:HYSA_PUBLIC_PORT = "8788"
$env:PORT = "8787"
```

In tunnel mode (`NODE_ENV=production` or `HYSA_PUBLIC_URL` set) the public
server refuses to start without `HYSA_NAGHAM_API_KEYS` (each key at least 32
chars - generate with `node scripts/gen-key.mjs`). See `docs/ENV.md`.

Required keys by process:

| Process | Required in production |
| --- | --- |
| `hysa-coding` | `HYSA_PUBLIC_API_KEY` |
| `hysa-public` | `HYSA_NAGHAM_API_KEYS` |

## Public surface guarantees

- Only `/api/nagham/chat`, `/api/nagham/stream` and a minimal `/api/health`.
  Every other path (including `/api/chat`, `/api/run`, `/api/config`,
  `/api/file`, `/api/status`) is a JSON 404 on this port.
- API keys are read **only** from `x-api-key` or `Authorization: Bearer`.
  The query string is never accepted.
- Exact-origin CORS allowlist (`HYSA_ALLOWED_ORIGINS` plus the local defaults).
  Arbitrary origins are never reflected.
- 256KB JSON body limit.
- Per-IP and per-key rate limits. The client IP is `CF-Connecting-IP` only when
  the direct peer is loopback; `X-Forwarded-For` is ignored.
- A concurrency cap plus per-request timeouts protect the local machine.
- SSE: `Cache-Control: no-cache`, `X-Accel-Buffering: no`, a heartbeat comment
  every 15s.
- When the upstream is down the reply is a friendly Arabic message with a
  request id, never a raw error, stack trace, provider name or status code.

## Cloudflare Tunnel (named tunnel) on Windows

1. Install cloudflared:

   ```powershell
   winget install --id Cloudflare.cloudflared
   ```

2. Log in (opens the browser, stores `cert.pem` under `%USERPROFILE%\.cloudflared\`):

   ```powershell
   cloudflared tunnel login
   ```

3. Create the tunnel and route DNS (replace the names):

   ```powershell
   cloudflared tunnel create nagham
   cloudflared tunnel route dns nagham nagham.example.com
   ```

4. Write `%USERPROFILE%\.cloudflared\config.yml`:

   ```yaml
   tunnel: nagham
   credentials-file: C:\Users\<you>\.cloudflared\<tunnel-id>.json

   ingress:
     - hostname: nagham.example.com
       service: http://127.0.0.1:8788
     - service: http_status:404
   ```

   The catch-all `404` is required: any other hostname must not reach the PC.

5. Run it once to test:

   ```powershell
   cloudflared tunnel run nagham
   ```

6. Install as a Windows service (survives logout):

   ```powershell
   cloudflared service install
   # then, from an admin shell:
   Get-Service cloudflared | Start-Service
   ```

## Tailscale Funnel (alternative)

```powershell
tailscale up
tailscale funnel --bg 8788
tailscale funnel status
```

Funnel exposes `https://<machine>.<tailnet>.ts.net` to the public internet.
Point it at 8788 only, exactly like the Cloudflare ingress.

## Process management (PM2)

`ecosystem.config.json` runs both processes:

- `hysa-coding` -> `dist/web/coding-start.js` (127.0.0.1:8787)
- `hysa-public` -> `dist/web/public-start.js` (127.0.0.1:8788)

```powershell
npm run build
pm2 start ecosystem.config.json
pm2 save
pm2-startup install   # auto-start on boot
pm2 install pm2-logrotate
```

Keys are read from the environment, never stored in the PM2 file.

## Windows uptime

- Disable sleep and hibernate (`powercfg /change standby-timeout-ac 0`,
  `powercfg /hibernate off`) or use `powercfg /requestsoverride` while running.
- Enable auto-login + PM2 startup (or run the tunnel as a Windows service) so
  both processes come back after a reboot.
- The Watchdog restarts a crashed web process; PM2 restarts the whole process.

## App-side note: PC off

When the PC is off, Cloudflare cannot reach the origin and returns its own
**non-JSON HTML** error page (e.g. `530` / error `1033`). The client must:

- detect a non-JSON content type or a Cloudflare error page,
- never parse it as an API response,
- show a friendly offline state ("نغم غير متصلة الآن، حاول لاحقًا").

The Nagham client in `web/src/lib/nagham.ts` should treat non-2xx and
non-JSON responses as offline, not as a persona error.

## Secrets

`.gitignore` excludes `cert.pem`, `*.cloudflared`, tunnel credential JSON,
`.env*` and tokens. Never commit cloudflared credentials or API keys.

## External verification (run from mobile data / another network)

Set the key first (`$env:HYSA_NAGHAM_API_KEYS = "<key>"`), then:

```powershell
npm run smoke:security -- https://nagham.example.com
```

Or with curl.exe manually (replace HOST and KEY):

```powershell
$H = "https://nagham.example.com"
$K = "<key>"

# health is minimal, coding routes do not exist
curl.exe -s "$H/api/health"
curl.exe -s -o NUL -w "%{http_code}`n" "$H/api/run"
curl.exe -s -o NUL -w "%{http_code}`n" "$H/api/file?path=package.json"
curl.exe -s -o NUL -w "%{http_code}`n" "$H/api/config"

# Nagham auth
curl.exe -s -o NUL -w "%{http_code}`n" -X POST "$H/api/nagham/chat" -H "Content-Type: application/json" -d "{\"message\":\"hi\"}"
curl.exe -s -o NUL -w "%{http_code}`n" -X POST "$H/api/nagham/chat" -H "Content-Type: application/json" -H "x-api-key: wrong" -d "{\"message\":\"hi\"}"
curl.exe -s -o NUL -w "%{http_code}`n" -X POST "$H/api/nagham/chat?api_key=$K" -H "Content-Type: application/json" -d "{\"message\":\"hi\"}"
curl.exe -s -X POST "$H/api/nagham/chat" -H "Content-Type: application/json" -H "x-api-key: $K" -d "{\"message\":\"marhaba\"}"
```

Expected: health `{"status":"ok"}`, the coding routes `404`, no/wrong/query
keys `401`, the keyed call a friendly Arabic `200` reply.
