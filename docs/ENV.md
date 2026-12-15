# ENV

Every environment variable read by the code. Values are examples only -
**never commit real keys**.

## Server / tunnel

| Name | Purpose | Default | Required when | Example |
| --- | --- | --- | --- | --- |
| `PORT` | Coding server port | 8787 (10000 on Render) | - | `8787` |
| `HYSA_BIND_HOST` | Coding server bind address | `127.0.0.1` in production | - | `127.0.0.1` |
| `HYSA_HOST` | Same as above (CLI/server option) | - | - | `127.0.0.1` |
| `HYSA_PUBLIC_PORT` | Public Nagham-only server port (tunnel target) | `8788` | - | `8788` |
| `HYSA_PUBLIC_HOST` | Public server bind address | `127.0.0.1` | - | `127.0.0.1` |
| `HYSA_PUBLIC_URL` | Public URL of the tunnel; also implies tunnel mode | - | When behind a tunnel | `https://nagham.example.com` |
| `HYSA_PUBLIC_API_KEY` | Key for the coding server's public-access guard | - | Production / tunnel mode | `replace-me` |
| `HYSA_NAGHAM_API_KEYS` | Per-client keys for the Nagham surface (comma separated, header only, **min 32 chars each**) | - | Tunnel mode (hysa-public) | `key-one,key-two` |
| `HYSA_NAGHAM_RATE_PER_KEY` | Nagham requests per minute per key | persona (20) | - | `20` |
| `HYSA_NAGHAM_RATE_PER_IP` | Nagham requests per minute per IP | persona (20) | - | `20` |
| `HYSA_NAGHAM_CONCURRENCY` | Nagham concurrent in-flight requests | persona (2) | - | `2` |
| `HYSA_ALLOWED_ORIGINS` | Extra CORS origins (comma separated) | localhost defaults | Browser clients on another origin | `https://app.example.com` |
| `HYSA_ALLOWED_HOSTS` | Extra allowed Host headers for the public surface | - | Tunnel hostname | `nagham.example.com` |
| `HYSA_TRUST_PROXY` | Trust `X-Forwarded-For` (only behind a real reverse proxy) | unset | Behind a proxy | `true` |
| `HYSA_ENABLE_DANGEROUS_WEB_ACTIONS` | Enables `/api/run` and `/api/yolo` | unset | Only if you really need them | `true` |
| `HYSA_ENABLE_DEBUG_API` | Enables `/api/debug/*` | unset | Local debugging | `true` |
| `HYSA_DOWNLOAD_URL` | Override of the `/api/version` download URL | GitHub releases URL | - | `https://.../HYSA.exe` |
| `HYSA_UPDATE_URL` | Desktop update check URL | `http://localhost:10000/api/version` | - | `https://nagham.example.com/api/version` |
| `HYSA_REMOTE_URL` | Desktop client connects to a remote backend | - | Desktop remote mode | `http://127.0.0.1:10000` |
| `HYSA_WATCHDOG_MAX_RESTARTS` | Watchdog restart budget | `10` | - | `10` |
| `NODE_ENV` | `production` enables fail-closed defaults | - | Production | `production` |

Required keys in production (the process refuses to start without them):
`hysa-coding` needs `HYSA_PUBLIC_API_KEY`; `hysa-public` needs
`HYSA_NAGHAM_API_KEYS` (each key >= 32 chars).

