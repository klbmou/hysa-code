# HYSA Architecture Audit — Deep Dive

> Generated: 2026-06-24  
> Audit scope: `src/brain/*`, `src/agent/*`, `src/tools/*`, `src/web/*`, `src/ai/*` (9router focus)  
> Context: 131 deterministic tests passing across all subsystems

---

## 1. System Topology Blueprint

```
┌──────────────────────────────────────────────────────────────────────────┐
│                           USER (CLI / Web UI)                            │
└────┬──────────────────────────────────────────────────┬──────────────────┘
     │                                                  │
     ▼                                                  ▼
┌─────────────────┐                           ┌────────────────────────────┐
│   CLI (cli.ts)   │                           │   Web Server (server.ts)   │
│  readline loop   │                           │  Express + Rate Limiters    │
│  /brain commands │                           │  23 API routes             │
└────────┬─────────┘                           └──┬───────────┬─────────────┘
         │                                        │           │
         │  ┌──────────────────────────────────────┘           │
         │  │   ┌──────────────────────────────────────────────┘
         ▼  ▼   ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                      api.ts (Web API handlers)                           │
│  handleChat / handleChatStream / continueChat                            │
│  classifyTask → decideProjectMode → createOrchestrationPlan             │
│  → selectContext() → client.sendMessage() → answerQuality               │
│  → recordWebChatTurn()                                                   │
└────────────────────┬───────────────────────────────────┬─────────────────┘
                     │                                   │
                     ▼                                   ▼
┌────────────────────────────────────┐     ┌──────────────────────────────┐
│      AI Client Layer (client.ts)    │     │     Agent Layer              │
│  createSmartRouter() → smart-router │     │  tool-planner.ts             │
│  fallback chain with cooldown       │     │  memory-context.ts           │
│  tries providers in order           │     │  multi-step-agent.ts         │
│  records success/failure to graph   │     │  execution-loop.ts           │
└──────────┬─────────────────────────┘     └──────────┬───────────────────┘
           │                                         │
           ▼                                         ▼
┌──────────────────────┐              ┌──────────────────────────────┐
│    9Router (ninerouter.ts)           │      Tool Registry            │
│  discoverNinerouter()                │  runTool() dispatch          │
│  probe9RouterModel()  ◄───────────►  │  ┌──────────────────────┐    │
│  hydrateNinerouterConfig()           │  │ list_files  (safe)    │    │
│  order models per task               │  │ read_file   (safe)    │    │
│  error classification               │  │ write_file  (review)  │    │
│  caching / TTL                       │  │ run_command (review)  │    │
└──────┬───────────────────────────────┘  │ move_mouse  (review)  │    │
       │                                  │ click_mouse (review)  │    │
       ▼                                  │ type_keyboard(review) │    │
┌──────────────────────┐                  │ press_key   (review)  │    │
│ AI Providers          │                  └──────────────────────┘    │
│ OpenRouter, Gemini,   │                  └──────────────────────────────┘
│ DeepSeek, OpenAI,     │                           │
│ Groq, Ollama, etc.    │                           ▼
└──────────────────────┘              ┌──────────────────────────────┐
                                       │      Brain / Memory Layer    │
                                       │  ┌────────────────────────┐ │
                                       │  │ Experience Graph        │ │
                                       │  │ graph-store.ts          │ │
                                       │  │ upsertNode / searchGraph│ │
                                       │  │ fuzzy dedup + merge     │ │
                                       │  │ cleanup / compaction    │ │
                                       │  └───────────┬────────────┘ │
                                       │              │               │
                                       │  ┌───────────▼────────────┐ │
                                       │  │ Context Selector        │ │
                                       │  │ context-selector.ts     │ │
                                       │  │ scoreRelevance()        │ │
                                       │  │ budget allocation       │ │
                                       │  │ formatSelectedContext   │ │
                                       │  └───────────┬────────────┘ │
                                       │              │               │
                                       │  ┌───────────▼────────────┐ │
                                       │  │ Memory Context          │ │
                                       │  │ memory-context.ts       │ │
                                       │  │ git fallback fallback   │ │
                                       │  │ extractFilesFromItems   │ │
                                       │  └───────────┬────────────┘ │
                                       │              │               │
                                       │  ┌───────────▼────────────┐ │
                                       │  │ Recall (buildRecall)    │ │
                                       │  │ recall.ts + cache.ts   │ │
                                       │  │ intent detection       │ │
                                       │  └────────────────────────┘ │
                                       │                              │
                                       │  ┌────────────────────────┐ │
                                       │  │ Session Tracking        │ │
                                       │  │ session-tracker.ts(CLI) │ │
                                       │  │ web-session.ts (Web)    │ │
                                       │  │ recordWebChatTurn()     │ │
                                       │  └────────────────────────┘ │
                                       └──────────────────────────────┘
```

