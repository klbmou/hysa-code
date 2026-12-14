# HYSA Core System Audit

> Generated: 2026-06-21  
> Audit scope: Full project discovery from `src/`, `web/src/`, `tests/`, `docs/brain/`

## 1. What HYSA Code Currently Is

HYSA Code is a developer assistant that runs as:
- **CLI chat** (`hysa chat`, `hysa doctor`, `hysa brain`, etc.)
- **Web UI chat** (React SPA served via Express backend)
- **Student chat** (Souji AI — separate Arabic educational assistant endpoint)

It provides:
- Multi-provider AI chat (OpenRouter, Gemini, DeepSeek, OpenAI, Groq, Ollama, OpenCode Zen, Anthropic Proxy, local OpenAI-compatible)
- Smart provider routing with 9Router discovery
- Task-based routing (Arabic → Gemini, code → DeepSeek, etc.)
- Provider fallback chain with cooldown/health tracking
- Web search (Tavily/Serper/Brave/DuckDuckGo)
- Image/PDF/file upload with vision fallback
- Image generation (Pollinations.ai proxy)
- Project-aware context (file tree, ranked files, config detection)
- Brain/memory system (experience graph, lessons, decisions, project map)
- Verification planner (typecheck, build, test, smoke)
- Tool execution loop (read file, run command)
- Student/Arabic educational assistant endpoint

## 2. Main Architecture

### 2.1 CLI (`src/cli.ts`)

The CLI is a readline-based interactive loop (`chatLoop`) with:
- System prompt built by `buildSystemPrompt()` from `src/prompts/system.ts`
- Message history tracked in memory; truncation via `truncateMessages()` if approaching token limits
- Provider selection via `createClient()` → `sendMessage()`/`sendMessageStream()` through the smart router
- Web search via `SEARCH_PATTERNS` (same set as web API), `shouldSearchEntity()`, and `detectStatsFollowUp()` (**note: stats follow-up detection is MISSING in CLI**)
- Brain/memory integration: `selectContext()` + `formatSelectedContext()` on every non-trivial message, `containsMemoryTrigger()` + `writeMemoryFromText()` for auto-saving user memories
- Session tracking: `recordEvent()`, `endSession()`, `saveSessionToBrain()`
- `/brain recall` subcommand using `buildRecallContext()` (not auto-triggered)
- `chatOnce()` (used by `hysa chat --message "..."`) uses a **hardcoded system prompt** instead of `buildSystemPrompt()` — a known defect

Key files: `src/cli.ts` (~4610 lines), `src/ai/client.ts`, `src/ai/smart-router.ts`

### 2.2 Web UI (`web/src/`)

React SPA with routes:
- `#/landing` — Landing page (three-column: sidebar | main | inspector)
- `#/chat` — Main chat interface
- `#/files` — File browser
- `#/duck` — Debug/Duck mode

Key components:
- `Composer.tsx` — Textarea input + file/image attachment + voice + image gen buttons
- `MessageBubble.tsx` — Renders messages with Markdown, source chips, attachment cards, code blocks
- `PlanCard.tsx` — Execution plan display
- `RightPanel.tsx` — Provider info, settings, fallback status
- `FileTree.tsx` — File explorer sidebar
- `TopBar.tsx` — Provider/model status bar

Known defects:
- **Composer textarea lacks auto-resize** — `rows={1}`, `max-height: 80px`, no JavaScript resize. Pasted content is fully preserved but the user sees only 1 line.
- "Sources:" section stripping uses garbled Unicode for Arabic patterns

### 2.3 Web Backend (`src/web/`)

Express server with:
- `POST /api/chat` — Non-streaming chat via `handleChat()`
- `POST /api/chat/stream` — SSE streaming via `handleChatStream()`
- `POST /api/chat/continue` — Tool continuation
- `POST /api/student` — Student chat
- `GET /api/status` — Provider/model status
- `GET/POST /api/config` — Settings management
- `POST /api/image/generate` — Pollinations image generation
- `GET /api/image/proxy` — Server-side image fetch
- `POST /api/run` — (gated) Execute command
- `GET /api/yolo` — (gated) YOLO mode status

### 2.4 AI Router (`src/ai/`)

The `createClient()` function in `client.ts` builds a client that wraps the smart router. Flow:
1. `createClient(config)` → checks if smart router is usable
2. Builds fallback candidates via `getFallbackCandidates()`
3. Each candidate attempts via `tryProvider()` with adaptive timeout
4. Provider health is tracked: cooldowns, error categorization, recovery
5. `sendMessage()` tries candidates sequentially, returns first success
6. `sendMessageStream()` same with streaming

### 2.5 Providers (`src/ai/`)

- `client-factory.ts` → `createSingleClient()` dispatches to provider-specific client builders
- `provider-policy.ts` → `providerModelHasActiveCredentials()`, `getBestProviderForTask()`, `isProviderUsable()`
- `model-registry.ts` → Static `MODEL_REGISTRY` maps `(provider, model)` → capabilities + priority
- `provider-capabilities.ts` → Vision capability per `(provider, model)` pair
- `task-classifier.ts` → `classifyTask()` routes to 13 `TaskKind` values: `simple_chat`, `code_edit`, `arabic_explanation`, `web_research`, `image_vision`, etc.
- `ninerouter.ts` → Discovers models via `GET /v1/models`, hydrates config, probes availability
- `model-health.ts` → Cooldown tracking, latency recording, error categorization, recovery tracking

### 2.6 9Router (`src/ai/ninerouter.ts`)

9Router is a local proxy that:
- Discovers available models via `GET /v1/models` endpoint
- Registers with the smart router as both a provider and a fallback coordinator
- Probes model health with small test requests (`max_tokens=8`)
- Promotes vision-capable chat models from its discovery to vision fallback
- Caches discovery results per process; cache can be cleared via `clearNinerouterDiscoveryCache()`

