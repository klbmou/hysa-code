# Web Brain / Session Tracking MVP

Status: Implemented (Phase 1-3 complete)
Date: 2026-06-21

## 1. Current CLI Brain/Session Flow

### Session Utility (`src/utils/session.ts`)
- Stores to `~/.hysa/session.json`
- Tracks: recentTasks, recentFiles, recentEdits, sessionCount, yolo, providerHealth, chatState, usage
- Functions: `addTask()`, `addRecentFile()`, `addEdit()`, `incrementSessionCount()`, `recordRequest()`, `recordError()`, `recordPromptMode()`
- Used by: both CLI and web API (partial)

### Brain Session Tracker (`src/brain/session-tracker.ts`)
- Stores to `.hysa/brain/session-state.json`
- Tracks: SessionState with events[], commandsRun[], filesEdited[], providerFallbacks, autoFixAttempts
- Key functions: `recordEvent()`, `generateSummary()`, `saveSessionToBrain()`, `endSession()`, `clearSession()`
- Used by: CLI only

### Brain Store (`src/brain/store.ts`)
- Events stored to `.hysa/brain/experience-log.jsonl`
- Functions: `appendBrainEvent()`, `readRecentEvents()`, `appendLesson()`, `appendDecision()`
- Used by: CLI only (web API never calls these)

### Memory Writer (`src/tools/memory-writer.ts`)
- Auto-saves decisions/lessons from natural language
- Functions: `writeMemoryFromText()`, `writeAutoFixMemory()`, `containsMemoryTrigger()`
- Used by: CLI only

### Smart Router (`src/ai/smart-router.ts`)
- Already logs provider events to brain graph via `logProviderSuccess()` / `logProviderFailure()`
- Works for both CLI and web API

### Context Selector (`src/brain/context-selector.ts`)
- Already used by both CLI and web API via `selectContext()` / `formatSelectedContext()`

## 2. Current Web Chat Flow (vs CLI)

| Feature | CLI | Web |
|---------|-----|-----|
| `selectContext()` (read brain) | ✅ | ✅ |
| `logProviderSuccess/Failure()` (graph) | ✅ | ✅ (via smart-router) |
| `addTask()` (session utility) | ✅ | ❌ |
| `recordRequest()` (session utility) | ✅ | ❌ |
| `appendBrainEvent()` (event log) | ✅ | ❌ |
| `containsMemoryTrigger()` + `writeMemoryFromText()` | ✅ | ❌ |
| `recordEvent()` / `saveSessionToBrain()` | ✅ | ❌ |
| `buildRecallContext()` (recall) | ✅ | ❌ |
| `/brain` + `/session` CLI commands | ✅ | ❌ |

## 3. Missing Parity Gaps

1. **No brain event recording** — web chat turns never logged as brain events
2. **No session tracking** — no tracking of message count, task kinds, language per session
3. **No memory auto-save** — user messages with "we decided..." triggers never persisted
4. **No request tracking** — usage metrics (total requests, errors) never recorded for web
5. **No session ID** — frontend has no conversation/session identifier
6. **No recall endpoint** — no `/brain recall` equivalent for web users

## 4. Minimal MVP Design

### Principle: Record-only, no recall injection yet

The MVP focuses on **recording** web chat sessions as brain events. It does NOT add:
- Automatic recall injection into web prompts (future phase)
- `/brain` API endpoints for web (future phase)
- Brain management UI (future phase)

### Architecture

```
Frontend (App.tsx)                  Backend (api.ts)              Brain Storage
─────────────────                   ──────────────                ─────────────
[stores sessionId]  ──POST──▶  handleChat/handleChatStream  ──▶  appendBrainEvent()
                     sessionId      │                              addTask()
                     in req/response│                              recordRequest()
                                    │                              writeMemoryFromText()
                                    ▼
                              src/brain/web-session.ts
                              (helper utilities)
```

### Components

#### `src/brain/web-session.ts` (New)
- `createWebSessionId()` — generate short UUID session ID
- `summarizeMessageForMemory(text, maxLen?)` — safe truncation with Arabic preservation
- `recordWebChatTurn(params)` — record a web chat turn as brain event + session tracking