### Data Flow Legend

```
(A) Chat Request Path:     User → server.ts → api.ts → smart-router → 9Router → Provider
(B) Memory Injection:      api.ts → selectContext() → graph-store → format → prompt
(C) Auto-Save:             api.ts → recordWebChatTurn() → upsertNode() + appendBrainEvent
(D) Tool Planning:         api.ts/CLI → planToolActionsForTask() → execution-loop → runTool()
(E) OS Control:            planToolActionsForTask() → os-control.ts → PowerShell user32.dll
(F) Memory Context:        tool-planner/multi-step → memory-context.ts → selectContext() → git
```

---

## 2. Component Directory & Roles

### 2.1 Brain/Memory (`src/brain/`)

| File | Lines | Role |
|------|-------|------|
| `graph-store.ts` | 689 | **Experience Graph** — persistent node/edge store in `.hysa/brain/experience-graph.json`. `upsertNode()` with fuzzy dedup (Jaccard similarity >0.4) for lessons/decisions. `searchGraph()` full-text via `label.includes(q)`. `mergeNodes()` consolidates duplicates. `cleanupGraph()` prunes stale events >30d. `compactGraph()` caps at 500 nodes by priority. Auto-logging helpers: `logProviderSuccess/Failure`, `logTestPassed`, `logLesson`, `logDecision`. |
| `context-selector.ts` | 362 | **Active Memory Injector** — `selectContext()` scores graph nodes by relevance (40%), importance (25%), confidence (20%), recency (15%). Budget allocation per complexity: simple=800chars, code=2000, planning=3000, provider=1500. Filters: skips low-confidence provider events, secret-detected items, non-provider items for provider-only queries. `formatSelectedContext()` renders `[Project Memory]` block for system prompt injection. |
| `recall.ts` | 1079 | **User-Facing Recall** — `buildRecallContext()` with 9 intent classes (none, project_context, bug_history, provider_history, browser_history, decision_history, lesson_history, skill_history, session_recall). Uses pattern-based intent detection (no AI). Scoring via token overlap, stemmed matching, fuzzy proximity. 5-minute TTL cache in `recall-cache.ts`. Used by CLI `/brain recall` and web recall endpoint. |
| `recall-cache.ts` | - | In-memory TTL cache keyed by `(message + optionsMask)`. 5min default expiry. |
| `web-session.ts` | 190 | **Web Chat Session Tracking** — `recordWebChatTurn()` writes to both event log (`appendBrainEvent`) and experience graph (`upsertNode`). In-memory session map (no persistence between restarts). Summarizes messages (1K user / 1.2K assistant max), redacts secrets. Session created on first request, stored in frontend localStorage. |
| `session-tracker.ts` | 399 | **CLI Session Tracking** — File-backed JSON persistence in `.hysa/brain/session-state.json`. Tracks events (command_run, file_edited, etc.). `saveSessionToBrain()` persists decisions/lessons via memory-writer. `generateSummary()` builds human-readable session report. Persistent across CLI restarts. |
| `store.ts` | - | Low-level file I/O for brain directory. `appendBrainEvent()` writes JSONL to `experience-log.jsonl`. `readProjectMap()` reads `project-map.json`. `redact()` strips API keys/tokens. |
| `web-recall.ts` | - | Thin wrapper: `buildWebRecallContext()` calls `selectContext()` + `formatSelectedContext()` with metadata tracking. Used by web API for memory injection. |
| `graph-types.ts` | - | TypeScript interfaces for `ExperienceGraph`, `ExperienceGraphNode`, `ExperienceGraphEdge`, `CleanupResult`, `MemorySource`. |

### 2.2 Agent Layer (`src/agent/`)

