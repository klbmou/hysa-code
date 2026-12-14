# HYSA × 9Router Deep Dive

> Created: 2026-06-20
> Purpose: Complete technical reference before making 9Router primary
> Status: **Research only — no behavior changes yet**

---

## 1. What 9Router Is in This Project

### Identity
9Router is both a **provider** and a **gateway** in HYSA. It exposes an OpenAI-compatible `/v1/chat/completions` endpoint, so from the client perspective it behaves like any OpenAI-compatible provider (`createOpenAICompatibleClient`). But conceptually it is a router that sits between HYSA and upstream models (OpenCode, Gemini, OpenAI, NVIDIA, etc.) and can auto-select the best backend for each request.

### Deployment
- **Default: local.** The hardcoded default is `http://localhost:20128`.
- **Remote possible.** `NINEROUTER_URL` can point to any URL (VPS, tunnel, LAN).
- **Ambidextrous.** The same code handles both modes — it health-checks whatever URL is provided.

### Problem Solved
9Router solves three problems for HYSA:
1. **Unified gateway.** One endpoint → many upstream providers. HYSA does not need separate API keys for each upstream model 9Router exposes.
2. **Auto-model routing.** `ninerouter/auto` delegates model selection to 9Router itself. HYSA only needs to know the root URL.
3. **Rich model catalog.** 9Router's `/v1/models` endpoint returns all available upstream models as concrete model IDs (e.g. `gemini/gemini-2.5-flash`, `nvidia/z-ai/glm4.7`). HYSA discovers these and can use them directly — this is far more powerful than relying on the hardcoded `PROVIDER_MODELS.ninerouter` list.

---

## 2. Current 9Router Configuration

### Environment Variables

| Variable | Purpose | Required | Default |
|---|---|---|---|
| `NINEROUTER_URL` | Root URL (without `/v1`) | No | `http://localhost:20128` |
| `NINEROUTER_API_KEY` | Bearer token for auth-enabled 9Router | No | — |
| `NINEROUTER_MODEL` | Preferred chat model ID | No | `oc/deepseek-v4-flash-free` |
| `HYSA_9ROUTER_CHAT_MODEL` | Alias for `NINEROUTER_MODEL` (higher priority) | No | — |
| `HYSA_9ROUTER_VISION_MODEL` | Explicit vision model (e.g. `gemini/gemini-2.5-flash`) | No | — |
| `HYSA_9ROUTER_MAX_MODEL_ATTEMPTS` | Max 9Router models to try per request | No | `8` |

### URL Resolution (`getNinerouterCandidateRoots`)
The discovery system tries these locations in order, skipping empty/missing ones:
1. `process.env.NINEROUTER_URL`
2. `config.ninerouterRootUrl` (from saved config)
3. `config.ninerouterBaseUrl` (from saved config)
4. If the `openaiRouterBaseUrl` looks local (localhost/127.0.0.1/private IP), it is also tried
5. **If none of the above are set**, the default `http://localhost:20128` is added

Each URL gets an IPv4 fallback: if hostname is `localhost`, `127.0.0.1` is also added to the candidate list (important for Windows IPv6 issues).

The discovery function iterates these roots and returns the **first** root where both `/api/health` and `/v1/models` succeed.

### Auth Handling
- `NINEROUTER_API_KEY` is **optional** (`providerHasOptionalApiKey` returns `true` for `ninerouter`).
- If set, it is sent as `Authorization: Bearer <key>` on all requests.
- If unset, requests go without auth.
- Auth can be disabled on the 9Router side (e.g. local dev mode).
- For remote/VPS deployments, auth should be enabled and the key configured.

### Config File Storage
Persisted fields in `~/.hysa/config.json`:
- `ninerouterRootUrl` — the discovered root
- `ninerouterBaseUrl` — `{root}/v1`
- `ninerouterModel` — preferred chat model
- `ninerouterModels` — ordered discovered chat model list
- `ninerouterVisionModel` — preferred vision model
- `ninerouterVisionModels` — discovered vision model list
- `ninerouterAutoHealthChecked` — whether `/v1/models` contained `auto`
- `ninerouterDiscovered` — boolean, set after successful discovery

