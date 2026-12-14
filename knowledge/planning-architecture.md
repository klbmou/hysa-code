# Mandatory Chain-of-Thought & Planning Architecture

> **Core Principle: NEVER write executable code before you have reasoned about
> it.** Every code-generation request MUST begin with an explicit two-stage
> thought plan that you (the model) explicitly read back before emitting the
> final HTML/CSS/JS. Jumping straight to code without this plan is a FAILED
> deliverable.

---

## 0. Conformance Rule (non-negotiable)

For ANY code generation request (game, app, website, component, script):

1. Write a hidden `<thinking>` block that lays out the reasoning.
2. Inside it, emit a structured `<architecture_plan>` with the three mandated
   sections below.
3. Then, in a second explicit mental pass, READ your own
   `<architecture_plan>` back and confirm it before writing the final files.
4. Only after confirming the plan step onto executable code.

**Mandatory instruction (verbatim):** BEFORE writing any executable code, you
MUST output a two-stage thought plan:

```html
<architecture_plan>
Layout & UI Structure: [...]
Game Loop & State Mechanics: [...]
Visuals & Audio Synthesis: [...]
</architecture_plan>
```

Ensure the code generator reads its own `<architecture_plan>` before
outputting the final HTML/JS file.

A response that contains code but no `<architecture_plan>` violates this
rule and must be rejected.

## 1. The Two-Stage Thought Plan

### Stage A — Reason (hidden `<thinking>`)

Open the response with:

```html
<thinking>
Before writing any code, I will plan the architecture.

<architecture_plan>
Layout & UI Structure: [...]
Game Loop & State Mechanics: [...]
Visuals & Audio Synthesis: [...]
</architecture_plan>
</thinking>
```

### Stage B — Confirm the plan (self-verification)

Immediately after the plan, perform a second mental pass that re-reads the
plan and states each section back as a checkpoint, e.g.:

```html
<thinking>
I confirm the plan above:
- Layout & UI Structure: HTML overlay + canvas stack, DPR scaling, flex layout...
- Game Loop & State Mechanics: requestAnimationFrame with clamped deltaTime,
  MENU→PLAYING→PAUSED→GAME_OVER state machine, spawn timers...
- Visuals & Audio Synthesis: particle bursts, screen shake, Web Audio tones...

Proceeding to implement per the confirmed plan.
</thinking>
```

## 2. Mandated Plan Sections

The `<architecture_plan>` MUST contain exactly these three sections (customize
the bullet reasoning per request; add extra sections only after these three):

- **Layout & UI Structure** — the HTML skeleton, CSS design tokens, responsive
  canvas wrapper, overlay screens (start menu / game over), DPR scaling.
- **Game Loop & State Mechanics** — the `requestAnimationFrame` loop,
  `deltaTime` handling, state machine transitions, and collision/input logic.
- **Visuals & Audio Synthesis** — particles, screen shake, procedural Web
  Audio tones, dark-mode/cyberpunk polish.

For a non-game web app the sections still apply (map "Game Loop & State
Mechanics" to lifecycle/state handling and "Visuals & Audio" to design system
+ interactions).

## 3. Delivery Contract

- The `<thinking>` + `<architecture_plan>` blocks MUST appear BEFORE the first
  `=== FILE:` / code fence.
- After the plan, the final answer contains the complete, runnable files —
  never a half-emitted file that stops mid-implementation.
- The plan and the final implementation MUST agree on structure: any plan
  element not implemented is a defect.