| File | Lines | Role |
|------|-------|------|
| `tool-planner.ts` | 655 | **Deterministic Planner** — `planToolActionsForTask()` classifies user text into 11 task kinds via regex patterns. Maps tasks to tool proposals (read_file, write_file, run_command, move_mouse, etc.). `buildApprovalInfo()` enforces tool policies (blocked/requires_approval/ready). `executeApprovedToolPlan()` executes only approved/ready actions. `formatPlanForDisplay()` produces human-readable output. Integrates memory context for file prioritization. |
| `memory-context.ts` | 204 | **Memory Context Bridge** — `getMemoryContextForTask()` wraps `selectContext()` and adds git fallback. When graph is empty, runs `git diff HEAD~5 HEAD` (3s timeout) to extract recent file changes. Returns `MemoryContextResult` with recentMemories, relevantMemories, projectFacts, relevantFiles, memoryHits, memoryUsed. |
| `multi-step-agent.ts` | 458 | **Multi-Step Execution Loop** — `executeMultiStepPlan()` runs up to 3 iterations of plan→execute→observe→decide. Deterministic `observe()` classifies tool results into 22 observation types. `decide()` returns CONTINUE/COMPLETE/STOP/BLOCKED. `createNextPlan()` replans based on prior failures (e.g., command failed → read config files). `actionFingerprint()` detects duplicate actions across iterations. |
| `execution-loop.ts` | 215 | **Single-Step Execution Loop** — `runToolExecutionLoop()` plans then filters actions into blocked/pending/ready. Executes approved+ready actions. Returns structured `ToolExecutionLoopResult`. Used by CLI `hysa agent run`. |
| `agent-api.ts` | - | Web API handlers for `POST /api/agent/plan-tools` and `POST /api/agent/execute-tools`. The plan-tools endpoint stores plan in server-side Map (client cannot mutate). Execute-tools only runs IDs from `approvedActionIds`. |

### 2.3 Tool System (`src/tools/`)

| File | Lines | Role |
|------|-------|------|
| `registry.ts` | 82 | Central `Map<string, ToolDefinition>`. `registerTool()` adds, `runTool()` dispatches with approval check + action logging. 8 registered tools (4 original + 4 OS control). |
| `types.ts` | 33 | `ToolDefinition` interface: name, description, riskLevel ('safe' | 'review' | 'dangerous'), approvalPolicy ('auto' | 'requires_approval' | 'blocked'), inputSchema, run(). `ToolRunContext`: cwd, dryRun, approved, sessionId, source. `ToolResult`: ok, output, error, summary, requiresApproval, proposedAction. |
| `approval.ts` | 85 | `requiresApproval()` dispatches by policy. `isDangerousCommand()` blocks format/shutdown/regedit/rm -rf etc. `assertApprovedOrDryRun()` throws unless approved. `createApprovalRequest()` produces structured request. `sanitizeToolInputForLog()` redacts + truncates. |
| `action-log.ts` | - | JSONL writer to `~/.hysa/action-logs/`. Records timestamp, toolName, riskLevel, approved state, input/output summaries (truncated + redacted). Logging failures are non-fatal. |
| `os-control.ts` | 280 | **OS GUI Automation** — 4 tools using PowerShell user32.dll P/Invoke + System.Windows.Forms.SendKeys. `move_mouse`: `SetCursorPos(x,y)`. `click_mouse`: `mouse_event(0x02/0x08, 0x04/0x10)` for left/right down/up. `type_keyboard`: `SendKeys.SendWait(escapedText)`. `press_key`: `SendKeys.SendWait({KEY})`. All require approval. Dry-run returns preview without executing. Input validation: coordinate bounds (0-99999), text length (max 500), click count clamp (1-100). |
| `run-command.ts` | 131 | Shell execution with `execSync`. Max 8K command length, 5K output truncation. Dangerous command blocking. Platform-aware shell selection (cmd.exe vs powershell). |
| `list-files.ts` | - | Directory listing with path traversal protection. Respects `.hysaignore`. |
| `read-file.ts` | - | Text file reading with binary detection, max 1MB, path traversal prevention. |
| `write-file.ts` | - | File writing with backup + diff preview. Dry-run by default. |
| `memory-writer.ts` | - | `writeMemory()` creates graph nodes for decisions/lessons/provider events with quality scoring. `writeMemoryFromText()` auto-detects intent from natural language. Used by CLI `/brain remember`, auto-fix, and `saveSessionToBrain()`. |

