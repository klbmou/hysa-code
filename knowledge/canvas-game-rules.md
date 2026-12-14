# Canvas Game Architectural Rules

> **Core Principle: ZERO black-screen HTML5 Canvas games.** Every generated
> canvas game must render on frame 1, animate at 60 fps, scale to any screen,
> react to input, play procedural audio, and expose a complete UI state
> machine. An empty canvas is a failed deliverable.

---

## 0. Conformance Rules (non-negotiable)

1. **Never** ship a canvas that is blank on load. A background, ground line,
   grid, or starfield must be drawn before the first `requestAnimationFrame`
   returns.
2. **Never** rely on raw `<canvas>` text (`ctx.fillText`) for menus, scores, or
   overlays. All UI screens MUST be HTML/CSS overlays layered above the canvas.
3. **Never** bundle external assets (MP3, WAV, sprite sheets, CDN scripts).
   Every visual and audio effect must be synthesized in code.
4. **Never** use `setTimeout`/`setInterval` for the render loop. Frame timing
   comes from `requestAnimationFrame` with a measured `deltaTime`.

## 1. Game Loop (mandatory scaffolding)

```js
let lastTime = 0;
let state = { dt: 0, elapsed: 0, fps: 60 };

function frame(timestamp) {
  const delta = Math.min((timestamp - lastTime) / 1000 || 0, 0.05); // clamp: tab-switch spike
  lastTime = timestamp;
  state.dt = delta;
  state.elapsed += delta;
  update(state, inputs);
  render(ctx, state, assets, width, height);
  requestAnimationFrame(frame);
}
requestAnimationFrame((t) => { lastTime = t; requestAnimationFrame(frame); });
```

Rules:
- `deltaTime` must be measured from the `timestamp` argument, never computed
  from `Date.now()` inside the loop.
- Clamp `deltaTime` to `<= 0.05s` so entity positions never tunnel through
  years of physics when the tab is backgrounded.
- All per-frame logic must be driven by `deltaTime` (never by fixed pixel
  steps per frame).

## 2. Strict Rendering Lifecycle

Every frame render in this exact order — never mutate the active context state:

```js
function render(ctx, state, W, H) {
  ctx.save();                          // 1. save pristine state
  ctx.clearRect(0, 0, W, H);           // 2. clear full viewport
  drawBackground(ctx, W, H);           // 3. background / starfield / grid
  drawEntities(ctx, state);            // 4. entities: player, enemies, bullets, particles
  drawForeground(ctx, W, H);           // 5. any HUD primitives drawn on the canvas (optional)
  ctx.restore();                       // 6. restore pristine state
}
```

- The ONLY divergence allowed: an optional full-screen FX canvas layered above
  the game canvas for particles/screen-shake. Never draw FX into the gameplay
  context.
- `save()` / `restore()` must be balanced within the same function scope.

## 3. Responsive High-DPI Scaling

```js
const dpr = Math.min(window.devicePixelRatio || 1, 2);
canvas.width = cssW * dpr;
canvas.height = cssH * dpr;
canvas.style.width = cssW + 'px';
canvas.style.height = cssH + 'px';
ctx.setTransform(dpr, 0, 0, dpr, 0, 0); // all drawing in CSS pixels
```

- Always render in CSS pixel coordinates; scale the context, not the draw calls.
- Cap `dpr` at `2` to protect low-end GPUs.
- Handle `resize` (debounced) — recompute `cssW`/`cssH` from the container and
  re-apply this block.

## 4. UI State Machine (MENU → PLAYING → PAUSED → GAME_OVER)

```js
const GAME_STATE = { MENU: 'MENU', PLAYING: 'PLAYING', PAUSED: 'PAUSED', GAME_OVER: 'GAME_OVER' };
let gameState = GAME_STATE.MENU;
```

- `MENU`: an HTML overlay with title + Start button.
- `PLAYING`: keyboard/touch input active; `requestAnimationFrame` driven.
- `PAUSED`: loop keeps running but `update()` is skipped; a Pause overlay is
  shown; resume resumes the same frame (do not reset `lastTime`).
- `GAME_OVER`: loop may stop; overlay shows final score + Restart button.
- Every state transition resets state-specific flags (input buffer, spawn
  timers) to avoid phantom inputs carrying across screens.
- Overlays are fixed-position HTML/CSS divs (`position: fixed; inset: 0;
  z-index: 10`), shown/hidden via a `hidden`/`is-hidden` class — never
  `ctx.fillText` menus.

## 5. Input Handling (keyboard + touch)

```js
const inputs = { left: false, right: false, fire: false };
addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (e.key === 'ArrowLeft') inputs.left = true;
  if (e.key === 'ArrowRight') inputs.right = true;
  if (e.key === ' ' || e.key === 'ArrowUp') inputs.fire = true;
  e.preventDefault(); // stop page scroll
});
addEventListener('keyup', (e) => { /* mirror the above, set to false */ });
```

- Provide touch controls (on-screen buttons or drag-to-move) so the game
  works on mobile.
- Guard `preventDefault()` only for handled keys; never for text inputs.

## 6. Procedural Audio (Web Audio API only)

```js
let AC = null;
function audio() {
  if (!AC) { AC = new (window.AudioContext || window.webkitAudioContext)(); }
  return AC;
}
function tone(freq, dur, type = 'square', vol = 0.06, slideTo = null) {
  const c = audio(); if (!c) return;
  const o = c.createOscillator(), g = c.createGain(), t = c.currentTime;
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t); o.stop(t + dur + 0.02);
}
```

- Resume the `AudioContext` inside the first user gesture (`click`/`keydown`)
  to satisfy autoplay policies.
- Common SFX: shoot `tone(220, 0.12, 'sawtooth', 0.05, 120)`, explosion
  `tone(110, 0.3, 'square', 0.09, 30)`, click `tone(760, 0.06, 'square', 0.04, 620)`.
- Zero external audio files.

## 7. Visual Richness Floor

A game without feedback feels broken. At minimum include:

- **Particles** — small burst on every hit/explosion (`count >= 18`, gravity
  + fading alpha, cap total particles at ~450).
- **Screen shake** — tiny shake `(amplitude 6–10px, decay 0.85/frame)` on
  explosions/hits.
- **Score feedback** — HUD score + level counts; pulse animation on score
  change.

## 8. Collision & Physics

- Use axis-aligned bounding-box (`left/right/top/bottom` overlap) or circle
  distance checks; never pixel-perfect typecasting.
- Move bullets with `velocity * deltaTime`, then test collisions in the same
  frame.
- Remove entities by filtering/splicing; never mutate an array while iterating
  it with `forEach`.

## 9. Edge-Case Checklist

- [ ] Page visibility change (`visibilitychange`) pauses the game loop clock.
- [ ] Window resize re-applies the DPR block without resetting game state.
- [ ] Restart fully resets `state`, arrays, score, and timers — no ghost state.
- [ ] `deltaTime` clamped; no NaN from a zero `lastTime`.
- [ ] Works offline — no CDN or external fetches.
- [ ] `<canvas>` has explicit `width`/`height` attributes so CSS cannot blank it.