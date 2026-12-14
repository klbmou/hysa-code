# HYSA Core Issues and Next Steps

> Generated: 2026-06-21  
> Based on CORE HYSA stability audit

---

## P0 — Paste / Multi-line Preservation

**Status: FIXED**

Root cause analysis:
- The paste/first-line truncation bug was **visual-only** — the textarea stayed at 1 row, making users think only the first line was sent
- Full text was always preserved in React state and sent to the API
- No `split('\n')` or first-line extraction exists in the send path
- `truncateMessages()` is imported but **never called** in the web API

Changes applied:
| Change | File |
|--------|------|
| Auto-resize textarea (max 200px) | `web/src/components/Composer.tsx` |
| Paste handler + compact indicator | `web/src/components/Composer.tsx` |
| `summarizeComposerText()` helper | `web/src/utils/composer-summary.ts` |
| Paste summary CSS | `web/src/styles.css` |
| `truncateMessages()` improved: never truncates current message first | `src/context/tokens.ts` |
| Diagnostic logging behind `HYSA_DEBUG_WEB_CHAT_PAYLOAD` | `src/web/api.ts` |
| Tests for summary, serialization, truncation | `tests/web-chat-paste.test.ts` |
| Smoke script for paste verification | `scripts/smoke-web-chat-paste.ps1` |
| Doc updates | `docs/brain/HYSA_CORE_SYSTEM_AUDIT.md` |

To verify: `npm run test` includes `web-chat-paste.test.ts`

---

## P1 — Composer Textarea UX

| Issue | Status | Notes |
|-------|--------|-------|
| Textarea auto-resize | ✅ Fixed | `useEffect` adjusts height based on `scrollHeight`, max 200px |
| Large paste indicator | ✅ Added | Shows "Pasted N lines / M chars" for ≥20 lines or ≥4000 chars |
| CSS overflow on large input | ✅ Fixed | Auto-resize handles overflow |
| Rows=1 min height | ✅ Preserved | Textarea collapses back to 1 row when empty |

---

## P1 — Backend Truncation Transparency

| Issue | Status | Notes |
|-------|--------|-------|
| `truncateMessages()` never truncates current message first | ✅ Fixed | Phase 1: remove oldest; Phase 2: truncate oldest content; Phase 3: last resort only |
| Warning log when current message truncated | ✅ Added | Logs `[truncateMessages] LAST RESORT` |
| `HYSA_DEBUG_WEB_CHAT_PAYLOAD` logging | ✅ Added | Logs received and pre-send char/line counts with truncated detection |

---

## P2 — Arabic / Internationalization

| Issue | Status | Notes |
|-------|--------|-------|
| `injectLanguageInstruction()` for CLI | ✅ Fixed | Used by both `chatOnce()` and `chatLoop()` |
| Hardcoded English in `chatOnce()` | ✅ Fixed | `injectLanguageInstruction()` now called in `chatOnce()` |
| Arabic search patterns in `stripSourcesSection` | ❌ Garbled | Uses garbled Unicode in App.tsx — separate frontend fix needed |
| `getResponseLanguage()` respects "english:" keyword | ✅ Fixed | Explicit English request detected before Arabic fallback |

---

## P2 — CLI Parity

| Issue | Status | Notes |
|-------|--------|-------|
| `statsFollowUp` missing in CLI | ✅ Fixed | Added in `chatLoop()` after search patterns, before entity detection |
| `shouldSearchEntity` in stream path | ✅ Fixed | Already present — verified in `handleChatStream()` |
| Session tracking missing in web API | ❌ Known | Web API has no session/brain saving — see "Web Brain / Session Tracking Gap" below |

---

## P2 — Web Search Gaps

| Issue | Status | Notes |
|-------|--------|-------|
| `detectStatsFollowUp()` set but **NOT executed** in stream path | ✅ Fixed | Both detected AND executed in same flow |
| `shouldSearchEntity()` missing in stream path | ✅ Fixed | Already present — entity detection runs in `handleChatStream()` |

---

## P3 — Vision / Image

| Issue | Status | Notes |
|-------|--------|-------|
| Vision fallback reliability | ✅ Working | Tested in `vision-fallback.test.ts` |
| Image generation proxy error handling | ✅ Working | Tested in `web-server-routes.test.ts` |
| Sanitization for text-only models | ✅ Working | `sanitizeMessagesForTextModel()` |