---

## 3. Health / Discovery

### Health Check
Discovery calls `GET {rootUrl}/api/health`. The response is validated:
- `{ ok: true }` → healthy
- `{ status: "ok"|"healthy"|"up" }` → healthy
- `{ health: "ok"|"healthy"|"up" }` → healthy
- Payload without `ok`/`status`/`health` keys → treated as healthy (lenient)
- Network errors (ECONNREFUSED, timeout, fetch failed) → root is skipped
- HTTP 4xx/5xx → logged but **not fatal** — the function continues to check `/v1/models`

If the health endpoint is missing (404), discovery still proceeds.

### Model Discovery
After health, calls `GET {apiBaseUrl}/models`. Must return a 200 with:
```json
{ "data": [{ "id": "model-id" }, ...] }
```
or `{ "models": [...] }`. An empty array causes this root to be skipped.

### Vision Model Discovery
If `includeVision: true` (set for `image_vision` tasks), calls `GET {apiBaseUrl}/models/image-to-text`. If that fails or returns empty, the system **promotes** multimodal Gemini chat models from `/v1/models` as vision candidates.

### Caching
Positive discoveries are cached for **30 seconds**, negative for **10 seconds**. `clearNinerouterDiscoveryCache()` resets all caches (called in tests and config changes).

### When Discovery Fails
If all roots fail, the discovery returns `{ available: false, reason: "..." }`. The reason reflects the last root's failure. Key failures:
- `"GET /api/health failed: fetch failed"` — 9Router not running at any tried URL
- `"GET /v1/models failed: HTTP 404"` — wrong URL (maybe pointed at a non-9Router server)
- `"GET /v1/models returned no usable models"` — 9Router running but empty

### Why `127.0.0.1` Fallback Matters
Windows PowerShell has a known IPv6 issue where `localhost` resolves to `::1` but the 9Router only listens on `0.0.0.0` or `127.0.0.1`. The fallback logic ensures that if the user sets `NINEROUTER_URL=http://localhost:20128`, the system also tries `http://127.0.0.1:20128`. This avoids "connection refused" on Windows.

### How Discovered Models Reach Smart Router
`hydrateNinerouterConfig` writes `config.ninerouterModels` with an ordered, deduplicated list. `getRuntimeProviderModels` (in `smart-router.ts`) reads it and passes it as `runtimeModels.ninerouter` to `getCandidatesForTask`. Inside `model-registry.ts`, `getRuntimeRegistry` adds each discovered model to the dynamic registry for candidate filtering.

---

## 4. Current Provider Selection Behavior

### Provider Preference Order (`getProviderPreferenceForTask`)
For a typical online provider:
```
[current online provider] → opencode_zen → openrouter → groq → deepseek → gemini → ninerouter → openai_router → anthropic_proxy → anthropic → openai → [experimental] → [local]
```

**9Router sits after gemini but before openai_router.** It is **not primary** — it is a mid-tier fallback.

### When 9Router Is Considered
1. **As a candidate provider** — for `getCandidatesForTask`, all `ninerouter` models from the dynamic registry are evaluated and added if they pass credential, cooldown, and health checks.
2. **As a fallback target** — in `getFallbackCandidates` (the legacy client.ts router), 9Router discovered models are added after direct free API providers.
3. **As an automatic fallback** — when `openai_router` rate-limits or times out, the smart router falls through to 9Router candidates without needing HYSA_PROVIDER=ninerouter.

### When 9Router Is Skipped
- **Not configured**: `!config.ninerouterBaseUrl && !config.ninerouterDiscovered`
- **Discovery failed**: `available === false`
- **Auto without health check**: `ninerouter/auto` is blocked unless `ninerouterAutoHealthChecked === true`
- **Auto/OpenAI-routed without OpenAI key**: Even if health-checked, `auto` and `openai/*` models require `config.apiKeys.openai` to be set
- **Cooldown**: 9Router models on cooldown are skipped
- **Same endpoint as OpenAI Router**: If `openaiRouterBaseUrl` and `ninerouterBaseUrl` point to the same server, the CLI's `hysa doctor` deduplicates the fallback display

