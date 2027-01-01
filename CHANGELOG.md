# Changelog

## v2.0.5 (Test baseline & Linux startup)

### Fixed
- openai_router is usable when a base URL exists (API key optional for local keyless 9Router); invalid/missing key still triggers request-time 401/403 provider cooldown.
- Restored MessageBubble ghost hard-kill-switch guard/marker (behavior unchanged) and fixed duplicate-const web build break.
- Restored getCasualGreetingReply export for casual greeting fast path (saves provider quota).
- Linux-safe prod startup: replaced broken Windows-only start:prod (missing dist/web/prod-cluster.cjs) with node dist/web/coding-start.js and added start:prod:linux.

### Tests
- Updated intentional product-change tests with justifications (activity Planning label, neutral prompt no longer injects clean-code constitution, model-router directive wording).
- Aligned nagham isolation provider-failure expectation to categorized invalid_key 401 friendly response.
- Full suite: 1263 pass, 0 fail, 0 skipped.

## v2.0.4 (Image pipeline)

Image generation now runs through 9Router only, and the web UI can show the result.

### Changed
- /api/image/generate uses generateImage() from src/ai/image-gen.ts (9Router only);
  the Pollinations image code (handleImageGen/handleImageProxy, /api/image/proxy) is removed.
- 9Router base URL is normalized to exactly one /v1 before /images/generations.
- Image model: HYSA_IMAGE_MODEL, else the first model from /v1/models/image (cached).
  Never 'auto', never a chat text model.
- A leading /imagine <prompt> in chat (stream and non-stream) is answered by the
  image pipeline; the system prompt no longer advertises a nonexistent generate_image tool.
- Generated images render inline (zoom, download, RTL-safe) and the composer
  disables the image action when /api/image/status reports unavailable.

### Added
- GET /api/image/status -> { available, reason, model }; one image at a time.
- Stable image error codes with friendly Arabic messages (IMAGE_NO_PROVIDER,
  IMAGE_AUTH, IMAGE_RATE_LIMITED, IMAGE_TIMEOUT, IMAGE_UPSTREAM, ...).
- docs/IMAGES.md and scripts/diag-images.mjs (npm run diag:images).

### Fixed
- The image endpoint was posted without /v1 (404); models were never resolved;
  no UI could display a generated image.

### Known
- On the owner's machine 9Router exposes 17 image models but returns 401 for
  image requests (no image provider key), so the app shows the graceful
  unavailable message until a key/provider is configured in 9Router.


## v2.0.3 (Review fixes)

Security and correctness fixes for the Nagham surface, the command classifier
and file-path handling.

### Security
- Output guard no longer rewrites normal answers: provider names and bare
  status codes are flagged only in internal error text. Model output is
  flagged only for error-shaped content (stack traces, "Error:" prefixes,
  JSON error blobs, absolute paths, secret patterns).
- Nagham API keys must be at least 32 chars; the public server refuses to
  start otherwise. Failed authentication is rate limited per IP before the
  key comparison.
- Nagham rate limits are configurable (`HYSA_NAGHAM_RATE_PER_KEY`,
  `HYSA_NAGHAM_RATE_PER_IP`, `HYSA_NAGHAM_CONCURRENCY`) and an optional
  `x-hysa-user` header gives per-end-user budgets.
- A user name passed to the Nagham persona is capped at 40 chars and stripped
  of control characters, newlines and markdown headings.
- Command classifier: `find -delete/-exec/-ok/-fprint`, `cp/mv/copy/move/mkdir`,
  state-changing git subcommands, `env/printenv`, and reads of secret files
  (`.env*`, `.ssh`, `*.pem`, `id_rsa*`, `credentials`, `.hysa`) are no longer
  "safe".
- `getClientIP` no longer trusts the leftmost `X-Forwarded-For` entry.
- `shouldIgnore` matches case-insensitively, `safe-path` rejects 8.3
  short names and resolves real paths, and file controllers check the real
  path before serving.

