# HYSA Orchestration Blueprint

## Overview

HYSA orchestrates AI providers as specialized workers to produce reliable, verifiable answers. Rather than a single prompt-to-response pass, the system decomposes complex requests into planned steps, assigns worker roles to suitable providers, collects intermediate results, and synthesises a final answer.

## Flow

```
User Request
    │
    ▼
┌─────────────────┐
│  Task Classifier │  (classifyTask → OrchestrationTaskKind)
└────────┬────────┘
         │
         ▼
┌──────────────────────┐
│ Orchestration Planner │  (createOrchestrationPlan)
│ - determines roles   │
│ - sets verification   │
│ - evaluates risk     │
└────────┬─────────────┘
         │
         ▼
┌──────────────────────┐
│  Context Gathering   │
│ - project files      │
│ - web sources        │
│ - knowledge graph    │
│ - session history    │
└────────┬─────────────┘
         │
         ▼
┌──────────────────────┐
│  Worker Assignment   │
│ planner              │  (cheap/fast – task breakdown)
│ code_agent           │  (best coding model)
│ researcher           │  (web & source context)
│ reviewer             │  (bugs, hallucinations)
│ final_synthesizer    │  (combines into one answer)
│ vision_agent         │  (image input only)
└────────┬─────────────┘
         │
         ▼
┌──────────────────────┐
│  Execution           │
│ Run each worker in   │
│ dependency order     │
└────────┬─────────────┘
         │
         ▼
┌──────────────────────┐
│  Verification        │
│ typecheck / build /  │
│ test / served check  │
└────────┬─────────────┘
         │
         ▼
┌──────────────────────┐
│  Final Synthesis     │
│ One clean answer     │
│ with source chips    │
└──────────────────────┘
```

## Decision Points

### 1. Task classification
The existing `classifyTask` in `src/ai/task-classifier.ts` maps the user message to a `TaskKind`. The orchestration planner consumes that kind plus additional signal flags (hasImages, mentionsCurrentEvents, etc.) to produce an `OrchestrationPlan`.

### 2. Orchestration plan
A plan captures:
- **taskKind** — what kind of work this is
- **language** — Arabic, English, mixed, or unknown
- **needsProjectContext** — whether to scan the project tree and relevant files
- **needsWebSearch** — whether to fetch web sources
- **needsVision** — whether image input is present
- **sourceRequirement** — none / project_files / web_sources / project_and_web
- **workerRoles** — which specialised workers to invoke
- **verification** — what checks to run after changes
- **riskLevel** — low / medium / high

### 3. Context gathering
Before workers execute, HYSA gathers context from:
- **Project map** (`src/brain/project-map.ts`) — file tree, imports, dependencies
- **Knowledge graph** (`src/brain/graph-store.ts`) — entities, relationships, past decisions
- **Web search** (`src/tools/web-search.ts`) — current information
- **Session history** — recent conversation turns
- **User preferences** — saved settings, language choice

### 4. Worker execution order
1. **planner** (if risk > low) — breaks task into sub-steps
2. **researcher** (if web needed) — gathers and ranks sources
3. **code_agent** (if code change) — proposes changes
4. **reviewer** (if risk > low) — checks correctness
5. **final_synthesizer** (always) — produces the single output

### 5. Verification
See `HYSA_VERIFICATION_POLICY.md` for details.

## Learning Without Self-Training

HYSA does not train itself. It "learns" through:
- **Project memory** — persistent knowledge graph of entities, imports, and patterns
- **Docs** — project README, docstrings, architecture docs
- **Logs** — build output, test results, error histories
- **Tests** — passing/failing test evidence
- **Saved user preferences** — provider selection, response language, output format
- **Source summaries** — cached web search results with provenance
- **Verified project facts** — confirmed function signatures, types, and exports stored in the graph
