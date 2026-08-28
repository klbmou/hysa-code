# HYSA Intelligence Foundation

## 1. What HYSA Is Becoming

HYSA is evolving from a stateless chat wrapper into an intelligent local agent that:

- Remembers past interactions and decisions
- Learns from provider outcomes (successes, failures, latency)
- Tracks project context across sessions
- Builds a local experience graph that grows with use
- Eventually plans, approves, and executes multi-step tasks autonomously

This document defines the first concrete step: **Web Brain / Session Tracking**.

## 2. Why Memory/Session Tracking Is Needed

Before HYSA can recall past decisions, learn from mistakes, or build long-term project context, it must first **record what happens**. Without session tracking:

- Every web chat interaction is invisible to the brain
- Provider failures and recoveries are forgotten
- The experience graph has no web-sourced nodes
- Users asking "what did we do last session" get empty results from the web UI

Web session tracking is the data foundation for every future intelligence feature.

## 3. Existing Brain Modules

| Module | File | Purpose |
|--------|------|---------|
| Brain Store | `src/brain/store.ts` | File-backed JSONL event log + markdown lessons/decisions |
| Experience Graph | `src/brain/graph-store.ts` | Node/edge graph with dedup, importance scoring, cleanup |
| Graph Types | `src/brain/graph-types.ts` | Type definitions for nodes, edges, cleanup actions |
| Session Tracker | `src/brain/session-tracker.ts` | CLI per-session event recording, summaries, brain persistence |
| Recall | `src/brain/recall.ts` | Intent detection, graph search, relevance scoring |
| Recall Cache | `src/brain/recall-cache.ts` | In-memory TTL cache for recall results |
| Context Selector | `src/brain/context-selector.ts` | Budgeted selection of memory items for prompt injection |
| Project Map | `src/brain/project-map.ts` | Auto-generated project file/directory map |
| Memory Writer | `src/tools/memory-writer.ts` | Writes decisions/lessons/provider events with quality scoring |
| Web Session | `src/brain/web-session.ts` | Web chat turn recording, session CRUD, writes to brain events + experience graph |
| Web Recall | `src/brain/web-recall.ts` | Wraps `selectContext()` with metadata tracking for web API |

## 4. Current CLI Brain/Session Behavior

The CLI (`src/cli.ts`) has full brain integration:

- **Session tracking**: Records events (file reads, edits, commands, errors) via `recordEvent()` in `session-tracker.ts`. Saves to brain via `saveSessionToBrain()`.
- **Memory recall**: Builds recall context via `buildRecallContext()` and injects into system prompt.
- **Memory write**: Auto-writes fixes via `writeAutoFixMemory()`. User-triggered via `/brain remember`, `/brain note`, `/brain lesson`, `/brain decision`.
- **Commands**: `/brain status`, `/brain recent`, `/brain recall`, `/session summary`, `/session save`.

## 5. Original Web Chat Brain Gap (Before MVP)

Before Phase 1+2, the web API (`src/web/api.ts`):

- **Reads** brain context via `selectContext()` for prompt injection (both streaming and non-streaming)
- **Never writes** any session/brain data
- Has zero calls to `recordWebChatTurn()`, `getOrCreateWebSession()`, `appendBrainEvent()`, or `buildRecallContext()`
- Returns no `sessionId` in responses
- Accepts no `sessionId` in requests

The `web-session.ts` module defines `recordWebChatTurn()` with full session CRUD but was **never imported** anywhere. Additionally, `selectContext()` reads from the **experience graph** (`experience-graph.json`), while `recordWebChatTurn()` was writing to the **event log** (`experience-log.jsonl`) via `appendBrainEvent()` — two different stores. This meant recall from web sessions always returned empty.

## 6. Phase 1 MVP: Web Sessions

### 6a. Session Tracking

The MVP integrates the existing `web-session.ts` into the web API:

- Each web chat request carries an optional `sessionId`
- If no `sessionId` is provided, one is created server-side and returned
- On each chat turn (user message + assistant response), a brain event is recorded
- Session metadata (task kind, language, provider, model, search/verification usage) is tracked
- Failures are logged as warnings, never thrown
- The frontend stores `sessionId` in `localStorage` and sends it with every request

Data flow:

```
Frontend                    Backend                      Brain Store
   │                          │                              │
   ├─ POST /api/chat ────────>│                              │
   │  {sessionId?, messages}  │                              │
   │                          ├─ getOrCreateWebSession() ────>│
   │                          │                              │
   │                          ├─ ... route/process ...       │
   │                          │                              │
   │                          ├─ updateWebSession() ────────>│
   │                          ├─ recordWebChatTurn() ───────>│
   │                          │          ├── appendBrainEvent│
   │                          │          └── upsertNode()    │
   │  {sessionId, message}    │           (experience graph) │
   │<─────────────────────────┤                              │
```

### 6b. Recall Injection

After Phase 1 session data accumulates in the experience graph, Phase 2 wires recall into the web API:

- Both `handleChat` (non-streaming) and `handleChatStream` (streaming) call `buildWebRecallContext()` from `web-recall.ts`
- `buildWebRecallContext()` wraps `selectContext()` + `formatSelectedContext()` with metadata tracking
- Recall is injected into `perQueryPrompt` (the per-query system prompt) as a `[Project Memory]` section
- Only relevant memory items within budget (800–3000 chars depending on task complexity) are injected
- Retrieval only applies to non-simple, non-search queries
- Recall failures are silently ignored — chat continues without memory
- Debug metadata (`recallUsed`, `recallItemCount`, `recallChars`) is returned in ChatResult and SSE done events

Key gap fixed in Phase 2:
- `recordWebChatTurn()` now calls `upsertNode()` (experience graph) in addition to `appendBrainEvent()` (event log)
- This makes web-sourced memory discoverable by `selectContext()` on subsequent requests

## 7. Privacy Rules

1. API keys, tokens, passwords, and private keys are **never** saved
2. Secrets detected by `containsSecret()` are replaced with `[REDACTED]`
3. Full message content is **not** saved — only summarized (max 1000 chars user, 1200 chars assistant)
4. Raw uploaded files are **not** saved
5. Raw image data (`dataUrl`) is **not** saved
6. Full source JSON from search results is **not** saved
7. The brain store auto-redacts secrets on write (`store.ts:appendBrainEvent`)

## 8. What Will Be Saved

| Field | Source | Max Length |
|-------|--------|------------|
| Event kind | `'task_completed'` | — |
| Title | First 80 chars of assistant summary | 80 |
| Summary | First 500 chars of user summary | 500 |
| Tags | `['web-chat', taskKind, language, search-used?]` | — |
| Provider | From response metadata | — |
| Model | From response metadata | — |
| Session ID | Generated or provided | 12 |
| Message count | Session tracking | — |
| Task kind | From task classification | — |
| Language | Detected response language | — |
| Search used | Boolean flag | — |
| Verification used | Boolean flag | — |
| Source | `'web'` | — |

## 9. What Will Not Be Saved

- API keys, tokens, secrets, passwords
- Full `.env` values
- Raw uploaded file contents (PDFs, images, etc.)
- Raw image `dataUrl` payloads
- Full source JSON from search results
- Streaming chunks (only final response)
- Duplicate events
- Any data exceeding the per-field size limits

## 10. Future Phases

### Phase 2: Recall Injection MVP ✅ (Complete)
- `recordWebChatTurn()` now writes to both event log (`appendBrainEvent`) and experience graph (`upsertNode`)
- `web-recall.ts` helper wraps `selectContext()` with metadata tracking
- Both `handleChat` and `handleChatStream` use `buildWebRecallContext()` for prompt injection
- Recall metadata (`recallUsed`, `recallItemCount`, `recallChars`) available in ChatResult and SSE done events
- Safety: recall failures are non-fatal, secrets are excluded, memory is capped by budget
- Tests: 10 deterministic tests in `tests/web-recall.test.ts`
- Smoke: `smoke:web-recall`

### Phase 3: Answer Critic/Quality Pipeline MVP ✅ (Complete)
- **Deterministic only** — 11 checks without AI calls
- Checks: empty response, wrong language, Arabic mojibake, raw JSON leak, raw source leak, missing sources, manual verification request, unsafe action without approval, overconfident claims, generic low-value, missing next step
- Integrated into web non-streaming (`handleChat`) and streaming (`handleChatStream`)
- Returns `answerQuality` metadata in API responses and SSE done events
- Safe auto-cleaning: `cleanObviousAnswerArtifacts()` removes trailing source JSON and duplicate source sections
- Streaming-safe: `shouldRegenerate` is `false` for streaming (cannot regenerate partial stream)
- No extra AI calls, no provider routing changes
- Tests: 22 deterministic tests in `tests/answer-quality.test.ts`
- Smoke: `smoke:answer-quality` (unit tests + direct function import)
- **Next**: AI-based critic for deeper semantic quality checks (future)

### Phase 4: Tool System ✅ (Complete — MVP)
- Abstract tool execution layer via `src/tools/registry.ts`
- Tool registry with safety classification (safe / review / dangerous)
- Approval system with mandatory approval for write_file and run_command
- Dry-run mode previews changes without executing
- Action log with secret redaction and non-fatal logging
- CLI dev command: `hysa tool list`, `hysa tool dry-run`, `hysa tool run`
- 4 core tools: list_files, read_file, write_file, run_command
- Dangerous command patterns blocked by default
- No web API changes in MVP — tools are library-only + CLI for testing
- Tests: 31 deterministic tests in `tests/tool-system.test.ts`
- Smoke: `smoke:tool-system` (unit tests + direct function import)
- **Next**: Agent Planner → Tool Proposal MVP ✅ DONE (Phase 5)