### 2.7 Task Classifier (`src/ai/task-classifier.ts`)

Classifies the last user message into one of these `TaskKind` values:
- `simple_chat` — Short, no action keywords, < 60 chars
- `code_edit` — Contains edit/code keywords
- `project_scan` — Project-aware request
- `arabic_explanation` — Arabic text with no code keywords, > 15 chars
- `web_research` — Search-related keywords
- `image_vision` — Has image attachments
- `code_review`, `debugging`, `coding_qa`, `general_qa`, `long_context`, `long_reasoning`, `planning`

Classification inspects the **last user message only**. It never modifies messages.

### 2.8 Orchestration Planner (`src/ai/orchestration/`)

Metadata-only planner that classifies a user message into:
- `taskKind`, `language`, `needsProjectContext`, `needsWebSearch`, `needsVision`
- `sourceRequirement`, `workerRoles`, `verification`, `riskLevel`

Output is logged and attached to `ChatResult.orchestration` but not used to drive any execution changes.

### 2.9 Verification Planner (`src/ai/planner.ts`)

Generates a structured `ExecutionPlan` with steps for:
- `typecheck`, `build`, `test`, `smoke`, `provider_fallback_tests`, `source_check`, `manual_visual_review`
- Steps depend on task kind and detection of which system areas are affected
- Used for plan events sent to the frontend and tool execution tracking

### 2.10 Brain/Memory System (`src/brain/`)

- **`store.ts`** — Low-level file I/O for `.hysa/brain/` directory (project-map.json, experience-log.jsonl, lessons.md, decisions.md, session-state.json)
- **`graph-store.ts`** — Experience graph (nodes + edges with quality scores, fuzzy dedup, pruning)
- **`context-selector.ts`** — Active memory injection: scores graph nodes per message, injects `[Project Memory]` into system prompt. Used by both CLI and web API.
- **`recall.ts`** — User-facing recall with intent detection (`lesson_history`, `decision_history`, etc.). Only used by CLI `/brain recall` command — NOT auto-triggered.
- **`session-tracker.ts`** — Tracks CLI session state. NOT used by web API.
- **`memory-writer.ts`** — Auto-saves memories from user keywords. Used by CLI only, NOT web API.
- **`project-map.ts`** — Scans project structure. Only used by CLI `hysa brain map`.

### 2.11 Tools/Search/Files/Images

- **`src/tools/web-search.ts`** — `searchWeb()` dispatches to Tavily / Serper / Brave / DuckDuckGo
- **`src/tools/entity-detector.ts`** — `shouldSearchEntity()` detects name/handle lookups
- **`src/tools/browser.ts`** — Playwright browser automation (separate from search)
- **`src/files/reader.ts`** — File reading with ignore-list support
- **`src/files/writer.ts`** — File writing with backup and preview diff

## 3. Message Flow

### 3.1 Web Chat Message Flow

```
User types in textarea → Composer.tsx handleSend()
  → App.tsx sendMessage(text, attachments)
  → buildMessages() constructs {role, content}[] from ChatItem[]
  → fetch POST /api/chat or /api/chat/stream
  → server.ts route → handleChat() or handleChatStream()
  → api.ts:
      1. Load config, validate messages array
      2. Check for image attachments → vision fallback if needed
      3. Inject attachment text content as context
      4. classifyTask() on last user message
      5. decideProjectMode() for project context
      6. createOrchestrationPlan() (metadata only)
      7. generatePlan() for execution plan
      8. Check capability questions, web search patterns, entity detection
      9. Build system prompt with project info
     10. selectContext() for brain memory injection
     11. sanitizeMessagesForTextModel() for text-only providers
     12. assertNoImagePayload() hard validation
     13. client.sendMessage() or sendMessageStream() through smart router
     14. Tool continuation loop (YOLO mode only)
     15. Return result as JSON or SSE events
```

### 3.2 CLI Chat Message Flow

```
User types in readline → cli.ts chatLoop()
  → Same core logic as web API via cli.ts:handleUserMessage()
  → Plus: session tracking, memory auto-save from keywords, /brain commands
  → Calls buildSystemPrompt() with project context
  → Calls selectContext() + formatSelectedContext()
  → Calls client.sendMessage() through smart router
```

### 3.3 Smart Router Flow

```
createClient(config) in client.ts:
  1. Check if config has smart router enabled
  2. getFallbackCandidates() — builds ordered list of (provider, model) pairs
  3. For each candidate:
     a. providerModelHasActiveCredentials() check
     b. isProviderOnCooldown() check
     c. tryProvider() with getProviderTimeout() timeout
     d. On failure: categorize error, record health, try next
     e. On success: return response
  4. If all fail: return "All free providers busy" error
```

### 3.4 Provider Selection Flow

```
applyTaskBasedRouting() in smart-router.ts:
  1. Get candidates from getCandidatesForTask() (model-registry.ts)
  2. Apply task-based reordering:
     - Arabic text + general_qa → move Gemini candidates to front
     - Search/web_research → move Gemini candidates to front
     - Others: keep default order (DeepSeek first for code, etc.)
  3. Get runtime provider models from 9Router discovery
  4. Filter by active credentials, skip cooldown providers
  5. Return ordered candidate list
```

## 4. Where Memory/Brain Is Used