---

## Web Brain / Session Tracking Gap

**Status: PHASE 1 COMPLETE (MVP)**

### What CLI does
- `recordEvent()` / `endSession()` / `saveSessionToBrain()` in `src/utils/session.ts`
- Full session lifecycle: start → append events → save to `.hysa/brain/session-state.json`
- `containsMemoryTrigger()` + `writeMemoryFromText()` auto-saves user memories from keywords
- `selectContext()` + `formatSelectedContext()` on every non-trivial message
- `/brain` subcommands: status, recent, map, recall, graph, lessons, decisions

### What Web API now does
- `selectContext()` + `formatSelectedContext()` — Active in both `handleChat()` and `handleChatStream()`
- **Session tracking**: ✅ Added in Phase 1 — chat turns recorded as brain events via `recordWebChatTurn()`
- **Session ID**: Created on first request, persisted in frontend `localStorage`, sent with every request
- **Metadata tracked**: task kind, language, provider, model, search usage, verification usage
- **Privacy**: Secrets redacted, summaries truncated (1000/1200 char limits), JSON blobs excluded
- **No memory auto-save** — not yet implemented
- **No `/brain` commands** — not yet implemented

### What was implemented in Phase 1
1. **Session lifecycle**: Web API creates/reads `sessionId`, records chat turns to brain event store via `recordWebChatTurn()`
2. **Frontend session persistence**: `sessionId` stored in `localStorage`, sent with all requests, updated from responses
3. **Privacy safeguards**: `containsSecret()` redacts API keys/tokens/passwords, message summarization limits storage, raw source JSON excluded
4. **Failure safety**: Brain write failures are caught and logged as `[web-brain]` warnings, never thrown

### Remaining for future phases
1. **Phase 2**: Add `writeMemoryFromText()` check after user messages in the web API, same as CLI
2. **Phase 3**: Add web API endpoints (GET /api/brain/status, GET /api/brain/recent, POST /api/brain/recall)
3. **Phase 4**: Add brain UI components to the web frontend
4. **Phase 5**: Recall injection — `buildRecallContext()` in web system prompt

### Tests added
- `tests/web-session.test.ts` — 10 deterministic tests covering:
  - Session ID creation
  - Arabic message summary preservation
  - Long pasted text summarization (no first-line-only bug)
  - Secret redaction
  - Event creation with task/language/provider metadata
  - Memory write failure does not throw
  - Full message summarization (not per-chunk)
  - Multi-line user message preservation
  - No raw source JSON in summaries
  - Session ID round-trip consistency

---

## Smoke Server Harness (Fixed 2026-06-23)

**Root cause:**
- Server startup via `cmd /c start` was inconsistent — the detached process was unmanaged
- No shared diagnostics when server failed to start
- `smoke:hysa-chat-e2e` had fragile startup logic duplicated inline
- No stdout/stderr log capture for post-mortem debugging

**Changes applied:**
| Change | File |
|--------|------|
| Shared server harness with managed process, log capture, diagnostics | `scripts/lib/hysa-test-server.ps1` |
| Updated `smoke:hysa-chat-e2e` to use shared harness | `scripts/smoke-hysa-chat-e2e.ps1` |
| Targeted server startup diagnostic smoke | `scripts/smoke-e2e-server-start.ps1` |
| Added `smoke:e2e-server-start` package script | `package.json` |
| Documentation of harness | `docs/brain/HYSA_CORE_SYSTEM_AUDIT.md` |
| Updated AGENTS.md with shared harness rules | `AGENTS.md` |

**Verification:**
- `smoke:e2e-server-start` passes (start → status check → stop)
- `smoke:hysa-chat-e2e` passes 2x in a row
- All 768 unit tests pass
- All other smokes pass

**To verify:** `npm run smoke:e2e-server-start`, `npm run smoke:hysa-chat-e2e`

## Smoke Reliability (Fixed 2026-06-23)

**Root cause:**
- `smoke:ninerouter` probed unlimited models with 30s timeout each; when all were rate-limited, it could hang for 5+ minutes
- All `tsx --test` calls had no timeout protection; if tsx hung (known Windows issue), the smoke hung indefinitely
- No per-test-file timeout in `run-tests.ps1` (the root cause of cascading hangs)
- No Quick/CI-safe mode for provider-dependent smokes
- `smoke:hysa-chat-e2e` was the only E2E check but depended on live provider availability — rate-limited providers = false failure

