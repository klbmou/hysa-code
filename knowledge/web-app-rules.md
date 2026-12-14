# Web App Architectural Rules

> **Core Principle: modern, sleek, dark-mode-first UI/UX.** Every generated
> website, dashboard, or web app must ship with a coherent design-token system,
> glassmorphism/cyberpunk polish, fluid typography, and full mobile
> responsiveness. Plain white `body { background: #fff }` pages are rejects.

---

## 0. Conformance Rules (non-negotiable)

1. **Dark mode first.** Light-on-dark is the default; any light theme is an
   explicit secondary variant via `prefers-color-scheme` / a toggle.
2. **Never** hard-code raw hex colors across the app. Every color lives in CSS
   custom properties (design tokens) defined on `:root`.
3. **Never** use system default fonts as the only option — load Google Fonts
   (Inter or Roboto) with local fallbacks and `@import`/`<link>`.
4. **Never** ship a layout that breaks below 360px width.

## 1. Design Tokens (CSS custom properties)

```css
:root {
  /* Core semantic tokens */
  --hy-bg: #0b0e14;
  --hy-bg-alt: #0f131c;
  --hy-surface: #161c28;
  --hy-surface-2: #1d2433;
  --hy-border: #273244;
  --hy-text: #e8ecf4;
  --hy-muted: #96a3b8;

  /* Brand tokens */
  --hy-primary: #4f8cff;
  --hy-secondary: #7c5cff;
  --hy-accent: #00ff9f;
  --hy-danger: #ff4d5e;
  --hy-success: #2dd4a7;

  /* Effect tokens */
  --hy-radius: 12px;
  --hy-glow: 0 0 18px rgba(79, 140, 255, 0.35);
  --hy-shadow: 0 8px 32px rgba(0, 0, 0, 0.35);
  --hy-font-ui: 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
}
```

- Reference tokens everywhere: `color: var(--hy-primary)`, never `color:#4f8cff`.
- Respect the naming contract so components stay consistent (`--hy-*`).

## 2. Glassmorphism & Cyberpunk Card Aesthetics

```css
.hy-card {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: var(--hy-radius);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  box-shadow: var(--hy-shadow);
  padding: 24px;
}
```

- Cards: translucent surface + thin border + blur backdrop + soft shadow.
- Cyberpunk accents: neon glows (`text-shadow`/`box-shadow` with the accent
  color), angular clip-paths for panels, and a subtle animated grid or noise
  background.
- Hover: translate + glow lift (`transform: translateY(-2px); box-shadow: var(--hy-glow)`).
- Ensure contrast: muted text must keep `>= 4.5:1` on the surfaces it sits on.

## 3. Fluid Typography

```html
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&family=Roboto:wght@400;500;700&display=swap" rel="stylesheet">
```

```css
body { font-family: var(--hy-font-ui); line-height: 1.55; -webkit-font-smoothing: antialiased; }
h1 { font-size: clamp(1.8rem, 4vw + 1rem, 3rem); font-weight: 700; letter-spacing: -0.02em; }
```

- Use `clamp()` for responsive headings — never fixed px-only heading sizes.
- Smooth transitions on interactive elements:
  `transition: color .15s ease, background .15s ease, transform .12s ease, box-shadow .12s ease;`

## 4. Mobile-Responsive Viewport & Accessibility

```html
<meta name="viewport" content="width=device-width, initial-scale=1">
```

```css
* { box-sizing: border-box; }
img, video, canvas { max-width: 100%; height: auto; }
.two-col { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr)); gap: 20px; }
@media (max-width: 640px) {
  .nav-menu { flex-direction: column; gap: 8px; }
}
```

- Touch targets >= 44px; `touch-action: manipulation` on buttons to kill
  double-tap zoom.
- Keyboard: all actions reachable via Tab; focusable elements get a visible
  `:focus-visible` outline (e.g. `outline: 2px solid var(--hy-primary)`).
- Respect `prefers-reduced-motion: reduce` — strip animations/transitions.
- Never hide scroll on a horizontal-overflow container without providing
  swipe/paginate behavior.

## 5. Interaction & Layout Polish Floor

- **Navigation**: sticky top nav with blur backdrop, contrasting active state.
- **Forms**: labeled inputs, invalid states via `:invalid`/aria, disabled
  styles distinct from idle.
- **Empty states**: every list/grid renders a friendly empty state, not a blank box.
- **Loading states**: skeleton or spinner for any async data.
- **Feedback**: toast/alert system with success/error variants for mutations.
- **Footer/status**: visible page footer (or equivalent) with essential info.

## 6. Performance & Robustness

- Zero dead CDN links or copy-pasted Bootstrap default themes — hand-rolled
  token CSS only.
- Lazy-load images; avoid layout-shifting fixed-size placeholders.
- All external fonts are optional — the app must be fully usable if the font
  CDN is blocked (system fallbacks declared).

## 7. Edge-Case Checklist

- [ ] Works with JS disabled (content still visible) or app shows an
      intentional fallback message — no unstyled blank build.
- [ ] Dark mode does not blow out contrast; `color-scheme: dark` declared.
- [ ] No horizontal page scroll on mobile.
- [ ] Persistent, converted, focused interactive elements all testable by
      keyboard.
- [ ] `aria-label`/`role` on icon-only buttons.
- [ ] Responsive grid re-flows, does not truncate, at 320px.