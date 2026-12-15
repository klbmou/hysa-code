# DEPLOY

How HYSA is built and served, and which deploy path serves `web/dist`.

## Two surfaces

| Process | Entry | Port | Bind |
| --- | --- | --- | --- |
| Coding server | `dist/web/coding-start.js` (or `src/web/server.ts`) | `PORT` (8787 local) | `127.0.0.1` in production |
| Public Nagham server | `dist/web/public-start.js` | `HYSA_PUBLIC_PORT` (8788) | `127.0.0.1` |
| Both in one process | `src/web/tunnel-start.ts` | both | both loopback |

Only the public server port is ever tunneled. See `docs/TUNNEL.md`.

## Deploy paths that serve `web/dist`

`web/dist` is served statically by the coding server (`express.static` in
`src/web/server.ts`). Paths that reach it:

| Path | Builds the web first? | Notes |
| --- | --- | --- |
| `npm run deploy:global` -> `scripts/deploy-global.ps1` | Yes (`npm run build` + web `npm run build`) | `-SkipBuild` serves the existing `web/dist` |
| `npm run desktop:build` -> electron-builder | Yes (`build` + `build:web`) | Packages `web/dist/**/*` |
| `npm publish` (`prepublishOnly`) | Yes (`build` + `build:web` + `check`) | `files` includes `web/dist/` |
| PM2 (`ecosystem.config.json`) | **No** | Serves whatever is in `web/dist` |
| Render (`npm start` / `node dist/...`) | **No** | Serves whatever is in `web/dist` |

Because PM2 and Render do not build the web, `web/dist/index.html` stays
tracked and must be refreshed whenever `web/src` changes. The CI job
`web-dist-freshness` rebuilds the web on ubuntu and fails if
`web/dist/index.html` would change. The built JS/CSS assets are gitignored
(`dist/`), so a deploy that does not build must also provide the assets
(e.g. run the web build on the host, or ship them out of band).

## Local deploy

```powershell
npm run build                 # tsc -> dist/
npm run build:web             # vite -> web/dist/
pm2 start ecosystem.config.json
pm2 save
```

`ecosystem.config.json` runs `hysa-coding` on 127.0.0.1:8787 and
`hysa-public` on 127.0.0.1:8788. Keys are read from the environment, never from
the file. For log rotation install `pm2-logrotate`:

```powershell
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 7
```

## Render / production

- The production web entry is `dist/web/prod-cluster.cjs` (or
  `dist/web/render-start.js`), which historically binds `0.0.0.0` so Render can
  reach it. That is the deployed coding server and is separate from the tunnel
  architecture: do not point the tunnel at it.
- Set `NODE_ENV=production` and, if the service is public,
  `HYSA_PUBLIC_API_KEY`. Without it the server refuses to start
  (`assertStartupSecurityConfig`).
- The public Nagham server refuses to start in tunnel mode without
  `HYSA_NAGHAM_API_KEYS`.

## CI

`.github/workflows/ci.yml` runs `npm run check` and `npm test` on
windows-latest and ubuntu-latest, plus the `web-dist-freshness` job.