### Fixed
- Streaming no longer trims tokens: leading spaces and whitespace-only
  tokens are preserved, stock openers are stripped once from a buffered
  prefix, and leak detection runs on the accumulated text.
- Stream lifecycle: the LLM request is aborted on client disconnect or
  timeout, and the concurrency slot is released only after the upstream
  settled.

### Changed
- `scripts/deploy-global.ps1` no longer contains or prints real-looking keys.
- PM2 config uses `HYSA_HOST` (the variable the web server reads).
- `docs/ENV.md`, `docs/TUNNEL.md` and `docs/NAGHAM_INTEGRATION.md` document the
  required keys per process and the new settings.

## v2.0.2 (Pre-tunnel audit)

Follow-up audit of v2.0.1 before the tunnel is opened. No breaking API changes.

### Security
- Public (tunnel-facing) server now enforces a Host allowlist (loopback names
  plus `HYSA_ALLOWED_HOSTS` / the `HYSA_PUBLIC_URL` hostname) and rejects an
  unknown Host with 403.
- Public server refuses to start in tunnel mode (`NODE_ENV=production` or
  `HYSA_PUBLIC_URL`) without `HYSA_NAGHAM_API_KEYS`.
- File tools reject Windows-normalized path segments (`.env.`, `package.json.`,
  `x.txt.`), which could otherwise reopen ignored or protected files on Windows.
- `isWithinCwd` rejects Windows drive/UNC paths and backslash parent segments
  on every platform, and file tools validate the raw path before resolution.

### Changed
- Coding server listen host is resolved by `resolveListenHost()`: loopback by
  default in production, `HYSA_HOST` can widen it.
- PM2 runs two apps (`hysa-coding` on 127.0.0.1:8787, `hysa-public` on 8788)
  with new `coding-start.ts` / `public-start.ts` entry points.
- `web/dist/index.html` refreshed; a CI job now fails when the committed build
  artifact is stale.
- Root scratch files removed (`dummy-smoke.js`, `dummy.txt`, empty
  `refactor3.mjs`, `test-docx.*`, `run-tests.cmd`, `web/run-tsc.cmd` - the last
  two contained a hardcoded personal path).

### Added
- `docs/ENV.md` (all environment variables), `docs/DEPLOY.md` (deploy paths and
  which one serves `web/dist`), `scripts/gen-key.mjs`, and
  `scripts/verify-safe-path.ps1`.
- `smoke:security` accepts a remote base URL:
  `npm run smoke:security -- https://your-host` for external verification.

### Tests
- Import-graph isolation test for the public surface (must never reach coding
  tools, files, planner, agent, workspace or config writes).
- Table-driven traversal corpus (raw/encoded/double-encoded/device names/
  junction escape) for safe-path and the file controllers.
- Host guard, bind resolution and startup fail-closed tests.
- Removed load-dependent bounds from process tests (health latency is now
  asserted relative to the command duration; the orphan PID regex accepts any
  PID length).

## v2.0.1 (Hardening)

Security and reliability hardening. Several changes close previously open
behavior, so they are **breaking** for anyone relying on the old permissive
defaults (unrestricted CORS, unauthenticated public access, unconfined file
paths, unapproved command execution).

### Security
- Web API: fail-closed public access guard with timing-safe key comparison; the
  `api_key` query parameter is no longer accepted.
- Web API: default-deny CORS allowlist (with `Vary: Origin`) and an origin guard
  in every mode; host guard and local-only guard added.
- Web API: mutating/debug endpoints blocked outside local access; startup
  assertion requires `HYSA_PUBLIC_API_KEY` in production/tunnel mode.
- Web API: `getClientIP` only trusts forwarded headers when `HYSA_TRUST_PROXY`
  is set.