### 2.4 Web Layer (`src/web/`)

| File | Lines | Role |
|------|-------|------|
| `server.ts` | 395 | Express server: 23 API routes, rate limiters (60/min general, 10/10min chat, 10/10min image), security headers, CORS origin guard, endpoint blockers for dangerous routes. Static frontend serving. Brain API routes (4) before catch-all `/api`. |
| `api.ts` | 2471 | Core web chat handlers. `handleChat()` non-streaming: classifyTask → decideProjectMode → orchestration → search → project context → brain context → client.sendMessage → answerQuality → recordChatTurn. `handleChatStream()`: same pipeline with SSE events. Language injection, vision fallback, search integration, stats follow-up detection. |
| `brain-api.ts` | - | 4 deterministic handlers: `getBrainStatusHandler` (graph stats), `getBrainRecallHandler` (recall), `getBrainRecentEventsHandler` (recent events), `getBrainInspectHandler` (detailed inspect). All wrap brain modules. |
| `agent-api.ts` | - | `handlePlanTools()` returns deterministic `AgentToolPlan`. `handleExecuteTools()` only executes approved action IDs against stored plan. Server stores plan in Map — client cannot mutate. |
| `security.ts` | - | `securityHeaders()` (CSP, X-Frame-Options, etc.), `createOriginGuard()` (allowed origins), `createEndpointBlocker()` (env-var-gated routes). |
| `rate-limiter.ts` | - | Sliding window rate limiter per IP. |

### 2.5 9Router (`src/ai/`)

| File | Lines | Role |
|------|-------|------|
| `ninerouter.ts` | 652 | **LLM Proxy Client** — `discoverNinerouter()` probes `GET /api/health` + `GET /v1/models` to discover available models. `hydrateNinerouterConfig()` writes discovery into config. `probe9RouterModel()` sends `max_tokens=8` probe to validate model health. `orderNinerouterChatModels()` sorts models by task suitability (Gemini for Arabic, free models prioritized). `classifyNinerouterFailure()` categorizes errors into 5 states (rate_limited, missing_credentials, invalid_model, unavailable, unknown_error). 30s discovery cache, 10s negative cache. |
| `smart-router.ts` | 774 | **Provider Fallback Chain** — `createSmartRouter()` builds client that tries providers sequentially. `getFallbackCandidates()` assembles ordered provider/model pairs. `tryProvider()` with adaptive timeout. Health tracking: cooldowns (rate_limit=60s, network=30s, invalid_key=persistent), recovery after 3 success. Records all failures/successes to experience graph via `logProviderSuccess()` / `logProviderFailure()`. |
| `client.ts` | - | `createClient()` entry point — checks smart router config, delegates to smart-router or single client. Intercepts for test provider (`HYSA_E2E_TEST_PROVIDER`). |
| `client-factory.ts` | - | `createSingleClient()` dispatches to provider-specific client builders (OpenRouter, Gemini, DeepSeek, etc.). |
| `model-registry.ts` | - | Static `MODEL_REGISTRY` maps `(provider, model)` → capabilities + priority. `getCandidatesForTask()` returns ordered candidates per task kind. |
| `provider-policy.ts` | - | `getBestProviderForTask()`, `isProviderUsable()`, `getRetryAfterSeconds()`, `isRateLimitError()`, `isTimeoutError()`. |
| `task-classifier.ts` | - | `classifyTask()` → 13 TaskKind values via regex patterns (simple_chat, code_edit, arabic_explanation, web_research, etc.). |
| `answer-quality.ts` | - | `evaluateAnswerQuality()` — 11 deterministic checks (empty, wrong language, mojibake, JSON leak, source leak, missing sources, manual verification request, unsafe action, overconfident, generic, missing next step). |
| `model-health.ts` | - | Cooldown tracking per provider/model. `isOnCooldown()`, `markHealth()`, `recordRequestLatency()`, `recordErrorAnalytics()`. |

---

## 3. 9Router Integration Report

### 3.1 What 9Router Is