| Component | CLI Chat | Web Chat | Notes |
|-----------|----------|----------|-------|
| `selectContext()` + `formatSelectedContext()` | ✅ Line 2448 | ✅ Lines 1240, 2020 | Active in both |
| `containsMemoryTrigger()` + `writeMemoryFromText()` | ✅ Line 2246 | ❌ Not used | Auto-save from keywords |
| `buildRecallContext()` | ✅ Only in `/brain recall` | ❌ Not used | Not auto-triggered |
| `recordEvent()` / `endSession()` / `saveSessionToBrain()` | ✅ Active | ❌ Not used | Session tracking |
| Provider health logging | ✅ Active | ✅ Active | From smart-router |
| `buildSystemPrompt()` with project info | ✅ | ✅ | Project tree injection |
| `injectLanguageInstruction()` | ❌ Not used | ✅ Lines 126, 1785, 1947 | CLI missing |

## 5. Where Web Search Is Triggered

| Trigger | Streaming API | Non-streaming API | CLI |
|---------|---------------|-------------------|-----|
| SEARCH_PATTERNS (explicit) | ✅ | ✅ | ✅ |
| detectStatsFollowUp() | ✅ (set but **NOT executed**) | ✅ | ❌ Missing |
| shouldSearchEntity() | **❌ Missing** | ✅ | ✅ |
| isCapabilityQuestion() | ✅ | ✅ | ✅ |

## 6. Where Files/Images Are Handled

- **File upload**: Composer.tsx → App.tsx → fetch → api.ts → injects text content as user message
- **Image upload**: Composer.tsx (data URL) → App.tsx → fetch → api.ts → `buildVisionMessages()` → sent to vision-capable provider
- **Vision fallback**: api.ts `getVisionFallbackCandidates()` → tries up to 3 vision-capable providers → `buildVisionMessages()` with `image_url` parts
- **Sanitization**: `sanitizeMessagesForTextModel()` strips `image_url` parts for text-only providers
- **PDF upload**: pdf-extract.ts → 30K char limit → injected as text content

## 7. Tool System Architecture

### 7.1 Registry (`src/tools/registry.ts`)
- Central `Map<string, ToolDefinition>` with `registerTool()`, `getTool()`, `listTools()`
- `runTool()` is the single entry point for all tool execution — handles approval check, execution, and action logging
- 4 registered tools: `list_files`, `read_file`, `write_file`, `run_command`

### 7.2 Tool Types (`src/tools/types.ts`)
- `ToolRiskLevel`: `'safe' | 'review' | 'dangerous'`
- `ToolApprovalPolicy`: `'auto' | 'requires_approval' | 'blocked'`
- `ToolRunContext`: cwd, dryRun, approved, sessionId, source
- `ToolResult`: ok, output, error, summary, requiresApproval, proposedAction

### 7.3 Approval Flow (`src/tools/approval.ts`)
1. `requiresApproval()` checks tool definition policy + input content
2. `isDangerousCommand()` tests against DANGEROUS_COMMAND_BLOCKLIST + classifyCommand
3. `assertApprovedOrDryRun()` throws unless approved or dry-run
4. `createApprovalRequest()` produces structured request for UI/CLI
5. `sanitizeToolInputForLog()` redacts secrets from log input

### 7.4 Action Log Flow (`src/tools/action-log.ts`)
- Writes JSONL entries to `~/.hysa/action-logs/tool-executions.jsonl`
- Records: timestamp, toolName, riskLevel, approved, dryRun, source, cwd, inputSummary (truncated + redacted), resultSummary (truncated + redacted), error
- Logging failures are non-fatal — tool execution continues
- `getRecentActionLogs()` returns last N entries

### 7.5 Implemented Tools

| Tool | Risk | Policy | Description |
|------|------|--------|-------------|
| `list_files` | safe | auto | List files/dirs under cwd, prevents escape, respects ignore patterns |
| `read_file` | safe | auto | Read text file, prevents path traversal, max 1MB, binary detection |
| `write_file` | review | requires_approval | Write file with backup + diff preview, dry-run by default |
| `run_command` | review | requires_approval | Execute shell command, dangerous patterns blocked, dry-run by default |

### 7.6 CLI Integration
- `hysa tool list` — list all registered tools
- `hysa tool dry-run <name> -p key=value` — preview tool execution
- `hysa tool run <name> -p key=value --approve` — execute with approval
- Dry-run is default for write_file and run_command
- `--approve` flag required for non-safe tool execution
- Dangerous commands (rm -rf, format, shutdown, etc.) remain blocked even with `--approve`

### 7.7 Agent Planner → Tool Proposal Flow

The tool planner (`src/agent/tool-planner.ts`) provides deterministic task-to-tool-action mapping:

1. **`planToolActionsForTask(input)`** — Classifies task kind via pattern matching, extracts mentioned files, proposes structured actions
2. **Per-action metadata** — Each `ProposedToolAction` carries: `id`, `toolName`, `input`, `riskLevel`, `approvalPolicy`, `status`, `reason`
3. **Approval integration** — write_file/run_command always require approval; dangerous always blocked
4. **`executeApprovedToolPlan(plan, context)`** — Runs only approved actions; default dry-run
5. **`formatPlanForDisplay(plan)`** — Human-readable output for CLI

Task classification → tool mapping:
| Task Kind | Tools Proposed | Approval |
|-----------|---------------|----------|
| `simple_chat` | None | — |
| `arabic_explanation` | None (educational) | — |
| `code_edit` | read_file + write_file | write_file requires approval |
| `debug_error` | list_files + read_file | safe/auto |
| `run_tests` | run_command | Requires approval |
| `run_build` | run_command | Requires approval |
| `web_research` | None (unless files mentioned) | — |
| `file_read` | read_file | safe/auto |
| `dangerous` | blocked | never executes |

CLI: `hysa plan-tools plan "<message>"` with `--json` flag for deterministic output.

### 7.8 Tool Execution Loop Flow

The execution loop (`src/agent/execution-loop.ts`) orchestrates end-to-end tool planning and execution:

1. **`runToolExecutionLoop(input)`** — Main entry point:
   - Builds plan via `planToolActionsForTask()`
   - Classifies actions: `blocked` / `pending approval` / `ready`
   - Executes approved/ready actions via `executeApprovedToolPlan()`
   - Logs each execution to action log
   - Returns `ToolExecutionLoopResult` with compact AI context string

2. **Approval flow per action**:
   - `read_file`/`list_files` with `status: 'ready'` → auto-executed if dryRun=false
   - `write_file`/`run_command` with `status: 'requires_approval'` → only if ID in `approvedActionIds`
   - `status: 'blocked'` → never executed, listed in `blockedActions`

3. **Output safety**:
   - `truncateOutput()` limits summaries to 1000/500/300 chars
   - `stripSecrets()` redacts API keys, tokens, passwords
   - `buildToolContext()` produces compact summary for AI feedback

4. **CLI integration**:
   - `hysa agent run --message "<task>"` — dry-run mode (default)
   - `hysa agent run --message "<task>" --approve act_1,act_2 --no-dry-run` — execute specific actions
   - `hysa agent run --message "<task>" --json` — deterministic JSON output for testing

### 7.9 Answer Quality Flow

- **`evaluateAnswerQuality()`** (`src/ai/answer-quality.ts`): Deterministic post-generation quality gate.
- Checks 11 issues: empty response, wrong language, Arabic mojibake, raw JSON leak, raw source leak, missing sources, manual verification request, unsafe action without approval, overconfident claims, generic low-value, missing next step.
- **No AI calls** — all checks are regex/pattern-based.
- **Integration**: Called in both `handleChat()` (non-streaming) and `handleChatStream()` (streaming) after the AI response is received.
- **Returned metadata**: `answerQuality: { ok, score, issues, shouldRegenerate, shouldWarnOnly }` — added to `ChatResult` and SSE `done` event.
- **Streaming safety**: `shouldRegenerate` is `false` for streaming (cannot regenerate partial stream).
- **Auto-cleaning**: `cleanObviousAnswerArtifacts()` removes trailing raw source JSON and duplicated source sections.
- **No CLI integration** in this MVP — CLI already has debug logging.
- **Future**: AI-based critic for deeper semantic quality checks.

## 9. Where Answer Style/Language Is Decided

- **`injectLanguageInstruction()`** (api.ts:119-131): Appends Arabic instruction to last user message. **Not called in CLI.**
- **`buildFullSystemPrompt()`** (system.ts): Has `## Language Matching` section. Compact/minimal modes **lack this section.**
- **`buildStudentSystemPrompt()`** (api.ts:2262-2393): Separate Arabic educational prompt.
- **`chatOnce()`** (cli.ts:1088): Hardcoded English-only prompt — bypasses `buildSystemPrompt()`.
- **Orchestration `detectLanguage()`**: Sets metadata field only, no prompt injection.

## 10. Large Paste Handling Investigation

**Root cause: Visual-only.** The composer textarea:
- Has `rows={1}` and `max-height: 80px`
- Has `resize: none` (CSS)
- Has **no JavaScript auto-resize** (no `useEffect` to adjust height)
- Has no `onPaste` handler
- Does not split or truncate content in `handleSend()` — only `.trim()` is called
- The full text is stored in React state (`value`) and sent to the API

**When a user pastes a large block:**
1. The browser inserts full text into the textarea
2. `onChange` fires → `setValue(e.target.value)` stores full content
3. The textarea remains at 1 row (approx 24px), showing a scrollbar or overflow
4. The user sees only the first line and assumes only the first line was sent
5. Pressing Enter sends the **full** text — nothing is lost

**Fix (applied in v0.6.0 audit):** 
- Added auto-resize via `useEffect` that adjusts `textarea.style.height` based on `scrollHeight` (max 200px)
- Added `onPaste` handler that shows a compact "Pasted N lines / M characters" indicator for large pastes
- Added `summarizeComposerText()` helper in `web/src/utils/composer-summary.ts`
- Indicator auto-dismisses after 5 seconds

## 11. Large Paste Summary

| Aspect | Status |
|--------|--------|
| Full text preserved in state | ✅ Yes |
| Full text sent to API | ✅ Yes |
| First-line-only behavior | ❌ Not present |
| User can see pasted content | ✅ Fixed — textarea auto-resizes now |
| Shift+Enter newline works | ✅ Yes |
| Content truncation | ❌ Not present anywhere in web path |
| Paste indicator | ✅ Added (compact, auto-dismiss) |
| Max paste size | ✅ Limited only by `express.json({ limit: '50mb' })` and browser memory |

## 12. Web Message Flow (Detailed)

### 10.1 Frontend State Path

```
Composer.tsx:
  value (state)              ← onChange={(e) => setValue(e.target.value)}
  pasteSummary (state)       ← onPaste → summarizeComposerText() (if large)
  attachments (state)        ← addFiles() file upload

handleSend():
  text = value.trim()
  onSend(text, attachments)
  setValue('')               ← clears after send
```

### 10.2 Submit Path (App.tsx)

```
sendMessage(input, attachments):
  userItem = { kind: 'user_msg', content: input, attachments }
  setChatItems(prev => [...prev, userItem])
  chatMessages = buildMessages([...chatItems, userItem])
    → extracts { role, content } from user/ai ChatItems
    → filters out /commands and skipInHistory items
  payload = { messages: chatMessages, attachments? }
  fetch(POST /api/chat or /api/chat/stream, { body: JSON.stringify(payload) })
```

### 10.3 Backend Request Path (server.ts → api.ts)

