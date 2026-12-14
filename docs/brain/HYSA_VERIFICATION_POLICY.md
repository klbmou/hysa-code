# HYSA Verification Policy

## Principles

1. **Build success is not enough** — a successful build does not mean the change is correct.
2. **Every change must be verifiable** — each modification must have a corresponding verification step.
3. **Verification must be reproducible** — exact commands and expected output must be documented.
4. **No success report without evidence** — claims of success must include actual command output.

## Verification Levels

Each level is stricter than the previous. The `OrchestrationPlan.verification` array lists all required checks.

| Level | Check | When Required |
|-------|-------|---------------|
| `none` | No verification | Read-only analysis, general chat, web research only |
| `typecheck` | `npx tsc --noEmit` | TypeScript changes that don't alter runtime behaviour |
| `build` | `npm run build` | Any file change in `src/` or `web/` |
| `tests` | `npx vitest run` or `npm test` | Code changes with existing test coverage |
| `served_localhost` | `curl http://localhost:PORT` | Web UI or API changes |
| `manual_visual_review` | Open in browser and inspect | CSS, layout, or visual component changes |

## When Each Level Applies

### Task kind → verification mapping

| TaskKind | Default Verification |
|----------|---------------------|
| `code_edit` | `build`, `tests` |
| `code_explain` | `none` |
| `debug_error` | `build`, `tests` |
| `web_research` | `none` |
| `project_scan` | `none` |
| `ui_design_review` | `build`, `served_localhost`, `manual_visual_review` |
| `vision` | `none` |
| `general_chat` | `none` |
| `arabic_explanation` | `none` |

### Combined risk + verification

```
risk = low    → verification = none or minimum
risk = medium → verification = build + tests (if code change)
risk = high   → verification = build + tests + served_localhost + manual_visual_review
```

## Verification Commands Reference

```bash
# TypeScript check
npx tsc --noEmit

# Build (Vite frontend)
cd web && npm run build

# Full test suite
npm test

# Single test file
npx tsx --test tests/orchestration-planner.test.ts

# Start server
npx tsx src/web/server.ts

# Check server response
curl -s -o /dev/null -w "%{http_code}" http://localhost:8787

# Served asset check
curl http://localhost:8787/assets/index-*.css | grep "needed-class-or-content"
```

## Reporting Format

After every change, the report must include:

```
1. Changes made
   - files created/modified
   - lines added/removed

2. Verification results
   - command executed
   - exit code
   - relevant output excerpt
   - pass/fail

3. Risk assessment
   - anything that could break
   - what was manually reviewed
   - what should be double-checked
```

## Examples

### Code edit with build verification
```
❯ npx tsc --noEmit         → exit 0
❯ cd web && npm run build   → exit 0 (60 modules, 101 KB CSS)
❯ npm test                  → exit 0 (27 passed)
✅ All checks pass
```

### UI change with visual review
```
❯ cd web && npm run build        → exit 0
❯ npx tsx src/web/server.ts      → server on :8787
❯ curl localhost:8787/?v=check   → 200 OK
Manual review:
  - Landing page renders video hero
  - Chat page renders clean dark background
  - No purple gradient visible
✅ All checks pass
```

## Provider Change Verification

When the AI provider system is modified:
1. Run the full test suite (`npm test`)
2. Run provider-specific tests: `npx tsx --test tests/provider-fallback-chain.test.ts tests/provider-capabilities.test.ts`
3. Verify at least one free provider responds: `npx tsx -e "..."` (integration test to be written)

## Chat Change Verification

When chat behaviour is modified:
1. Tests for streaming: at minimum verify `tool-call-stripping.test.ts` and plan execution tests
2. Tests for non-streaming: verify `provider-fallback-chain.test.ts`
3. Manual: send a test message in chat and observe correct tool call rendering and source chip display
