# Refactor Plan

Status: **plan only** — no code has been moved. This document derives the real
module map from the current sources and lays out a safe, incremental extraction
order.

Line counts are from the current `hardening/2.0.x` tree (they drift; treat them
as approximate):

| File | Lines | Target |
| --- | ---: | --- |
| `src/cli.ts` | ~4259 | each file < 600 |
| `src/web/controllers/chat.controller.ts` | ~2781 | each file < 600 |
| `src/utils/doctor.ts` | ~1104 | each file < 600 |
| `src/brain/recall.ts` | ~962 | each file < 600 |
| `src/ai/client.ts` | ~902 | each file < 600 |

## Principles

1. **Characterization tests first.** Before touching a file, pin its observable
   behavior with `node:test` + `tsx` tests (same style as `tests/`). The tests
   must fail if behavior changes, not if code moves.
2. **Extract pure functions first.** Pure helpers (formatting, parsing,
   classification, scoring) move with zero risk. Side-effecting code (network,
   filesystem, provider clients) comes later, behind the same tests.
3. **One extraction per commit.** A commit moves exactly one cohesive unit and
   updates imports. No mixed refactor + behavior change.
4. **Zero behavior change.** No renames of exported symbols, no signature
   changes, no "while I'm here" cleanups. Re-exports keep the old import path
   working during the transition.
5. **Done check per extraction** (all four must pass):
   - `npm run check` clean
   - `npm test` green (1051+ tests, 0 failing)
   - the characterization tests for the moved unit pass unchanged
   - a manual smoke of the affected surface (listed per file below)

## Module map from the actual sources

### `src/web/controllers/chat.controller.ts` (~2781)

Real sections found in the file, in order:

- activity emitter / stream tokens (`createActivityEmitter`, `emitStreamToken`)
- shared search patterns, stats follow-up detection
- language detection (`isArabic`, `getResponseLanguage`, `injectLanguageInstruction`)
- simple-question and project-intent detection
- timing helpers (`withTimeout`)
- vision support + 9Router vision discovery/cache
- attachment handling (`sanitizeAttachmentText`, `injectAttachmentContext`,
  `normalizeAttachments`, `hasImageAttachments`)
- vision fallback candidates + error messages
- friendly error messages (`categorizeErrorMessage`, `getFriendlyErrorMessage`)
- message building/sanitizing (`buildVisionMessages`, `assertNoImagePayload`,
  `sanitizeMessagesForTextModel`, `validateProviderConsistency`, local-provider hint)
- `_handleChatStreamInternal` (the large streaming path)
- final-answer enhancement + universal knowledge
- casual greeting reply
- tool budget/steps/progress (`getAdaptiveToolBudget`, `getMaxToolSteps`,
  `isMakingProgress`, `resetToolProgress`, `formatToolResults`, `executeToolCalls`)
- `continueChat`
- `_handleChatInternal` (the large non-streaming path)
- image generation + image proxy
- public entry points (`handleChat`, `handleChatStream`, `callOllamaFallback`,
  `handleErrorFix`, `generateCommitMessage`)

Proposed target tree:

```
src/web/controllers/chat/
  index.ts                 (re-exports: handleChat, handleChatStream, continueChat, ...)
  activity.ts              emitter + stream tokens
  language.ts              language detection/instruction
  intent.ts                simple question, project intent, stats follow-up
  attachments.ts           sanitize/inject/normalize/hasImage
  vision.ts                supportsVision, candidates, discovery cache, error text
  errors.ts                categorize + friendly messages
  messages.ts              build/sanitize/validate message payloads
  tools.ts                 budgets, steps, progress, formatToolResults, executeToolCalls
  streaming.ts             _handleChatStreamInternal
  chat.ts                  _handleChatInternal + handleChat/continueChat
  images.ts                handleImageGen + handleImageProxy
  misc.ts                  enhanceFinalAnswer, greeting, error-fix, commit message
```

Order: `activity` → `intent` → `language` → `errors` → `attachments` →
`vision` → `messages` → `tools` → `images` → `streaming` → `chat`.

Risks: the two big handlers share module-level state (`resetToolProgress`
progress counters) and closure helpers. Extract shared state into an explicit
small module before splitting the handlers. Streaming has SSE write ordering
that tests may not fully cover — add a characterization test around
`createActivityEmitter` and the event sequence first.

### `src/cli.ts` (~4259)

Real sections found in the file:

- `getPackageVersion`, `setupFirstRun`
- helpers (`showHeader`, `formatDiff`, `showHelp`)
- search helpers (`showSearchResults`, `showFindResults`)
- model switching (`switchModel`)
- command execution (`isWindows`, `resolveCommand`, `runCommandSync`)
- tool-call handler (`handleToolCall` with a `switch` over tool names)
- chat loop (`chatLoop`, ~1900 lines) with slash-command blocks:
  built-in, fallback, browser, YOLO, light, latency, brain, brain graph,
  pending app title, memory write, AI message, fast path, capability question,
  agentic plan, project mode, web search intent, entity detection, context
  injection, streaming path, non-streaming path, plan final report
- `start()` (~1200 lines) with subcommands: local, session, brain, persistent
  memory, inspect, cleanup, forget, merge, pin/unpin, graph, recall, profile

