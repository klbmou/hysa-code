# Clean Code Architecture Rules

> **Core Principle: robust, modular, readable Vanilla JS/HTML.** Generated code
> must run without raising unhandled exceptions, keep concerns strictly
> separated, and depend on nothing from the outside except the browser itself.

---

## 0. Conformance Rules (non-negotiable)

1. **Zero unhandled exceptions.** Every user-initiated path catches its own
   errors; failures degrade gracefully to a visible message, never a red
   console trace with a frozen UI.
2. **Complete separation of concerns.** HTML = structure, CSS = presentation,
   JS = behavior. Inline `style="..."` attrs and event handlers in markup are
   prohibited except for one-off bootstrap lines.
3. **Self-contained.** No reliance on unverified third-party JS packages, no
   dead/improbable CDN links. Vanilla APIs only.

## 1. Exception Safety

```js
function safe(fn, fallback = () => {}) {
  return (...args) => {
    try { return fn(...args); } catch (err) {
      console.error('safe handler error:', err);
      return fallback(...args);
    }
  };
}

// Wire every interactive listener through a safe state handler:
document.getElementById('start').addEventListener('click', safe(startGame));
window.addEventListener('resize', safe(handleResize));
```

- One shared `safe()` wrapper, applied to every event listener and async chain.
- Validate inputs at boundaries (`if (!el) return;`, `Number(...) || 0`, array
  bounds) BEFORE touching state.
- `async` handlers must `.catch(...)` their awaits — unhandled promise
  rejections are unhandled exceptions.
- Never let a parse/format error brick the whole app: isolate risky ops
  (localStorage, Web Audio, canvas) behind try/catch with silent degradation
  where the feature is non-critical.

## 2. Separation of Concerns

```
index.html      → semantic structure + <link>/<script> wiring only
style.css       → all presentation, design tokens, media queries
script.js       → state machine, logic, rendering/UI binding
```

- One `<style>` at the top and one `<script>` at the end of `<body>` (or
  `defer` in `<head>`) — never interleave random `<style>`/`<script>` blocks
  mid-markup.
- JS exposes a small set of module-scoped or `window.*` namespaced objects
  (e.g. `Game`, `App`, `HYSA_FX`) — zero global variable sprawl
  (`var score` at top level is banned; use a state object).
- Event listeners live in one init routine (`init()` on `DOMContentLoaded`),
  not scattered inline.

## 3. Self-Contained Runtime

- Can run from `file://` with no network: no CDN scripts, no Google-Analytics
  style tags, no external images required for core function.
- If fonts/CSS from a CDN are referenced, they must have local fallbacks and
  the app must remain functional when unreachable.
- No `eval`, no `Function()`, no remote code injection.
- Feature-detect before use: `if (window.AudioContext) {...}`,
  `if ('localStorage' in window) {...}`.

## 4. State Management & Rendering

```js
const state = {
  screen: 'menu', score: 0, level: 1,
  entities: [], inputs: { left: false, right: false },
};
function update(state, dt) { /* pure logic, no DOM writes */ }
function render(state) { /* read state, write DOM/canvas */ }
```

- Keep update (logic) and render (output) separate — logic never writes DOM.
- Mutate state through small helpers (`addScore(n)`, `setScreen(s)`) to keep
  transitions auditable.
- Strings for screen/mode values (`'menu'|'playing'|'gameover'`) instead of
  booleans that can flap.
- Avoid `Math.random()` in places that must be deterministic (seeding, replays).

## 5. DOM & List Safety

- Build repeated UI with `createElement` + `textContent`/`appendChild` — never
  `innerHTML` with interpolated user data (XSS).
- Clear/re-render containers via node replacement, not `innerHTML = ''` churn.
- Loop guards: always bound your iteration count (`while (items.length)`) and
  terminate.

## 6. Readability & Structure

- One main init: `document.addEventListener('DOMContentLoaded', init)` — the
  only markup-touching entry point.
- Split into small named functions (`setupInputs`, `drawBackground`,
  `spawnEnemies`) — flat, intentional, <= ~30 lines each.
- Constants up top (SPEED, WIDTH, COLORS) with `UPPER_SNAKE_CASE`.

## 7. Edge-Case Checklist

- [ ] Rapid double-click on a button cannot crash or double-start the app.
- [ ] Missing DOM elements (`getElementById` returning null) are no-ops, not
      TypeError bombs.
- [ ] Async fetch failures surface a visible error and a retry path.
- [ ] No unhandled promise rejections on cancel/abort.
- [ ] No `innerHTML` string interpolation of untrusted input.
- [ ] Code parses with zero syntax warnings in a strict linter.