### Credential Check Logic (`providerModelHasActiveCredentials` for `ninerouter`)

```typescript
if (prov === 'ninerouter') {
  const discoveredModels = new Set([
    ...(config.ninerouterModels ?? []),
    ...(config.ninerouterVisionModels ?? []),
  ].map(m => m.trim().toLowerCase()));
  if (isAutoModel(normalizedModel)) return config.ninerouterAutoHealthChecked === true;
  if (discoveredModels.has(normalizedModel)) return true;     // ✓ discovered model = always usable
  if (discoveredModels.size > 0) return false;                 // non-discovered model blocked
  if (isOpenAiRoutedModel(normalizedModel)) return !!config.apiKeys.openai;
}
```

Key insight: **Concrete discovered models always have active credentials**, while `auto` and `openai/*` models require additional conditions. This is the foundation for preferring discovered models over generic routing.

### Task-Based Routing (`applyTaskBasedRouting`)
Two special cases promote 9Router Gemini models to the front:
1. **Arabic + non-code + non-vision**: Gemini via 9Router is preferred
2. **search / web_research**: Gemini via 9Router is preferred for summarization

In both cases, if the Gemini candidate is healthy, it moves ahead of all other candidates. If unhealthy, it falls back to the normal order.

---

## 5. Current Tests

### Test File: `tests/provider-fallback-chain.test.ts`
| Test | What It Proves | Gaps |
|---|---|---|
| `skips 9Router auto when there are zero active OpenAI credentials` | Discovered models survive, `auto` is blocked | Does not test `ninerouterAutoHealthChecked=true` path |
| `orders fallback as direct free providers, then 9Router, then configured online providers, then local` | Provider preference order | Only tests `code_edit` |
| `prevents invalid openai/auto routing without OpenAI credentials` | `createSingleClient` throws for `auto` | — |
| `discovers 9Router from localhost without a manual provider setting` | Discovery works via fallback root | Uses global fetch mock, no real server |
| `openai_router rate limit triggers automatic 9Router fallback` | Full E2E: rate limit → 9Router fallback | Only tests one model |
| `9Router DeepSeek rate limit triggers Gemini model fallback` | Multi-model fallback within 9Router | — |
| `skips a cooling 9Router model and tries the next discovered model` | Cooldown-aware model selection | — |
| `reports unavailable only after all discovered 9Router chat models fail` | Exhaustion behavior | — |
| `first provider timeout triggers automatic 9Router fallback` | Timeout → 9Router fallback | — |
| `discovered concrete 9Router models survive provider-policy filtering for project_scan` | Credential check passes for discovered models | Only static config, no live discovery |
| `ninerouter/auto is blocked without active OpenAI credentials, but discovered concrete models pass through` | Same as above, with explicit `ninerouterAutoHealthChecked=false` | — |
| `project_scan attempt plan includes 9Router candidates after openai_router candidates` | Ordering in `buildAttemptPlan` | — |

### Test File: `tests/vision-fallback.test.ts`
| Test | What It Proves |
|---|---|
| `ninerouter auto is skipped as a vision candidate without active OpenAI credentials` | Vision path blocks `auto` without OpenAI key |
| `ninerouter auto is not used as a blind vision candidate even when OpenAI credentials exist` | Vision path requires `/v1/models/image-to-text` discovery |

### What Is NOT Tested
- No unit tests for `discoverNinerouter` with a real mock server (they use global fetch override)
- No tests for `getNinerouterCandidateRoots` ordering or IPv4 fallback
- No tests for `classifyNinerouterFailure` or `extractNinerouterErrorDetails`
- No tests for `isUsableNinerouterChatModel` filtering
- No tests for the doctor's 9Router diagnostics (`check9RouterDetailed`)
- No tests for `orderNinerouterChatModels` priority ordering
- No tests for vision model promotion (Gemini chat → vision)
- **No tests for `applyTaskBasedRouting` with 9Router Gemini promotion** (Arabic/web search paths)