**Changes applied:**
| Change | File |
|--------|------|
| Added `-Quick` flag to `smoke:hysa-chat-e2e` (skips Arabic + streaming) | `scripts/smoke-hysa-chat-e2e.ps1` |
| Added `smoke:hysa-chat-e2e:quick` package script | `package.json` |
| Rewrote `smoke:ninerouter` with `-Quick` (max 3 probes), rate_limit tracking, elapsed time per probe | `scripts/smoke-ninerouter.ps1` |
| Added `smoke:ninerouter:quick` package script | `package.json` |
| Added per-test timeout (180s) to `run-tests.ps1` | `scripts/run-tests.ps1` |
| Created shared `scripts/lib/tsx-runner.ps1` with `Invoke-TsxWithTimeout` | `scripts/lib/tsx-runner.ps1` |
| Updated 9 smoke scripts to use timeout-wrapped tsx calls | 9 smoke .ps1 files |
| Added AGENTS.md rules: Quick mode, timeout requirement, 9Router rate_limit handling | `AGENTS.md` |

## Deterministic E2E Chat Smoke (Fixed 2026-06-23)

**Root cause:**
- `smoke:hysa-chat-e2e` was a live-provider smoke only — no deterministic fallback for CI
- Free models get rate-limited by `npm test` (exhausts quota), causing cascading false failures
- No way to test the real `/api/chat` endpoint, answerQuality, sessionId, Arabic routing without a live provider

**Implementation:**
| Change | File |
|--------|------|
| Created deterministic test AI client | `src/ai/test-client.ts` |
| Wired test client into `createClient()` behind `HYSA_E2E_TEST_PROVIDER=true` env guard | `src/ai/client.ts` |
| Added `-ExtraEnv` param to `Start-HysaTestServer` | `scripts/lib/hysa-test-server.ps1` |
| Created deterministic E2E smoke script | `scripts/smoke-hysa-chat-e2e-deterministic.ps1` |
| Added `smoke:hysa-chat-e2e:deterministic` package script | `package.json` |
| Added `-TreatRateLimitAsWarning` flag to live E2E smoke | `scripts/smoke-hysa-chat-e2e.ps1` |
| Updated AGENTS.md with deterministic provider safety rules | `AGENTS.md` |

**Key design decisions:**
- Test client intercepts in `createClient()` BEFORE any provider routing (smart router, fallback chain) — minimal surface area, no risk of leaking into production
- `test` is NOT in `ProviderType` union — cannot be selected by config or smart routing
- Activation requires `HYSA_E2E_TEST_PROVIDER=true` explicitly set — never activates accidentally
- Deterministic responses: English "Say OK only" → "OK", Arabic → "حسنًا"
- Full `sendMessage` + `sendMessageStream` support
- All `/api/chat` paths covered (streaming, non-streaming, continueChat, vision)

**Verification:**
- `smoke:hysa-chat-e2e` (now deterministic by default) passes reliably every time (no provider dependency)
- `smoke:hysa-chat-e2e:live` passes when providers are available; rate_limit = `[RATE_LIMIT]`
- `smoke:hysa-chat-e2e:live:required` fails when providers are rate-limited
- All 768 unit tests pass

**To verify:** `npm run smoke:hysa-chat-e2e` (deterministic by default)

## Remaining Risks