#### `src/web/api.ts` (Modified)
- Import `recordWebChatTurn`, `summarizeMessageForMemory`, `createWebSessionId`
- Accept optional `sessionId` in `ChatRequest`
- Return `sessionId` in `ChatResult` and stream done event
- At end of `handleChat`: call `recordWebChatTurn` with full metadata
- At end of `handleChatStream`: call `recordWebChatTurn` with metadata
- All wrapped in try/catch — never blocks chat flow

#### `web/src/App.tsx` (Modified)
- Track `sessionIdRef` — sent with requests, updated from responses
- On `clearChat`: generate new sessionId
- Accept sessionId in response metadata

## 5. Data That SHOULD Be Saved

| Field | Source | Stored As | Max Length |
|-------|--------|-----------|------------|
| sessionId | generated | brain event metadata | 12 chars |
| user message (summarized) | req.messages | brain event summary | 1000 chars |
| assistant response (summarized) | response | brain event title | 1200 chars |
| task kind | orchestration plan | brain event tags | - |
| language | orchestration plan | brain event tags | - |
| provider | actual provider used | brain event metadata | - |
| model | actual model used | brain event metadata | - |
| search used | boolean | brain event tags | - |
| message count | accumulated | brain event metadata | - |
| recent tasks | accumulated | session.json | 20 items |
| request metrics | measured | session.json usage | - |

## 6. Data That Should NOT Be Saved

| Data | Reason |
|------|--------|
| API keys / secrets | `containsSecret()` / `redact()` in store.ts |
| Provider secrets/env values | Filtered by redact helpers |
| Full raw messages > 1000 chars | Truncated by `summarizeMessageForMemory()` |
| Raw file contents | Never passed to memory functions |
| Raw image data (data URLs) | Filtered out before summarization |
| Raw search source JSON | Summarized only |
| Partial stream chunks | Only final response saved |

## 7. Privacy/Safety Rules

- All messages pass through `sanitize()` / `redact()` before storage
- `MAX_USER_MESSAGE_CHARS = 1000` — user content truncated
- `MAX_ASSISTANT_CHARS = 1200` — assistant response truncated
- Arabic text must be preserved correctly (no mojibake)
- Memory write failures logged as `[web-brain] ...` — never block chat
- Brain event store uses its own built-in `containsSecret()` / `redact()`

## 8. Tests Needed

### `tests/web-session.test.ts`
1. `createWebSessionId()` returns stable format, unique, no secrets
2. `summarizeMessageForMemory()` — Arabic preserved
3. `summarizeMessageForMemory()` — long text truncated to maxLen
4. `summarizeMessageForMemory()` — code blocks summarized safely (first/last lines)
5. `summarizeMessageForMemory()` — empty string handled
6. `recordWebChatTurn()` — calls `appendBrainEvent` with correct kind
7. `recordWebChatTurn()` — does not crash on brain store failure
8. `recordWebChatTurn()` — no secrets leaked to summary
9. `recordWebChatTurn()` — includes task kind, language, provider metadata
10. `recordWebChatTurn()` — message count increments correctly

### Existing tests that should still pass
- `tests/memory-writer.test.ts` — memory writer unchanged
- `tests/session-tracker.test.ts` — session tracker unchanged
- `tests/context-selector.test.ts` — context selector unchanged

## 9. Implementation Phases

### Phase 1 (MVP — This task)
- Create `src/brain/web-session.ts` with helpers
- Add recording to `handleChat` and `handleChatStream` in `api.ts`
- Add sessionId to `ChatRequest` / `ChatResult`
- Minimal frontend sessionId tracking
- Tests for helpers
- Smoke script for verification

### Phase 2 (Future)
- Add `/api/brain/status`, `/api/brain/recent`, `/api/brain/recall` endpoints
- Add `containsMemoryTrigger()` check to web chat loop
- Add recall injection into web chat system prompt

### Phase 3 (Future)
- Brain management UI components (status, recent events, recall)
- Session history navigation

### Phase 4 (Future)
- Memory pruning / consolidation for accumulated web sessions
- Project-context ranking for web sessions