```
server.ts:
  express.json({ limit: '50mb' }) ← body parsing
  POST /api/chat  → handleChat(req.body)
  POST /api/chat/stream → handleChatStream(req.body, writeEvent)

api.ts handleChatStream(req):
  1. req.messages ← full message array from frontend
  2. debugChatPayload('received', req.messages)  ← HYSA_DEBUG_WEB_CHAT_PAYLOAD logging
  3. Vision fallback if images + non-vision provider
  4. Attachment text injection
  5. classifyTask(), decideProjectMode(), createOrchestrationPlan()
  6. Web search detection → search injection
  7. Project file injection (ranked files)
  8. Brain context injection (selectContext)
  9. Map messages: { role, content } (no truncation)
  10. injectLanguageInstruction() (appends text, no truncation)
  11. sanitizeMessagesForTextModel() (image_url → text, no truncation)
  12. assertNoImagePayload() (validation only)
  13. debugChatPayload('pre-send', messages)
  14. client.sendMessageStream(messages, systemPrompt, callback)
      → passes through to smart-router → AI provider
```

### 10.4 truncateMessages Path

```
Defined in: src/context/tokens.ts:24-68

Algorithm:
  Phase 1: Remove oldest non-last messages (splice(1,1)) until under limit
  Phase 2: Truncate oldest remaining content (never the latest message)
  Phase 3: Last resort — truncate current user message (logs warning)

Usage in codebase:
  CLI (src/cli.ts:2487, 2495, 2535) — used in chatLoop
  Web API (src/web/api.ts) — IMPORTED but NEVER CALLED
```

### 10.5 Final Conclusion

**The paste/first-line bug does NOT exist in the current codebase.**
- Full multi-line text is preserved in React state, through JSON serialization, HTTP transport, Express body parsing, backend message mapping, and AI client dispatch
- No code in the web path reads only the first line or truncates to first line
- `truncateMessages()` is not called in the web API at all
- The only truncation that exists (in CLI) removes older context first, never the current user message until last resort
- The visual issue (textarea not resizing) has been fixed with auto-resize

## 13. Audit Trace

| File | Lines | Role |
|------|-------|------|
| `web/src/App.tsx` | 715-936 | sendMessage, buildMessages, fetch to API |
| `web/src/components/Composer.tsx` | 103-427 | Textarea input, paste handler, send |
| `src/web/server.ts` | 43-365 | Express routes, body parsing |
| `src/web/api.ts` | 873-1447 | handleChatStream |
| `src/web/api.ts` | 1598-2211 | handleChat |
| `src/context/tokens.ts` | 24-68 | truncateMessages definition |
| `web/src/utils/composer-summary.ts` | 1-30 | summarizeComposerText helper |

## 12. Test Architecture

### 12.1 Unit Tests vs Smoke Tests

| Test Type | Command | Network? | 9Router? | Deterministic? |
|-----------|---------|----------|----------|----------------|
| Unit tests | `npm test` | ❌ No | ❌ No | ✅ Yes |
| Network tests | `npm run test:network` | ✅ Yes (mocked servers) | ❌ No | ✅ Yes (local mocks) |
| Smoke tests | `npm run smoke:*` | ✅ Live | ✅ Required | ❌ Depends on network |

### 12.2 Test Runner Architecture

- `npm test` uses `scripts/run-tests.ps1` — runs each test file in its own `tsx --test` process
- Avoids `node:test` internal worker thread conflicts with tsx ESM loader on Windows
- 37 test files, 750+ tests, ~75s deterministic pass
- Tests that require real servers/mocks run via `npm run test:network`
- Live integration checks run via `npm run smoke:*`

### 12.3 Network-Free Policy

All unit tests (`npm test`) must:
- Not call external HTTP APIs
- Not require live 9Router
- Not require internet access
- Not depend on ports/services unless mocked
- Complete without hanging or timing out

### 12.4 Source Formatting / Stripping Notes

- `stripSourcesSection()` in `src/utils/source-stripper.ts` strips Arabic/English source sections from AI responses
- Detects headers: Sources, References, Citations, Links, مصادر, المصادر, المراجع, روابط, المصدر, مصدر
- Handles both plain and **bold markdown** variants
- Strips only when followed by numbered/bulleted items or URLs
- `web/src/App.tsx` has a local copy of the same logic (cannot import from root `src/`)
- 15 tests cover Arabic/English stripping, mojibake absence, and edge cases

## 13. Chat Parity Update (2026-06-21)

### 12.1 Stream vs Non-Stream Differences Found

| Aspect | Streaming (`handleChatStream`) | Non-Streaming (`handleChat`) | CLI (`chatLoop`) |
|--------|-------------------------------|------------------------------|-------------------|
| `injectLanguageInstruction()` | ✅ Line 1049 | ✅ Line 1799 | ✅ Lines 1100, 2556 |
| `detectStatsFollowUp()` | ✅ Lines 1130-1135 | ✅ Lines 1902-1906 | ✅ Added (chat-parity task) |
| `shouldSearchEntity()` | ✅ Lines 1146-1152 | ✅ Lines 1950-1995 | ✅ Lines 2421-2453 |
| `formatSearchResults()` | ✅ Line 1176 | ✅ Lines 1934, 1983 | ✅ Lines 2402, 2438 |
| Brain context injection | ✅ Lines 1248-1262 | ✅ Lines 2031-2049 | ✅ Lines 2457-2479 |
| Session tracking | ❌ Not used | ❌ Not used | ✅ Active |

### 12.2 Language Policy

- `injectLanguageInstruction()` always checks the **last user message**
- Arabic text → appends `"\n\nRespond in Arabic..."` instruction
- Arabic text with `"بسط"`, `"اشرح"`, `"فهمني"` → uses simplified Arabic instruction
- Explicit `"english:"`, `"speak english"`, `"answer in English"` → no injection
- Already-injected messages are detected and not double-injected
- Code content is never modified, only appended to
- English prompts are never modified

