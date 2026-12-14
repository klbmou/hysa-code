# HYSA Provider Roles

## Overview

HYSA assigns AI providers as specialised workers based on task requirements. Each role has a preferred provider tier, cost profile, and capability requirement. Roles are modelled as `OrchestrationWorkerRole` in the orchestration module.

## Role Definitions

### planner
| Property | Value |
|----------|-------|
| **Purpose** | Break a complex request into sub-steps. Never produces code or output visible to the user. |
| **Model** | Cheap/fast — free-tier or small local model (e.g. Gemini 2.5 Flash, Qwen 2.5 Coder 7B) |
| **Provider tier** | `free_api` or `local_free` |
| **Input** | User message + task kind + available context |
| **Output** | Ordered list of steps with worker role assignments |
| **When used** | Risk level > low, or task requires multi-step reasoning |

### code_agent
| Property | Value |
|----------|-------|
| **Purpose** | Write or edit code. The primary coding worker. |
| **Model** | Best available coding model — Claude Sonnet, GPT-4o, DeepSeek Coder, Qwen Coder |
| **Provider tier** | `premium_api` or best `free_api` fallback |
| **Input** | Task plan + project context + file contents |
| **Output** | Diffs or file writes |
| **When used** | Task kind is `code_edit`, `debug_error`, or `code_explain` with file changes |

### researcher
| Property | Value |
|----------|-------|
| **Purpose** | Gather information from web searches or project sources. Does not produce final answers. |
| **Model** | Fast model with web-search tool access (Gemini 2.5 Flash, GPT-4o-mini) |
| **Provider tier** | `free_api` |
| **Input** | Search queries + source requirement |
| **Output** | Ranked sources with snippets and relevance assessments |
| **When used** | `needsWebSearch` is true, or `sourceRequirement` includes `web_sources` |

### reviewer
| Property | Value |
|----------|-------|
| **Purpose** | Inspect code/output for bugs, missing edge cases, hallucinations, style issues, and security problems. |
| **Model** | Capable reviewer — Claude Sonnet, GPT-4o |
| **Provider tier** | `premium_api` or best available |
| **Input** | Proposed changes + original request + verification constraints |
| **Output** | Issues list (critical / warning / nit) + pass/fail recommendation |
| **When used** | Risk level > low, or task involves code changes or UI modifications |

### final_synthesizer
| Property | Value |
|----------|-------|
| **Purpose** | Combine all intermediate outputs into one clean, coherent final answer. |
| **Model** | Mid-range — balances quality and cost (Gemini 2.5 Flash, GPT-4o-mini) |
| **Provider tier** | `free_api` or `premium_api` |
| **Input** | User request + plan + research + code changes + review results |
| **Output** | Final user-facing answer with source chips |
| **When used** | Always — every orchestrated request runs through the synthesizer |

### vision_agent
| Property | Value |
|----------|-------|
| **Purpose** | Analyse images — screenshots, diagrams, UI mockups, photos of errors. |
| **Model** | Vision-capable (Gemini 2.5 Flash, GPT-4o, Claude Sonnet) |
| **Provider tier** | As needed for vision capability |
| **Input** | Image data + user question |
| **Output** | Image analysis text |
| **When used** | `needsVision` is true |

## Role Selection Logic

In `createOrchestrationPlan`, roles are assigned by deterministic heuristics:

```ts
if (needsVision)          → roles = ["vision_agent", "final_synthesizer"]
if (codeEdit && risk > low) → roles += ["code_agent", "reviewer", "final_synthesizer"]
if (webSearch)             → roles += ["researcher", "final_synthesizer"]
if (risk > medium)         → roles.unshift("planner")
```

## Provider Assignment (Future)

Once the orchestration executor is wired into `smart-router.ts`, provider assignment per role should:

1. Check the provider's tier vs role requirement
2. Prefer the best available provider for each role
3. Fall back through the existing health/cooldown system
4. Log which provider served each role for debugging