9Router is a local OpenAI-compatible proxy (default `http://localhost:20128`) that:
- Acts as a unified gateway to multiple LLM providers
- Exposes `GET /v1/models` for model discovery
- Provides `POST /v1/chat/completions` OpenAI-compatible endpoint
- Handles rate limiting, load balancing, and failover across upstream providers

### 3.2 Discovery & Hydration Flow

```
HYSA Startup
  │
  ▼
discoverNinerouter(config)
  │
  ├─ Get candidate root URLs (env → config → default localhost:20128)
  │  └─ getNinerouterCandidateRoots() — includes ipv4 fallback
  │
  ├─ Check in-memory cache (30s TTL, 10s negative TTL)
  │
  ├─ For each root URL:
  │   ├─ GET /api/health          ← quick health check (non-fatal if 404)
  │   ├─ GET /v1/models           ← model list
  │   └─ GET /v1/models/image-to-text (if includeVision) ← vision models
  │
  ├─ Extract model IDs → filter auto models → order by tier
  │
  └─ hydrateNinerouterConfig(config)
       ├─ Sets config.ninerouterRootUrl, apiBaseUrl
       ├─ Sets config.ninerouterModel (chat model)
       ├─ Sets config.ninerouterModels (ordered list per task)
       ├─ Sets config.ninerouterVisionModel / VisionModels
       └─ Sets config.ninerouterDiscovered = true
```

### 3.3 Model Ordering Per Task

`orderNinerouterChatModels(models, preferred, taskKind)` uses `src/ai/orchestration/ninerouter-role-map.ts` to reorder models by task:

| Task Kind | Preferred Models |
|-----------|-----------------|
| `general_qa` / `arabic_explanation` | Gemini family boosted to front |
| `web_research` / `search` | Gemini family boosted |
| `code_edit` / `debugging` | DeepSeek family boosted |
| Other | Default order (preferred → default → gemini flash → free → rest) |

When `HYSA_PIN_CURRENT_MODEL=true`, the preferred model stays pinned first.

### 3.4 Probe & Health System

`probe9RouterModel()` sends a minimal `max_tokens=8` chat completion probe:

```
POST /v1/chat/completions
  model: <normalized-model-id>
  messages: [{ role: 'user', content: 'ping' }]
  max_tokens: 8
  temperature: 0
```

Results classified by `classifyNinerouterFailure()` into 5 states:
- **rate_limited** (HTTP 429 / FreeUsageLimitError) → 60s cooldown
- **missing_credentials** (HTTP 401/403, "no active credentials") → persistent cooldown
- **invalid_model** (HTTP 400/404, "model not found") → excluded from rotation
- **unavailable** (HTTP 5xx, network errors) → 30s cooldown
- **unknown_error** → treated as unavailable

These feed into `smart-router.ts` health tracking:
```
tryProvider():
  1. Check providerOnCooldown() → skip if cooling
  2. Execute with getProviderTimeout() timeout
  3. On success: markHealth('success'), recordRequestLatency()
  4. On failure: markHealth(category), logProviderFailure() to graph
  5. After 3 consecutive success → clear cooldown via recordRecoverySuccess()
```

### 3.5 Integration with Deterministic Systems

| System | How It Interfaces With 9Router |
|--------|-------------------------------|
| **Tool Planner** | No direct interface. Planner operates on tool execution, not LLM routing. Planner actions are proposed regardless of which provider handles the chat. |
| **Answer Quality** | Evaluates the final AI response AFTER it comes back through 9Router. Checks for mojibake, leaks, missing sources, etc. 9Router does not influence answer quality analysis. |
| **Memory Context** | No direct interface. Memory is retrieved from the experience graph (which stores provider failure/success data via `logProviderFailure()` / `logProviderSuccess()`). These are logged BY smart-router AFTER provider attempts. |
| **Experience Graph** | Provider events are written by smart-router after each attempt. The graph thus contains historical data like `provider_succeeded:openrouter/gpt-4o` or `provider_failed:gemini/gemini-pro:rate_limit`. |
| **OS Control Tools** | No interface. OS tools operate at the system level, independent of LLM routing. |

### 3.6 Limitations & Safeguards