### 12.3 Search/Entity Follow-Up Flow

```
User message
  → SEARCH_PATTERNS (explicit patterns)
  → detectStatsFollowUp() (short query + previous context)
  → shouldSearchEntity() (handle/name lookup)
  → If any matched: searchWeb() → formatSearchResults() → inject into messages
```

### 12.4 Stream vs Non-Stream Comparison

Both streaming and non-streaming paths in `api.ts` use the same:
- `SEARCH_PATTERNS` regex array
- `STATS_FOLLOWUP_RE` regex
- `detectStatsFollowUp()` function
- `shouldSearchEntity()` from `entity-detector.ts`
- `formatSearchResults()` formatter
- `injectLanguageInstruction()` helper
- `selectContext()` + `formatSelectedContext()` for brain injection

### 12.5 Web Brain / Session Tracking

**Status: PHASE 1 COMPLETE (MVP)**

The web API now records chat turns to the brain event store:

- **Each chat turn** (user message + assistant response) is saved as a `task_completed` brain event
- **Session tracking**: `sessionId` is created on first request, persisted in frontend `localStorage`, and sent with every request
- **Metadata recorded**: task kind, language, provider, model, search usage, verification usage
- **Privacy**: secrets are redacted, messages are summarized (1000/1200 char limits), content is truncated not stored raw
- **Failure safety**: brain write failures are logged as warnings, never thrown

Files changed:
| Change | File |
|--------|------|
| Foundation document | `docs/brain/HYSA_INTELLIGENCE_FOUNDATION.md` |
| Import web-session in API | `src/web/api.ts` |
| `sessionId` added to `ChatRequest` | `src/web/api.ts` |
| `sessionId` added to `ChatResult` | `src/web/api.ts` |
| Session init in `handleChat()` | `src/web/api.ts` |
| Session init in `handleChatStream()` | `src/web/api.ts` |
| Session recording in success path (non-streaming) | `src/web/api.ts` |
| Session recording in success path (streaming) | `src/web/api.ts` |
| `sessionId` in SSE 'done' events | `src/web/api.ts` |
| `sessionId` state + localStorage in frontend | `web/src/App.tsx` |
| `sessionId` added to fetch payload | `web/src/App.tsx` |
| `sessionId` stored from non-streaming response | `web/src/App.tsx` |
| `sessionId` stored from streaming done event | `web/src/App.tsx` |
| Web session tests (10 tests) | `tests/web-session.test.ts` |
| Smoke script | `scripts/smoke-web-brain-session.ps1` |
| `smoke:web-brain-session` in scripts | `package.json` |

### 12.6 Web Recall Injection (Phase 2)

**Status: PHASE 2 COMPLETE**

The web API now injects brain memory into the system prompt for both streaming and non-streaming paths:

- **Dual-store writing**: `recordWebChatTurn()` now writes to both the event log (`appendBrainEvent`) AND the experience graph (`upsertNode`), making web-sourced memory discoverable by `selectContext()`
- **Shared helper**: `buildWebRecallContext()` in `src/brain/web-recall.ts` wraps `selectContext()` + `formatSelectedContext()` with metadata tracking
- **System prompt injection**: Recall is injected as a `[Project Memory]` section in `perQueryPrompt` for non-simple, non-search queries
- **Debug metadata**: `recallUsed`, `recallItemCount`, `recallChars` returned in `ChatResult` and SSE `done` events
- **Safety**: recall failures silently continue, secrets are excluded, memory capped by task complexity budget

Files changed/created:
| Change | File |
|--------|------|
| Web recall helper | `src/brain/web-recall.ts` |
| Export from brain index | `src/brain/index.ts` |
| `recordWebChatTurn()` now calls `upsertNode()` | `src/brain/web-session.ts` |
| Import `buildWebRecallContext` instead of raw `selectContext` | `src/web/api.ts` |
| Replace inline recall with helper in `handleChat` | `src/web/api.ts` |
| Replace inline recall with helper in `handleChatStream` | `src/web/api.ts` |
| Add recall metadata to `ChatResult` | `src/web/api.ts` |
| Add recall metadata to SSE done events | `src/web/api.ts` |
| Web recall tests (10 tests) | `tests/web-recall.test.ts` |
| Smoke script | `scripts/smoke-web-recall.ps1` |
| `smoke:web-recall` in scripts | `package.json` |

### 12.7 True E2E Smoke Server Harness

**Status: IMPLEMENTED (2026-06-23)**

A shared server harness (`scripts/lib/hysa-test-server.ps1`) provides reliable HYSA web server startup for E2E smoke tests.

**Why it exists:**
- Server startup via `cmd /c start` was inconsistent — the detached process was unmanaged and could fail silently
- Each smoke script duplicated fragile startup logic
- No shared diagnostics when server failed to start
- Logs were not captured for post-mortem analysis

**Canonical startup command:**
```
set PORT=<port>&& node .\node_modules\tsx\dist\cli.mjs src\web\render-start.ts
```

**Readiness endpoint:**
```
GET http://127.0.0.1:<port>/api/status
```
Expected response contains `provider`, `model`, `git` keys.

**Exported functions:**
| Function | Purpose |
|----------|---------|
| `Start-HysaTestServer` | Start server in managed process, capture stdout/stderr to log files |
| `Wait-HysaTestServerReady` | Poll readiness endpoint with timeout |
| `Stop-HysaTestServer` | Kill process by PID, free port |
| `Get-ProcessUsingPort` | Check if any process is listening on a port |
| `Stop-ProcessUsingPort` | Kill process using a port |
| `Invoke-HysaStatusCheck` | Single readiness probe returning status object |
| `Write-HysaServerDiagnostics` | Print command, cwd, port, PID, logs, exit code on failure |