1. **Large paste in CLI**: The CLI `readline.question()` may have its own limits on input length. Not tested.
2. **React re-render performance**: Very large pastes (>100K chars) may cause React perf issues on older devices. The paste indicator helps but does not mitigate performance.
3. **`truncateMessages()` phase 3 (last resort)**: While it preserves multi-line content, the current message is truncated by characters, not by semantic boundaries. Could cut in the middle of a word.
4. **No body size limit in Express for chat**: `50mb` is very generous, but a maliciously large request could cause memory issues. Consider adding a smaller per-message limit.
5. **CLI `truncateMessages()` calls**: The `cli.ts` calls use the same function — if the last message is very long, Phase 3 could still truncate it silently (with a log line that users won't see).

## Web Approval UI MVP (Fixed 2026-06-23)

**Root cause:**
- Web chat had no tool approval mechanism — command cards and diff cards were displayed with no approve/reject flow
- write_file and run_command could not be executed from the web UI without YOLO mode
- The `planToolActionsForTask()` function existed but was not exposed as a web API

**Changes applied:**
| Change | File |
|--------|------|
| Backend `/api/agent/plan-tools` endpoint | `src/web/agent-api.ts` |
| Backend `/api/agent/execute-tools` endpoint | `src/web/agent-api.ts` |
| Routes in server | `src/web/server.ts` |
| ToolActionCard component (approve/reject/blocked/result per action) | `web/src/components/ToolActionCard.tsx` |
| ToolPlanPanel component (batch controls, execute button) | `web/src/components/ToolPlanPanel.tsx` |
| Tool action CSS | `web/src/styles.css` |
| Chat integration: plan-tools after AI response, execute handler, render case | `web/src/App.tsx` |
| Agent API unit tests | `tests/agent-api.test.ts` |
| Smoke script | `scripts/smoke-web-agent-approval.ps1` |
| Package script | `package.json` |
| Doc updates | `AGENTS.md`, `HYSA_AGENT_TOOL_SYSTEM.md`, `HYSA_CORE_SYSTEM_AUDIT.md` |

**Security audit results:**
- ✅ Client can only approve/reject action IDs (cannot mutate toolName/input/command)
- ✅ Server executes original stored plan only (retrieved from `Map<string, AgentToolPlan>`)
- ✅ `write_file` and `run_command` always `requires_approval`
- ✅ Blocked actions never execute even if approved
- ✅ Dangerous commands remain blocked
- ✅ Output preview redacted (`stripSecrets`) and size-limited (500 chars)
- ✅ Plan-tools is pattern-based (no AI calls) — free to call after every message
- ✅ Auto-continue only triggers after "Execute Approved Actions" button click

**Verification:**
- Frontend build: ✅
- All 768 unit tests pass: ✅
- Typecheck passes: ✅
- Agent API tests (16 tests): ✅

## Tool Execution Loop Risks

6. ✅ **Web approval UI — DONE** Web chat now has approve/reject UI for write_file and run_command via ToolPlanPanel + /api/agent/plan-tools and /api/agent/execute-tools
7. **No AI re-generation loop**: `toolContextForAi` is returned as metadata but not fed back into a second AI pass. The current implementation auto-continues after execution, but the results are sent as context rather than regenerating the AI response.
8. **Arabic request flakiness**: The Arabic chat request in `smoke:hysa-chat-e2e` occasionally fails with "The underlying connection was closed" due to provider latency. A 2-attempt retry mitigates this. This is a pre-existing provider issue, not a harness issue.
9. **No streaming E2E response validation**: The E2E smoke hits `/api/chat/stream` but only checks if the endpoint responds without error. Full streaming content validation is not implemented.

---

## Test Instability / Hang Fix

**Status: FIXED**

Root cause:
- `node:test` + `tsx` on Windows has a bug where the test runner's internal worker threads conflict with tsx's ESM loader
- `tsx --test tests/*.test.ts` (the old `npm test`) triggered multi-file glob handling that hangs on Windows
- Even `tsx --test file1.test.ts file2.test.ts` hangs when any test file exceeds ~3KB with certain content patterns
- This is a `tsx` v4 + Node.js v22 compatibility issue on Windows — not a test bug

Changes applied:
| Change | File |
|--------|------|
| Sequential test runner | `scripts/run-tests.ps1` |
| Updated `npm test` to use runner | `package.json` |
| Added `npm run test:network` for network-dependent tests | `package.json` |
| Rewrote `chat-parity.test.ts` to compact form (avoids tsx hang) | `tests/chat-parity.test.ts` |
| `npm test` now runs 35 files, 641 tests, ~70s deterministic | — |

---

## Arabic Source Stripping Garbling Fix

**Status: FIXED**

Root cause:
- `web/src/App.tsx` had mojibake (mojibake) Arabic strings in `stripSourcesSection()` regex patterns and `AR_TO_EN_IMG` mapping
- Arabic text was originally written as UTF-8 but was saved/displayed as Windows-1252 (Latin-1), corrupting characters
- Example: `Ù…ØµØ§Ø¯Ø±` should be `مصادر`, `Ø§Ù„Ù…ØµØ§Ø¯Ø±` should be `المصادر`

Changes applied:
| Change | File |
|--------|------|
| Fixed Arabic regex patterns in `stripSourcesSection()` | `web/src/App.tsx:133,147` |
| Fixed `AR_TO_EN_IMG` mojibake keys (40 entries) | `web/src/App.tsx:168-178`+ |
| Created shared `stripSourcesSection()` utility | `src/utils/source-stripper.ts` |
| Added 15 source-stripping tests | `tests/source-stripping.test.ts` |
| Updated smoke:chat-parity with mojibake check | `scripts/smoke-chat-parity.ps1` |

---

## Next Recommended Tasks

1. ✅ ~~Add `injectLanguageInstruction()` to CLI~~ — DONE (chat-parity task)
2. ✅ ~~Add `detectStatsFollowUp()` execution in stream path~~ — DONE (already present, verified)
3. ✅ ~~Add `shouldSearchEntity()` to stream path~~ — DONE (already present, verified)
4. ✅ ~~Fix test hang/timeout~~ — DONE (sequential runner, compact tests)
5. ✅ ~~Fix Arabic `stripSourcesSection` mojibake~~ — DONE (corrected Arabic in App.tsx, shared utility, tests)
6. ✅ ~~Add session tracking to web API~~ — DONE (Phase 1 MVP: web chat turns recorded as brain events via `recordWebChatTurn()`)
7. ✅ ~~**Recall Injection MVP** — Wire `buildRecallContext()` into web API system prompt for memory recall~~ — DONE (Phase 2: `web-recall.ts` helper, `upsertNode()` in `recordWebChatTurn()`, metadata tracking)
8. **🔴 Answer Critic / Quality Pipeline** — ✅ DONE (deterministic MVP). Post-generation quality check on AI responses with 11 checks. Returns metadata in API responses and SSE done events. 22 tests, smoke script. **Remaining**: AI-based critic for semantic quality (future), CLI integration, streaming auto-correction.
9. ✅ ~~**Tool System + Approval System MVP** — DONE~~ — Tool registry, approval system, action log, 4 core tools (list_files, read_file, write_file, run_command), CLI dev command, 19 deterministic tests, smoke script.
10. ✅ ~~**Agent Planner → Tool Proposal MVP** — DONE~~ — Deterministic planner (`planToolActionsForTask()`), approval integration, safe execution helper (`executeApprovedToolPlan()`), display formatter, CLI command (`hysa plan-tools plan`), 25 deterministic tests, smoke script. **Remaining**: Tool Execution Loop MVP (AI proposes → review → execute → feed results back to AI).
11. ✅ ~~**True E2E Chat Smoke** — End-to-end smoke that tests a real chat request through the full stack (CLI or web).~~ **DONE** — `smoke:hysa-chat-e2e` (deterministic by default) starts web server, POSTs to real `/api/chat` and `/api/chat/stream`, verifies English/Arabic responses, sessionId, answerQuality, no JSON leak, no crash. Live provider variants: `smoke:hysa-chat-e2e:live`, `smoke:hysa-chat-e2e:live:quick`, `smoke:hysa-chat-e2e:live:required`.
12. ✅ ~~**Tool Execution Loop MVP** — AI proposes → review → execute → feed results back to AI (loop).~~ **DONE** — `runToolExecutionLoop()` with plan, approval, execution, context summary. CLI `hysa agent run` command. 18 tests. `smoke:tool-execution-loop`. **Remaining**: Web approval UI, AI tool result → second-pass answer re-generation.
13. **Add per-message size validation** — Reject or warn on messages > 100K chars before processing
13. **CLI paste handling** — Test and document CLI large input limits
14. **Semantic truncation** — Improve `truncateMessages()` to truncate at sentence/paragraph boundaries instead of character boundaries
15. **Web memory auto-save** — Add `writeMemoryFromText()` check in web API, same as CLI
16. ✅ ~~**Web Approval UI** — Interactive tool approval in web frontend~~ **DONE** — `/api/agent/plan-tools`, `/api/agent/execute-tools`, ToolPlanPanel + ToolActionCard components, chat integration. **Remaining**: Visual polish on ToolPlanPanel, auto-continue stream re-generation instead of new message.