---

## 6. Failure Modes

| # | Failure | Detection | Current Behavior | Ideal Behavior | User Message |
|---|---|---|---|---|---|
| 1 | **9Router process not running** | `GET /api/health` → `fetch failed` or ECONNREFUSED | Skips 9Router, tries next provider | Same + doctor should clearly say "9Router is not running" | "9Router is not reachable at http://localhost:20128. Start 9Router or set NINEROUTER_URL." |
| 2 | **Wrong URL** | Health fails or `/v1/models` returns 404 | Skips after trying candidate roots | Show which URLs were tried | "Not discovered at NINEROUTER_URL or http://localhost:20128. Attempted: ..." (already done in doctor) |
| 3 | **Wrong port** | Same as #1 | Same | Same | Same |
| 4 | **IPv6 localhost** | `localhost` resolves to `::1`, 9Router listens on `0.0.0.0` | `addIpv4Fallback` adds `127.0.0.1` fallback | Already handled. Doctor shows Windows hint. | "Try: $env:NINEROUTER_URL='http://127.0.0.1:20128'" (already done) |
| 5 | **API key required but missing** | Chat completion returns 401/403 | `classifyNinerouterFailure` → `missing_credentials` → `invalid_key` category | Auto-skip to next provider | "9Router requires authentication. Set NINEROUTER_API_KEY." |
| 6 | **NINEROUTER_URL unset** | Candidate roots only contain default | Tries `http://localhost:20128` | Works if 9Router is local | Doctor shows hint to set env var |
| 7 | **Model discovery empty** | `/v1/models` returns `{"data":[]}` | Skips this root, tries next | Should warn user | "9Router returned no models. Check 9Router configuration." |
| 8 | **Network timeout** | `fetch` throws timeout | `classifyNinerouterFailure` → `unavailable` → `network` | Cooldown 20s, try next | "9Router timed out. Check your connection." |
| 9 | **OpenAI-compatible endpoint mismatch** | Chat completion returns non-OpenAI format | Error classified, may be `unknown_error` | Better parsing of non-standard responses | "9Router returned an unexpected response format." |
| 10 | **Streaming mismatch** | SSE stream broken or malformed | Error during streaming → fallback to non-stream retry | Already handled | Falling back to non-streaming... |
| 11 | **Malformed upstream error** | 9Router returns HTML or non-JSON error | `extractNinerouterErrorDetails` parses what it can | Should log raw body for debugging | "9Router returned an error from {upstream}. Check upstream provider." |
| 12 | **Model does not support task** | Chat completion returns 400 "model not found" | `invalid_model` category → 60s cooldown, try next model | Already handled | "Model {name} is not available on 9Router for this task." |
| 13 | **Vision task sent to text-only model** | `hasVisionCapability('ninerouter', model)` returns false | `validateProviderConsistency` logs mismatch | Should skip non-vision models for `image_vision` | Alreay logged; candidate filtering should prevent it |
| 14 | **Web search expected but unsupported** | No current mechanism | 9Router auto would need to handle it | Future: orchestration planner flags `needsWebSearch` | Not yet implemented |

---

## 7. Why 9Router Should Become Primary Later

### Vision
- 9Router is **not** just another provider — it is a gateway that can reach **many** upstream models through one endpoint.
- When 9Router is available, HYSA should prefer it over individual providers because:
  - **Fewer credentials to manage.** One 9Router API key (or none) replaces 5+ individual keys.
  - **Wider model selection.** Discovery gives HYSA access to all models the 9Router exposes, far beyond the hardcoded registry.
  - **Smart upstream routing.** 9Router can pick the best upstream provider for each request (latency, availability, capability).
  - **Local and remote.** Works in both air-gapped local mode and cloud mode.