Proposed target tree (matches the brief's `src/cli/commands/*`, repl, ui):

```
src/cli/
  index.ts            start() dispatcher + re-exports
  commands/
    session.ts        session commands
    brain.ts          brain + brain graph commands
    memory.ts         persistent memory, forget, merge, pin/unpin, inspect, cleanup
    recall.ts         recall command
    profile.ts        profile commands
    model.ts          model switching command
  repl/
    chat-loop.ts      chatLoop orchestration
    slash/
      builtin.ts
      browser.ts
      yolo.ts
      light.ts
      latency.ts
  ui/
    header.ts         showHeader, showHelp, formatDiff
    search-results.ts showSearchResults, showFindResults
  runtime/
    commands.ts       isWindows, resolveCommand, runCommandSync
    tool-call.ts      handleToolCall
    setup.ts          setupFirstRun, getPackageVersion
```

Order: `ui` → `runtime/commands` → `runtime/setup` → `commands/*` (each
subcommand group is independent) → slash-command groups → `chat-loop`.

Risks: `chatLoop` is one giant closure with local variables shared across all
slash blocks; naive extraction breaks scope. Strategy: extract leaf helpers
first, then convert slash blocks into functions that take an explicit context
object (`{ config, messages, attachedFiles, yolo, ... }`). Keep `start()` wired
to the same command names; the CLI smoke is the guard.

### `src/utils/doctor.ts` (~1104)

Real sections: timeout helper, internet check, runtime models, provider
usability, then one `check*Detailed` function per provider (Ollama, local
OpenAI, OpenCode Zen, OpenRouter, Pollinations, LLM7, Puter, DeepSeek, Gemini,
Groq, generic OpenAI-compatible, HYSA AI, Anthropic proxy, 9Router, OpenAI
Router, llama.cpp), plus `runVisionDiagnostics` and `runDoctor`.

Proposed target tree:

```
src/utils/doctor/
  index.ts        re-exports runDoctor, runVisionDiagnostics
  runner.ts       runDoctor, runVisionDiagnostics, result aggregation
  checks/
    internet.ts
    local.ts      Ollama, llama.cpp, local OpenAI
    cloud.ts      OpenRouter, Gemini, Groq, DeepSeek, HYSA AI, Anthropic proxy
    routers.ts    9Router, OpenAI Router, OpenCode Zen
    free.ts       Pollinations, LLM7, Puter
  shared.ts       withTimeout, runtime models, provider usability
```

Order: `shared` → `checks/free` → `checks/local` → `checks/cloud` →
`checks/routers` → `runner`. Risks: doctor makes live network calls; tests must
mock the fetch layer (see existing doctor tests) so extraction is verified
offline. Manual smoke: `hysa doctor` against a configured provider.

### `src/brain/recall.ts` (~962)

Real sections: types, stemmer, token-overlap scoring, partial-match score,
memory-query fast path, intent detection, smart truncation, lessons/decisions
parsing, keyword extraction and relevance, node relevance v2, provider-node
extraction/formatting, bug-node formatting, session recall, main recall builder
(`buildRecallContext`), `formatRecallContext`, `isRecallAvailable`.

Proposed target tree:

```
src/brain/recall/
  index.ts        re-exports buildRecallContext, formatRecallContext, ...
  types.ts
  scoring.ts      stem, stemToken, tokenOverlap, partialMatchScore, relevance
  intent.ts       isMemoryQuery, detectRecallIntent
  text.ts         truncateText, extractKeywords
  lessons.ts      readLessons, readDecisions
  nodes.ts        provider/bug node extraction + formatting
  session.ts      formatSessionRecall
  builder.ts      buildRecallContext
```

Order: `types` → `text`/`scoring` → `intent` → `lessons` → `nodes` →
`session` → `builder`. Risks: `buildRecallContext` reads files; keep I/O in
`builder`/`lessons` and make scoring pure so it is trivially testable.

### `src/ai/client.ts` (~902)

Real sections: package version, message timeout state, provider timeouts,
error categorization, friendly messages, retryability, fallback priority and
candidate reordering, provider/model skip logic, debug info, client creation,
`createFallbackClient` (the bulk, ~530 lines), `throwAllFailedError`,
local-provider pre-flight, public `createClient`/`wrapClient`.

Proposed target tree:

```
src/ai/client/
  index.ts        re-exports createClient, setMessagesForTimeout, getFallbackCandidates, categorizeError
  errors.ts       categorizeError, categorizeProviderError, friendly messages, retryable
  timeouts.ts     setMessagesForTimeout, getProviderTimeout
  fallback.ts     getFallbackCandidates, reorderByWatchdog, shouldSkipProvider
  debug.ts        logNinerouterFailure, truncate, extractDebugInfo
  factory.ts      tryCreateClient, createFallbackClient, createClient, wrapClient
  preflight.ts    checkLocalProviderReachable
```

Order: `errors` → `debug` → `timeouts` → `fallback` → `preflight` →
`factory`. Risks: fallback behavior is security-sensitive (fail-open vs
fail-closed); the existing fallback/provider tests are the guard and must be
green after every step.

## Overall order of work

1. Add characterization tests for the pure helpers of all five files.
2. `client.ts` (smallest risk, hot path well tested).
3. `recall.ts` (mostly pure).
4. `doctor.ts` (network code behind mocks).
5. `chat.controller.ts` (shared state first, then streaming, then chat).
6. `cli.ts` (largest; shell/command groups before the chat loop).

## Done check (per extraction)

- [ ] `npm run check` clean
- [ ] `npm test` green (0 failing)
- [ ] moved unit's characterization tests pass unchanged
- [ ] old import path still resolves (temporary re-export)
- [ ] manual smoke of the affected surface

## Out of scope

No behavior changes, no dependency upgrades, no deletion of features. Any
behavior fix discovered during extraction is filed separately and done in its
own commit with its own regression test.