### Phase 5: Agent Planner → Tool Proposal MVP ✅ (Complete)
- Deterministic function `planToolActionsForTask()` classifies task kind and proposes structured `ProposedToolAction[]`
- Integration with approval system — per-action riskLevel, approvalPolicy, status
- `executeApprovedToolPlan()` runs only approved actions; default is dry-run
- `formatPlanForDisplay()` produces human-readable plan output
- CLI preview command: `hysa plan-tools plan "<message>"` with `--json` flag
- Planning rules: simple_chat → no actions, code_edit → read + write, test/build → run_command, dangerous → blocked, web_research → no local tools, arabic_explanation → no local tools
- write_file and run_command never auto-approved in any plan
- Dangerous commands always blocked in any plan
- Path traversal in proposed file inputs is prevented
- Tests: 25 deterministic tests in `tests/agent-tool-planner.test.ts`
- Smoke: `smoke:agent-tool-planner` (unit tests + direct function import + CLI verification)

### Phase 6: Tool Execution Loop MVP ✅ (Complete)
- `runToolExecutionLoop()` — orchestrates plan → classify → approve → execute → summarize
- Per-action approval: read_file/list_files auto, write_file/run_command require explicit `approvedActionIds`
- Dangerous commands always blocked even with approval
- Default mode is dry-run (proposal only)
- `ToolExecutionLoopResult` includes: plan, executed actions, pending approvals, blocked actions, toolContextForAi summary
- `formatExecutionResult()` — human-readable CLI output
- CLI command: `hysa agent run --message "<task>" [--dry-run] [--approve id1,id2] [--json]`
- Web API: no risky tool execution without approval UI (blocked by design)
- Safety: output truncation, secret redaction, path traversal prevention, action logging
- Tests: 18 deterministic tests in `tests/tool-execution-loop.test.ts`
- Smoke: `smoke:tool-execution-loop` (unit tests + dry-run + approval + blocking + safe read_file)
- **Not implemented**: Web approval UI, full AI re-generation loop (tool context → second AI pass)

### Phase 6: Memory-Aware Planning ✅ (Complete)
- **Memory Context Layer** (`src/agent/memory-context.ts`): `getMemoryContextForTask()` wraps `selectContext()` from brain/context-selector, returns `MemoryContextResult` with `recentMemories`, `relevantMemories`, `projectFacts`, `summary`, `memoryUsed`, `memoryHits`, `relevantFiles`
- **Memory-Aware Planner** (`src/agent/tool-planner.ts`): `planToolActionsForTask()` accepts optional `memoryContext` parameter; plan output includes `memoryUsed`, `memoryHits`, `memoryReasoning` fields
- **Tool selection improvement**: Memory-implied files (`relevantFiles`) replace generic `list_files` fallback when no user-specified files exist; user-specified files always take priority
- **Memory flow**: `User Request → getMemoryContextForTask() → MemoryContextResult → planToolActionsForTask({ userText, memoryContext }) → AgentToolPlan (with memory metadata)`
- **Deterministic only**: No AI calls, no autonomous execution, no provider calls
- **Preserves approval**: All existing approval guarantees maintained — memory only influences file prioritization
- **Multi-step propagation**: `executeMultiStepPlan()` calls `getMemoryContextForTask()` and propagates memory metadata to `AgentExecutionResult` (`memoryUsed`, `memoryHits`)
- **Memory reasoning**: `memoryReasoning` provides deterministic explanation (e.g., "Memory shows recent work in: src/web/api.ts")
- **Tests**: 30 deterministic tests across `tests/memory-context.test.ts` and `tests/memory-aware-planner.test.ts`
- **Smoke**: `smoke:memory-aware-agent` (unit tests + metadata checks + deterministic verification + multi-step integration + web brain API tests + package script)

### Phase 7: Memory Writer Integration ✅ (Complete)
- **Git fallback for memory context**: `getMemoryContextForTask()` in `src/agent/memory-context.ts` now falls back to `git diff HEAD~5 HEAD` to extract relevant files when the experience graph is empty. Returns up to 10 files, deduplicated, forward-slash normalized.
- **Web brain API endpoints** (`src/web/brain-api.ts`): 4 deterministic handlers — `getBrainStatusHandler` (graph stats), `getBrainRecallHandler` (recall with search), `getBrainRecentEventsHandler` (recent events), `getBrainInspectHandler` (detailed inspect report).
- **Server routes** (`src/web/server.ts`): 4 brain API routes registered (`/api/brain/status`, `/api/brain/recall`, `/api/brain/recent`, `/api/brain/inspect`).
- **No new storage layers**: Reuses existing brain modules (graph-store.ts, context-selector.ts, session-tracker.ts).
- **Web chat auto-save**: Already implemented in `web-session.ts` via `recordWebChatTurn()` which calls `upsertNode()` — no new code needed.
- **Tests**: 47 deterministic tests across memory-context (15), memory-aware-planner (15), and web-brain-api (17).
- **Smokes**: `smoke:memory-aware-agent` (updated with brain API test check) and `smoke:web-brain-api` (unit tests + direct function import + route verification + package script).

### Phase 9: Desktop Agent (Future)
- System tray presence
- Hotkey-triggered AI assistance
- Clipboard monitoring (opt-in)

### Phase 10: Browser/Email Tools (Future)
- Browser automation via Playwright/CDP
- Email composition and search
- Calendar integration

### Phase 11: Windows Repair Agent (Future)
- Windows-specific diagnostics (event logs, disk health)
- Registry and service management
- Automated recovery playbooks