1. **Single point of failure**: If 9Router is not running, HYSA falls back to direct provider clients (OpenRouter, Gemini, etc.) via `getFallbackCandidates()` in smart-router.
2. **Cache staleness**: 30s discovery cache means recently added/removed models aren't immediately visible. `clearNinerouterDiscoveryCache()` can force refresh.
3. **No streaming probe**: Probes use non-streaming POST; streaming health is only validated during actual chat.
4. **No per-model timeout tuning**: All probes use the same `timeoutMs`; actual chat uses `getProviderTimeoutForTask()` which varies by task.
5. **Rate limit escalation**: If ALL models return 429, the system reports "All currently configured providers are temporarily unavailable." No automatic retry with backoff — relies on cooldown timer expiration.

---

## 4. Experience Graph ↔ Context Selector ↔ Tool Planner

### 4.1 The Write Path

```
recordWebChatTurn() / logProviderSuccess() / logProviderFailure() / writeMemory()
  │
  ▼
upsertNode() [graph-store.ts]
  │
  ├─ Exact match by (kind + label) → update existing (merge tags, summaries, recalculate importance)
  ├─ Fuzzy match for lessons/decisions (Jaccard >0.4) → merge with higher-confidence wins
  └─ No match → create new node with scored importance/confidence
        │
        ▼
  writeExperienceGraph(graph)
    ├─ redact() secrets
    ├─ Write JSON to experience-graph.json
    └─ invalidateRecallCache()  ← clears recall cache so fresh data is served
```

### 4.2 The Read Path (Context Injection)

```
api.ts / cli.ts → selectContext(message, taskKind)
  │
  ├─ detectComplexity() → budget (800/2000/3000/1500 chars)
  ├─ extractKeywords() → tokens minus stop words
  ├─ Fast path: short non-memory messages (<3 words, no memory keywords) → skip
  ├─ Gather candidates:
  │   ├─ Pinned decisions always included
  │   ├─ Per-keyword searchGraph() hit
  │   └─ Full-message fallback search
  ├─ Score each candidate:
  │   relevanceScore  (40%) = keyword matches in label+summary
  │   importanceScore (25%) = node.importance (default 50)
  │   confidenceScore (20%) = node.confidence (default 50)
  │   recencyScore    (15%) = age buckets (1d=100, 7d=80, 30d=50, 90d=20, older=5)
  ├─ Filter:
  │   ├─ Skip secrets
  │   ├─ Skip low-confidence provider events (unless query mentions provider)
  │   ├─ For provider-only queries: skip non-provider nodes
  │   └─ For code queries: skip generic events (not fix/bug/test related)
  ├─ Select top-N within budget (max 5 items, total < budget chars)
  └─ formatSelectedContext() → "[Project Memory]\n  [kind] label: summary\n"
        │
        ▼
  Injected into perQueryPrompt ← system prompt for AI
```

### 4.3 The Read Path (Tool Planner Memory)

```
planToolActionsForTask() with memoryContext
  │
  ├─ memoryContext.relevantFiles → replaces generic list_files fallback
  │  (for code_edit, debug_error, file_read, project_scan tasks)
  ├─ User-specified files always take priority over memory files
  ├─ memoryReasoning → e.g., "Memory shows recent work in: src/web/api.ts"
  └─ memoryUsed / memoryHits → propagated to plan metadata
        │
        ▼
  multi-step-agent.ts
    ├─ executeMultiStepPlan() calls getMemoryContextForTask() at start
    ├─ Passes memoryContext to first and subsequent plans
    └─ Result includes memoryUsed + memoryHits
```

---

## 5. State Persistence: CLI vs Web UI

### 5.1 CLI Session (`session-tracker.ts`)

- **Storage**: File-backed `.hysa/brain/session-state.json`
- **Lifetime**: Single CLI invocation. Persistent across restarts (loads existing running session on start).
- **Events**: command_run, file_read, file_edited, tool_used, error_encountered, auto_fix, provider_fallback, memory_injected
- **Save to brain**: `saveSessionToBrain()` fires at session end — writes decisions, lessons, summaries as graph nodes via `memory-writer.ts`.
- **Summary**: `generateSummary()` produces session report with duration, commands, files, decisions, lessons, unresolved issues, build/test status.

### 5.2 Web Session (`web-session.ts`)