- `/api/config` redacts stored API keys; `/api/health` detail is local-only.
- `/api/run` now goes through the command tool (classifier + approval); dangerous
  commands remain blocked.
- File tools: path traversal protection (empty/NUL/absolute/`..`/Windows device
  paths/symlink escapes) in read, write, tree and preview controllers.
- Tool plans are bound to a workspace-scoped SHA-256 hash; execution requires a
  matching hash and only runs explicitly approved action IDs.

### Fixed
- `shouldIgnore` is segment-aware, so files such as `src/rebuild.ts` and
  `docs/build-notes.md` are no longer ignored by mistake.
- Provider fallback continues after a rate-limited attempt instead of aborting
  the chain; 9Router cooldowns stay model-scoped. `auto` requires discovery
  health.
- Express error handler returns JSON (413/400/500) instead of HTML stack traces.
- Watchdog timers are unref'd so test processes can exit cleanly.

### Changed
- Deprecated `oc/deepseek-v4-flash-free` replaced by the stable gateway model in
  defaults and model lists.
- `web/package.json` version aligned with the root package (single source of
  truth: root `package.json`).
- Repository metadata points at https://github.com/klbmou/hysa-code.

### Removed
- Tracked `HYSA_MEMORY.json` (personal working state); ship
  `HYSA_MEMORY.example.json` instead and keep the real file git-ignored.
- `logs/`, root `scratch_refactor.mjs`, a refactor diff dump, and the redundant
  `docs/brain.zip` (its unique documents were extracted into `docs/brain/`).
- Stale root reports moved to `docs/archive/`.

## v2.0.0 (Release)

### Web UI Overhaul & AI Sync
- Deep integration of Ollama, Model switching, File Context reading, and robust memory.
- Total revamp of Web UI including scroll-linked animations, true image rendering, and glassmorphic aesthetics.
- Added comprehensive system resource monitoring and AI model health checks.

### CLI UX & Feature Overhaul
- **Full Feature Sync:** CLI now natively supports \--model\ switching and \--attach\ file context reading natively via terminal.
- **Rich Terminal UX:** AI responses stream beautifully, accurately leveraging deep project codebase context matching the Web experience.
- Automated resilient AI provider routing.

### Commit History
* UX: Scroll-linked animations, AI copywriting, unique signature, and forced chat UI fixes (03031b75)
* Major overhaul: Scroll animations, centered layout, real image uploads, dark mode UI, and mic permissions (0d5daae5)
* feat: upgrade to v1.0.0, fix package.json, and launch global SaaS support (b479ced7)
* Fix recovered plan report status (88a7dea5)
* Fix premature CLI timeout during fallback (e3d2397a)
* Add HYSA ignore file (e0071b80)
* Polish production chat UX (7873fbc7)
* Polish production chat UX (1fff137b)
* Add production web security middleware (b5d70507)
* Add Render production web start entrypoint (dc936b59)
* Prepare HYSA Web MVP for deployment (fdf86b10)
* Add Duck Game mini app route (d5fd6c00)
* fix: enable web search routing and image generation (06e9b7b1)
* feat: improve web chat tool events and image generation flow (6208cb11)
* feat: improve web hero chat UX and composer actions (8addcb3a)
* feat: polish hysa web hero visual design (523d1d59)
* feat: redesign web hero chat experience (ed5437d0)
* feat: redesign web chat hero and polish composer (baa954ac)
* feat: redesign web chat hero interface (ed735738)
* feat: polish chat UI image actions and router status clarity (75b1e243)
* fix: improve router fallback diagnostics and 9router support (dd769e66)
* fix: add 9router model-level fallback and probing (eb871839)
* feat: auto-discover 9router and improve fallback routing (b90092fd)
* fix: stabilize 9router routing and provider reliability (a4090321)
* fix: stabilize vision routing provider consistency and search UI (ec28ad76)
* feat: separate text and vision model routing (6645974c)
* fix: route vision and web research tasks reliably (b82d8520)