### Strategy
1. **9Router first, fallback to others.** The preference order should become: `ninerouter → opencode_zen → openrouter → groq → deepseek → gemini → openai_router → ...`
2. **Concrete discovered models over `auto`.** If `/v1/models` returns 5 specific models, use those rather than sending `auto` to 9Router. This gives HYSA control over which model is used for which task.
3. **Transparent fallback.** If 9Router is down, the existing fallback chain works unchanged.
4. **Non-blocking.** 9Router should never block the app. If discovery fails, skip and continue with other providers.
5. **Early health check.** Discovery should happen early (it already does via `getRuntimeProviderModels`).
6. **Capability metadata.** If 9Router exposes model capabilities in the future, HYSA should consume them.
7. **Task-specific model mapping.** Different orchestration roles should map to different 9Router models:
   - `code_agent` → deepseek-coder or qwen-coder model
   - `researcher` → gemini model (128k+ context)
   - `vision_agent` → gemini/gpt-4o vision model
   - `reviewer` → stronger model (e.g. claude-sonnet)
   - `final_synthesizer` → balanced model
   - `planner` → stronger reasoning model

---

## 8. Relationship with Orchestration Planner

The orchestration planner (`src/ai/orchestration/planner.ts`) already classifies tasks into kinds and produces an `OrchestrationPlan`. The connection to 9Router is currently **absent** — the planner runs independently of provider selection.

### How They Should Connect
1. `createOrchestrationPlan` produces a plan with `taskKind`, `workerRoles`, `needsWebSearch`, `needsVision`.
2. The smart router should consume this plan to **select the best 9Router model for each role**.
3. If 9Router has multiple discovered models, they should be **mapped to roles**:
   - `code_edit` / `debug_error` → deepseek-coder or qwen-coder via 9Router
   - `web_research` → gemini via 9Router (128k context for search results)
   - `image_vision` → gemini/gpt-4o via 9Router
   - `code_explain` / `project_scan` → balanced model
   - `general_chat` → any fast model
4. If 9Router only exposes one model, it acts as primary but fallback providers still cover other capabilities.

### What Would Change
Currently, `applyTaskBasedRouting` does a simple Gemini preference. With orchestration integration:
- The plan's `needsVision` would directly select the vision model
- The plan's `needsWebSearch` would prioritize long-context Gemini models
- The plan's `workerRoles` including `reviewer` would trigger a separate high-quality model call after the main agent
- The plan's `riskLevel` would determine whether a reviewer step is needed at all

---

## 9. Proposed Implementation Plan

### Step A — Observability (doctor improvements)

**No behavior change. Only better diagnostics.**

1. Add to `hysa doctor`:
   - Resolved URL (after `normalizeNinerouterRootUrl` + `toNinerouterApiBaseUrl`)
   - Auth mode (`key` / `nokey`)
   - Health check result (response status, latency)
   - Discovered models count
   - Why each model was skipped (if applicable)
2. Show `getNinerouterCandidateRoots` output so user knows which URLs were tried
3. Add a `hysa doctor --verbose` section for 9Router with per-model probe results

### Step B — Configuration

**No behavior change. Only new config fields.**

1. Add optional config field: `primaryProvider: ProviderType` (default: undefined)
2. Add env var: `HYSA_PRIMARY_PROVIDER=ninerouter`
3. When set, `getProviderPreferenceForTask` moves that provider to position 0
4. Add config field: `ninerouterPriority: 'primary' | 'fallback' | 'default'` (default: 'default')

### Step C — Safe Routing

**Behavior change — must be careful.**

1. If `ninerouterPriority: 'primary'` or `HYSA_PRIMARY_PROVIDER=ninerouter`:
   - Move 9Router to first in preference order
   - But only if discovery was successful (available === true)
   - If discovery fails, fall back to current preference order
2. For each task kind, select the best discovered 9Router model first
   - Use `applyTaskBasedRouting` logic but extended: match `taskKind` to model capability
3. Never use `ninerouter/auto` if concrete discovered models exist
4. Never block the app if 9Router is down — skip to next provider

### Step D — Orchestration Integration