## Providers (server-side only)
| Name | Example (fake) |
| --- | --- |
| `OPENAI_API_KEY` | `sk-replace-me` |
| `ANTHROPIC_API_KEY` | `sk-ant-replace-me` |
| `GEMINI_API_KEY` / `GOOGLE_API_KEY` | `replace-me` |
| `GROQ_API_KEY` | `gsk_replace-me` |
| `DEEPSEEK_API_KEY` | `replace-me` |
| `OPENROUTER_API_KEY` | `sk-or-replace-me` |
| `NINEROUTER_URL` / `NINEROUTER_API_KEY` / `NINEROUTER_MODEL` | `http://localhost:20128` / `replace-me` / `auto` |
| `HYSA_OPENAI_ROUTER_BASE_URL` / `HYSA_OPENAI_ROUTER_API_KEY` / `HYSA_OPENAI_ROUTER_MODEL` | `http://localhost:20128/v1` / `replace-me` / `auto` |
| `OLLAMA_BASE_URL` | `http://localhost:11434` |
| `HYSA_ANTHROPIC_PROXY_BASE_URL` / `HYSA_ANTHROPIC_PROXY_API_KEY` / `HYSA_ANTHROPIC_PROXY_MODEL` | proxy settings |
| `KLUSTER_API_KEY` | `replace-me` |
| `HYSA_DEFAULT_PROVIDER` | `auto` |

## Search / media

| Name | Example |
| --- | --- |
| `TAVILY_API_KEY`, `BRAVE_SEARCH_API_KEY`, `SERPER_API_KEY` | `replace-me` |
| `HYSA_WEB_SEARCH_PROVIDER` | `tavily` |
| `HYSA_WEB_SEARCH_TAVILY_BASE`, `HYSA_WEB_SEARCH_BRAVE_BASE`, `HYSA_WEB_SEARCH_SERPER_BASE` | endpoint overrides |
| `HYSA_IMAGE_MODEL` | image model id |
| `HYSA_TEXT_MODEL`, `HYSA_VISION_MODEL` | model ids |
| `HYSA_9ROUTER_CHAT_MODEL`, `HYSA_9ROUTER_VISION_MODEL` | model ids |

## Routing / limits

| Name | Default | Notes |
| --- | --- | --- |
| `HYSA_MODEL_ROUTER_MODE` | `smart` | `smart` or direct |
| `HYSA_RACE_MODE` | - | race candidates |
| `HYSA_MODEL_COOLDOWN_MS`, `HYSA_PROVIDER_COOLDOWN_MS` | - | cooldowns |
| `HYSA_RATE_LIMIT_COOLDOWN_MS`, `HYSA_RATE_LIMIT_BACKOFF_BASE_MS`, `HYSA_RATE_LIMIT_BACKOFF_MAX_MS` | - | backoff tuning |
| `HYSA_MODEL_HEALTH_TTL_MS` | - | health cache TTL |
| `HYSA_CHAT_TIMEOUT_MS`, `HYSA_FALLBACK_TIMEOUT_MS` | - | request timeouts |
| `HYSA_ENABLE_LOCAL_FALLBACK` | - | allow local providers as fallback |
| `HYSA_PROMPT_MODE` | `auto` | `auto`, `full`, `compact`, `minimal` |
| `HYSA_WEB_MODE` | - | web run mode |
| `HYSA_KNOWLEDGE_DIR` | - | override knowledge dir |
| `HYSA_UI_UX_SKILL_DIR` | - | skill dir |
| `HYSA_ATTACHED_FILES` | - | CLI attached files |
| `HYSA_DETECT_SKIP_OLLAMA`, `HYSA_DETECT_SKIP_OPENCODE_ZEN`, `HYSA_DETECT_SKIP_ROUTER` | - | skip provider discovery |

## Browser daemon

| Name | Default |
| --- | --- |
| `HYSA_BROWSER_API_ENABLED`, `HYSA_BROWSER_DAEMON_ENABLED` | unset |
| `HYSA_BROWSER_DAEMON_PORT` | - |
| `HYSA_BROWSER_HEADLESS` | - |
| `HYSA_BROWSER_TIMEOUT_MS` | - |
| `HYSA_BROWSER_SCREENSHOT_DIR` | - |

## Testing

| Name | Notes |
| --- | --- |
| `HYSA_E2E_TEST_PROVIDER` | `true` uses the deterministic test client (never in production) |

## Never commit

`.env`, `.env.*`, `HYSA_MEMORY.json`, cloudflared credentials/cert (`cert.pem`,
`*.cloudflared`, tunnel JSON), API keys or tokens.