- **Storage**: In-memory `Map<string, WebSessionInfo>`. **NOT persisted** between server restarts.
- **Lifetime**: Created per `sessionId` (UUID v4, 12 chars). Stored in frontend `localStorage`. Lives as long as the server process runs.
- **Events**: Only `task_completed` — recorded via `recordWebChatTurn()`.
- **Save to brain**: On every chat turn — writes to both event log (`appendBrainEvent`) and experience graph (`upsertNode`). This is the critical dual-write that makes web chat turns discoverable by recall.
- **Session fields**: sessionId, createdAt, updatedAt, messageCount, lastTaskKind, lastLanguage, lastProvider, lastModel, usedSearch, usedVerification.

### 5.3 Key Difference

| Aspect | CLI | Web |
|--------|-----|-----|
| Session persistence | File-backed (survives restarts) | In-memory (lost on restart) |
| Event recording | `recordEvent()` per action | `recordWebChatTurn()` per turn |
| Brain save | On `saveSessionToBrain()` (manual/end) | On every chat turn (auto) |
| Recall source | Event log + lessons.md + decisions.md + graph | Graph only (via upsertNode) |
| Graph node content | Full session summary via memory-writer | User message + assistant response summaries |

The web session data IS persisted to the experience graph on every turn, so even though the `WebSessionInfo` map is lost on restart, the graph nodes survive and remain discoverable.

---

## 6. Safety & Execution Bounds

### 6.1 OS Control Tools: PowerShell Mechanism

Each tool constructs and executes a PowerShell script via `execSync()`:

**move_mouse:**
```powershell
Add-Type @"
using System; using System.Runtime.InteropServices;
public class Win32 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
}
"@
[Win32]::SetCursorPos(x, y)
```

**click_mouse:**
```powershell
# Left button: MOUSEEVENTF_LEFTDOWN=0x02, MOUSEEVENTF_LEFTUP=0x04
# Right button: MOUSEEVENTF_RIGHTDOWN=0x08, MOUSEEVENTF_RIGHTUP=0x10
[Win32]::mouse_event(0x02, 0, 0, 0, 0)  # down
Start-Sleep -Milliseconds 30
[Win32]::mouse_event(0x04, 0, 0, 0, 0)  # up
```

**type_keyboard / press_key:**
```powershell
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait('text or {ENTER}')
```

### 6.2 Approval Enforcement Chain

The `requires_approval` policy is enforced at **five layers**:

| Layer | Mechanism | File |
|-------|-----------|------|
| **1. Tool Definition** | `approvalPolicy: 'requires_approval'` hardcoded per tool | `os-control.ts:184,241,298,355` |
| **2. Registry Dispatch** | `requiresApproval()` checks policy, returns true for requires_approval | `approval.ts:29-36` |
| **3. Planner Proposal** | `buildApprovalInfo()` for os_control tools returns `{riskLevel:'review', approvalPolicy:'requires_approval', status:'requires_approval'}` | `tool-planner.ts:194-197` |
| **4. Execution Loop** | `executeWithApproval()` only runs actions where `status === 'ready'` or ID is in `approvedActionIds` | `execution-loop.ts:73-108` |
| **5. Web API** | `handleExecuteTools()` only runs action IDs in `approvedActionIds`; plan is stored server-side — client cannot mutate | `agent-api.ts` |

Additionally, each tool validates its own input at runtime:

- **move_mouse**: coordinates clamped to `0 <= x,y <= 99999`. Rejects negatives and out-of-range.
- **click_mouse**: button validated as `'left' | 'right'`. Count clamped to `1 <= count <= 100`.
- **type_keyboard**: text truncated to 500 chars. Rejects empty text.
- **press_key**: key validated non-empty.

### 6.3 Dry-Run Guarantee

All four OS control tools implement the same dry-run pattern:

```
if (context.dryRun):
  return { ok: true, summary: "[DRY-RUN] Would ...", requiresApproval: true, proposedAction: {...} }

if (!context.approved):
  return { ok: false, error: "... requires approval", requiresApproval: true }
```

This means:
- Dry-run never executes PowerShell
- Unapproved normal mode never executes PowerShell
- PowerShell only runs when BOTH `dryRun === false` AND `approved === true`

---

## 7. Data Lifecycle Trace: Single Web Chat Request

### Step-by-step walkthrough of `POST /api/chat` (non-streaming)