**Cleanup behavior:**
1. `CloseMainWindow()` for graceful shutdown (5s timeout)
2. `Kill($true)` for force kill (3s timeout)
3. `Stop-ProcessUsingPort` to ensure port is freed
4. Runs in `finally` block of the smoke's try/finally

**Failure diagnostics printed:**
- Full command used
- Current working directory
- Port
- Readiness URL
- Process ID
- Exit code if process exited
- Last 30 lines of stdout log
- Last 30 lines of stderr log
- Whether any process still listens on the port

**Log file paths:**
- Stdout: `%TEMP%\hysa-test-server\server-stdout-<timestamp>.log`
- Stderr: `%TEMP%\hysa-test-server\server-stderr-<timestamp>.log`

**Usage pattern:**
```powershell
. (Join-Path $PSScriptRoot "lib\hysa-test-server.ps1")
try {
  Start-HysaTestServer -Port $port -ProjectRoot $projectRoot
  if (Wait-HysaTestServerReady -BaseUrl $baseUrl) {
    # run E2E tests
  }
} finally {
  Stop-HysaTestServer
}
```

**Scripts using shared harness:**
- `scripts/smoke-hysa-chat-e2e-deterministic.ps1` — **Default E2E smoke** (deterministic). Uses `HYSA_E2E_TEST_PROVIDER=true`. Zero external provider calls. REQUIRED for CI gate.
- `scripts/smoke-hysa-chat-e2e.ps1` — Live provider E2E smoke (quick/full modes, `-TreatRateLimitAsWarning` flag). Called via `smoke:hysa-chat-e2e:live:*` scripts.
- `scripts/smoke-e2e-server-start.ps1` — Targeted server startup diagnostic

**NPM script semantics:**
| Script | Type | Provider | Rate limit | CI gate |
|--------|------|----------|-----------|---------|
| `smoke:hysa-chat-e2e` | Dynamic | Deterministic (test client) | N/A | ✅ Required |
| `smoke:hysa-chat-e2e:deterministic` | Alias | Deterministic (test client) | N/A | ✅ Required |
| `smoke:hysa-chat-e2e:live` | Fire-and-forget | Live (any provider) | Warning (RATE_LIMIT) | ❌ Not required |
| `smoke:hysa-chat-e2e:live:quick` | Fire-and-forget | Live (quick English only) | Warning (RATE_LIMIT) | ❌ Not required |
| `smoke:hysa-chat-e2e:live:required` | Required | Live (fails if unavailable) | FAIL | ❌ Manual only |

**Rule:** All future E2E smoke tests must use `scripts/lib/hysa-test-server.ps1`. No detached unmanaged server processes in smoke scripts. No silent "server did not start" without diagnostics.

**Deterministic test provider** (`src/ai/test-client.ts`):
- Activated by `HYSA_E2E_TEST_PROVIDER=true` env var only
- Intercepts in `createClient()` BEFORE smart router / fallback chain
- NOT in `ProviderType` union — cannot be selected by config
- Returns "OK" for English, "حسنًا" for Arabic
- Supports both `sendMessage` and `sendMessageStream`
- Zero network, zero API keys, zero external dependencies

### 12.7 Memory-Aware Planning Architecture

**Status: IMPLEMENTED (2026-06-23)**

The Memory-Aware Planning Architecture upgrades the agent planner to use previous project knowledge before proposing actions. The flow changes from:

```
User Request → Planner → Tool Plan
```

to:

```
User Request → Recall/Brain → Planner → Better Tool Plan
```

#### Architecture Overview

**Memory Context Layer** (`src/agent/memory-context.ts`):
- `getMemoryContextForTask({ task, taskKind? })` returns `MemoryContextResult` with:
  - `recentMemories`, `relevantMemories` — scored memory items from experience graph
  - `projectFacts` — module/purpose/filings from project map
  - `summary` — deterministic text summary of what memory found
  - `memoryUsed: boolean` — whether memory was available and produced results
  - `memoryHits: number` — count of relevant items found
  - `relevantFiles: string[]` — file paths extracted from memory items (max 10)
- Deterministic — no AI calls, wraps existing `selectContext()` from `brain/context-selector`
- Safe when memory unavailable (returns empty result, never throws)

**Memory-Aware Planner** (`src/agent/tool-planner.ts`):
- `planToolActionsForTask()` accepts optional `memoryContext` parameter
- Plan output includes: `memoryUsed`, `memoryHits`, `memoryReasoning` fields in `AgentToolPlan`
- For `code_edit`, `debug_error`, `file_read`, `project_scan` tasks:
  - When no user-specified files exist, memory-implied `relevantFiles` replace generic `list_files` fallback
  - When user-specified files exist, they always take priority over memory-implied files
  - Memory files are filtered for path traversal before inclusion
- `memoryReasoning` provides deterministic explanation (e.g., "Memory shows recent work in: src/web/api.ts, src/agent/tool-planner.ts. Memory has 2 relevant item(s) (file, decision). Prioritizing memory-implied files over generic exploration.")

**Multi-step Agent Propagation** (`src/agent/multi-step-agent.ts`):
- `executeMultiStepPlan()` calls `getMemoryContextForTask()` at the start
- Memory context is passed to `planToolActionsForTask()` for both initial and subsequent plans
- `AgentExecutionResult` includes `memoryUsed` and `memoryHits` from the original memory context

#### Data Flow