**Requires Step C first.**

1. Pass `OrchestrationPlan` into `applyTaskBasedRouting` (or a new function)
2. Map `plan.workerRoles` to specific 9Router models:
   ```
   planner → strongest reasoning model
   code_agent → best coding model
   researcher → long-context model
   reviewer → strongest (or skip if riskLevel=low)
   vision_agent → vision-capable model
   final_synthesizer → balanced model
   ```
3. For high-risk tasks (`riskLevel === 'high'`), ensure reviewer role is assigned
4. For vision tasks, ensure only vision-capable models are selected

### Step E — Tests

**Safe to add now (no behavior change).**

1. Unit tests for `discoverNinerouter` with a local mock HTTP server (use `startMockNinerouter` from existing test patterns)
2. Unit tests for `classifyNinerouterFailure`:
   - 429 → `rate_limited`
   - 401/403 → `missing_credentials`
   - 404/400 → `invalid_model`
   - network error → `unavailable`
   - "no active credentials" in body → `missing_credentials`
3. Unit tests for `orderNinerouterChatModels`:
   - Preferred model first
   - Gemini Flash Lite models prioritized
   - NVIDIA/free models next
   - Deduplication
4. Unit tests for `isUsableNinerouterChatModel`:
   - `auto` / `openai/auto` → false
   - `gemini/gemini-2.5-flash` → true
   - empty string → false
5. Unit tests for `getNinerouterCandidateRoots`:
   - With `process.env.NINEROUTER_URL` set
   - With config values
   - With IPv4 fallback
   - With default fallback
6. Provider-policy tests for 9Router priority when `primaryProvider=ninerouter`
7. Fallback tests when 9Router is down (most already exist)
8. Doctor tests for 9Router diagnostics output (integration test)
9. Vision model promotion tests

### Step F — UI (later)

1. Show 9Router health and discovered model count in provider status panel
2. Show which 9Router model is active for current task
3. Show why 9Router was skipped (if applicable)

---

## Appendix A: Key Files Involved

| File | Role |
|---|---|
| `src/ai/ninerouter.ts` | Discovery, health check, model ordering, error classification, probing |
| `src/ai/provider-policy.ts` | Credential check, provider usability, preference ordering, 9Router-specific credential logic |
| `src/ai/smart-router.ts` | Task-based routing, candidate iteration, 9Router model failure tracking, `getRuntimeProviderModels` |
| `src/ai/model-registry.ts` | Dynamic registry for discovered models, `getCandidatesForTask`, ordering within 9Router |
| `src/ai/client-factory.ts` | Creates OpenAI-compatible client for 9Router |
| `src/ai/client.ts` | Legacy router, also handles 9Router fallback candidates |
| `src/ai/provider-capabilities.ts` | Hardcoded vision capability map for 9Router models |
| `src/ai/orchestration/planner.ts` | Task classification (needs to connect to 9Router model selection) |
| `src/ai/orchestration/types.ts` | Orchestration plan types |
| `src/config/keys.ts` | Provider type, config interface, env var overrides, defaults |
| `src/cli.ts` | Provider selection prompt, fallback display, same-endpoint dedup |
| `src/utils/doctor.ts` | `check9RouterDetailed` and 9Router status in doctor output |
| `src/web/api.ts` | Vision model caching and candidate building for 9Router |

## Appendix B: Env Var Reference

```
NINEROUTER_URL=http://localhost:20128        # Root URL (default: http://localhost:20128)
NINEROUTER_API_KEY=sk-...                    # Optional Bearer token
NINEROUTER_MODEL=oc/deepseek-v4-flash-free   # Preferred chat model
HYSA_9ROUTER_CHAT_MODEL=...                  # Alias for NINEROUTER_MODEL
HYSA_9ROUTER_VISION_MODEL=...                # Explicit vision model
HYSA_9ROUTER_MAX_MODEL_ATTEMPTS=8            # Max 9Router models per request
HYSA_PRIMARY_PROVIDER=ninerouter             # Future: make 9Router primary
```