```
1. HTTP Request
   POST /api/chat  body: { messages: [...], sessionId?: "abc123" }
   │
   ▼
2. server.ts:145-153
   → Rate limiter check (10/10min per IP)
   → handleChat(req.body)
   │
   ▼
3. api.ts — handleChat() entry
   ├─ 3a. Extract messages array, validate no empty messages
   ├─ 3b. Extract sessionId from body
   ├─ 3c. getOrCreateWebSession(sessionId) → WebSessionInfo
   │     └─ Returns existing or creates new (stored in memory map)
   ├─ 3d. Check for image attachments → vision fallback candidates
   ├─ 3e. Append attachment text content as context in messages
   │
   ▼
4. api.ts — Classification & Planning
   ├─ 4a. classifyTask(lastMessage) → taskKind (simple_chat | code_edit | ...)
   ├─ 4b. decideProjectMode(lastMessage) → needs project tree?
   ├─ 4c. createOrchestrationPlan() → metadata only (no execution)
   ├─ 4d. generatePlan() → execution plan for frontend display
   ├─ 4e. Check isCapabilityQuestion() → inline capability info
   ├─ 4f. Check SEARCH_PATTERNS + detectStatsFollowUp() + shouldSearchEntity()
   │     └─ If matched: searchWeb() → formatSearchResults() → inject into messages
   │
   ▼
5. api.ts — Brain Context Injection
   ├─ 5a. selectContext({ message, taskKind }) → SelectedContext
   │     └─ Reads experience graph → scores → selects within budget
   ├─ 5b. formatSelectedContext(selected) → "[Project Memory]\n  ..."
   ├─ 5c. Injected into perQueryPrompt (system prompt fragment)
   │
   ▼
6. api.ts — Provider Selection & AI Call
   ├─ 6a. injectLanguageInstruction() → Arabic instruction if detected
   ├─ 6b. sanitizeMessagesForTextModel() → strip image_url for text-only providers
   ├─ 6c. assertNoImagePayload() → hard validation
   ├─ 6d. client.sendMessage(messages, systemPrompt, signal)
   │     └─ createClient() → createSmartRouter() → getFallbackCandidates()
   │           │
   │           ▼
   │     smart-router.ts:95-300
   │       ├─ Hydrate 9Router config if not already
   │       ├─ Get candidates: ordered (provider, model) pairs
   │       ├─ For each candidate:
   │       │   ├─ Check isOnCooldown(provider, model)
   │       │   ├─ tryProvider() with adaptive timeout
   │       │   │   ├─ 9Router probe → actual POST /v1/chat/completions
   │       │   │   ├─ On success: markHealth('success'), logProviderSuccess() → graph
   │       │   │   └─ On failure: markHealth(errorCategory), logProviderFailure() → graph
   │       │   └─ Return on first success
   │       └─ All fail → "All free providers busy" error
   │
   ▼
7. api.ts — Post-Processing
   ├─ 7a. evaluateAnswerQuality(response) → AnswerQualityResult
   │     └─ 11 checks: empty, language mismatch, mojibake, JSON leak, etc.
   ├─ 7b. cleanObviousAnswerArtifacts(response) → strip trailing source JSON
   ├─ 7c. recordWebChatTurn({ sessionId, userMessage, assistantResponse, taskKind, ... })
   │     └─ appendBrainEvent() → experience-log.jsonl
   │     └─ upsertNode({ kind: 'event', label, summary, tags }) → experience-graph.json
   ├─ 7d. updateWebSession({ sessionId, taskKind, provider, ... }) → increment messageCount
   │
   ▼
8. HTTP Response
   {
     message: { role: 'assistant', content: '...' },
     sessionId: 'abc123',
     answerQuality: { ok: true, score: 100, issues: [] },
     recallUsed: true,
     recallItemCount: 3,
     recallChars: 1200,
     provider: 'ninerouter',
     model: 'oc/deepseek-v4-flash-free',
   }
```

### Total path through subsystems:
```
server.ts → api.ts → context-selector.ts → graph-store.ts → smart-router.ts
  → ninerouter.ts → external API → ninerouter.ts → smart-router.ts
  → answer-quality.ts → web-session.ts → graph-store.ts → api.ts → server.ts
```