```
User Request
    ↓
getMemoryContextForTask({ task })
    ↓ selectContext() from brain/context-selector
    ↓ extractFilesFromMemoryItems() — parses file paths from node labels, metadata, and summaries
    ↓
MemoryContextResult { memoryUsed, memoryHits, relevantFiles, ... }
    ↓
planToolActionsForTask({ userText, memoryContext })
    ↓
AgentToolPlan { memoryUsed, memoryHits, memoryReasoning, actions }
    ↓
executeMultiStepPlan() propagates to AgentExecutionResult
```

#### Memory Sources Used
| Source | File | Role |
|--------|------|------|
| Experience Graph | `src/brain/graph-store.ts` | Scored nodes (decisions, lessons, files, events) via `selectContext()` |
| Context Selector | `src/brain/context-selector.ts` | Keyword extraction, relevance scoring, budgeted selection |
| Project Map | `src/brain/store.ts` | Module/purpose/file mappings for project facts |
| Graph Store | `src/brain/graph-store.ts` | Experience graph nodes/edges with quality scores |

#### Tests
| File | Tests | Coverage |
|------|-------|----------|
| `tests/memory-context.test.ts` | 15 | Empty result, shape, Arabic, deterministic, error handling, projectFacts, git fallback (6) |
| `tests/memory-aware-planner.test.ts` | 15 | Backward compat, metadata, prioritization, deterministic, path traversal, multi-step |
| `tests/web-brain-api.test.ts` | 17 | Status handler (4), recall handler (5), recent events (4), inspect handler (4) |

Total: **47 deterministic tests**

#### Smoke
`scripts/smoke-memory-aware-agent.ps1` — 7 checks:
1. Memory context unit tests pass
2. Memory-aware planner unit tests pass
3. Memory metadata checks (undefined, no_hits, reasoning, prioritized, backward compat)
4. Deterministic behavior verified
5. Multi-step agent memory integration
6. Web brain API unit tests pass
7. `smoke:memory-aware-agent` package script

`scripts/smoke-web-brain-api.ps1` — 4 checks:
1. Web brain API unit tests pass
2. Brain API direct function checks (exports, handler behavior)
3. Route verification (brain/status, brain/recall, brain/recent, brain/inspect registered in server.ts)
4. `smoke:web-brain-api` package script

#### Design Constraints
- No AI-generated memory summaries — all text is extracted from existing graph nodes
- No autonomous execution — memory only influences file prioritization, never overrides approval
- All existing approval guarantees maintained — memory doesn't change write_file/run_command policies
- Memory files replace generic `list_files` fallback, not user-specified files
- Path traversal prevention applies equally to memory-implied files

### 12.8 Web Approval UI

**Status: IMPLEMENTED (2026-06-23)**

The Web Approval UI provides interactive tool approval in the web frontend. See `HYSA_AGENT_TOOL_SYSTEM.md` section 12 for full architecture.

**Files changed/created:**
| Change | File |
|--------|------|
| Backend API endpoints | `src/web/agent-api.ts` |
| Routes registered in server | `src/web/server.ts` |
| ToolActionCard component | `web/src/components/ToolActionCard.tsx` |
| ToolPlanPanel component | `web/src/components/ToolPlanPanel.tsx` |
| Tool action card CSS | `web/src/styles.css` |
| Chat integration (plan-tools call, execute handler, render case) | `web/src/App.tsx` |
| Agent API unit tests (16 tests) | `tests/agent-api.test.ts` |
| Smoke script | `scripts/smoke-web-agent-approval.ps1` |
| `smoke:web-agent-approval` package script | `package.json` |

### 12.9 Brain API Endpoints (Phase 11)

**Status: IMPLEMENTED (2026-06-24)**

Four deterministic brain API handlers in `src/web/brain-api.ts`:

| Endpoint | Handler | Returns |
|----------|---------|---------|
| `GET /api/brain/status` | `getBrainStatusHandler` | `{ exists, eventCount, nodeCount, edgeCount, knownSystems[] }` via `getGraphStats()` |
| `GET /api/brain/recall?q=` | `getBrainRecallHandler` | `{ found, items[], totalChars, error? }` via `buildRecallContext()` |
| `GET /api/brain/recent?limit=` | `getBrainRecentEventsHandler` | `{ events[] }` via `getRecentEvents()` |
| `GET /api/brain/inspect` | `getBrainInspectHandler` | `{ totalNodes, totalEdges, nodesByKind{} }` via `getInspectReport()` |

**Memory Context git fallback** (`src/agent/memory-context.ts`):
- When `selectContext()` returns zero items, runs `git diff --name-only HEAD~5 HEAD` (falls back to HEAD~3)
- Returns up to 10 file paths, deduplicated, forward-slash normalized
- Integrated into `getMemoryContextForTask()` — git files populate `relevantFiles` and `memoryHits`

**Files changed/created:**
| Change | File |
|--------|------|
| Brain API handlers | `src/web/brain-api.ts` |
| Brain API route registration | `src/web/server.ts` |
| Git fallback in memory context | `src/agent/memory-context.ts` |
| Brain API unit tests (17 tests) | `tests/web-brain-api.test.ts` |
| Memory context git fallback tests (6 added) | `tests/memory-context.test.ts` |
| Smoke script | `scripts/smoke-web-brain-api.ps1` |
| `smoke:web-brain-api` package script | `package.json` |
| Smoke-memory-aware-agent updated | `scripts/smoke-memory-aware-agent.ps1` |

### 12.10 Remaining Gaps

| Gap | Location | Severity |
|-----|----------|----------|
| Web chat auto-save to experience graph | `src/brain/web-session.ts` | ✅ Fixed (Phase 1) |
| Brain API endpoints | `src/web/server.ts` | ✅ Fixed (Phase 11) |
| Arabic `stripSourcesSection` garbled in frontend | `web/src/App.tsx` | ✅ Fixed |
| Recall injection in web API | `src/web/api.ts` | ✅ Fixed (Phase 2) |
