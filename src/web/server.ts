import express from 'express';
import { dirname, join, basename } from 'node:path';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Read package.json for version info
const _pkgPath = join(typeof __dirname !== 'undefined' ? __dirname : process.cwd(), 'package.json');
const _pkg = existsSync(_pkgPath) ? JSON.parse(readFileSync(_pkgPath, 'utf-8')) : { version: '1.1.0' };
export const HYSA_VERSION = _pkg.version;

// Use __dirname for CJS (pkg), ESM fallback otherwise
let _dirname: string;
try {
  _dirname = dirname(fileURLToPath(import.meta.url));
} catch {
  _dirname = typeof __dirname !== 'undefined' ? __dirname : process.cwd();
}

import { handleChat, handleChatStream, continueChat, handleErrorFix, generateCommitMessage } from './controllers/chat.controller.js';
import { generateImage, getImageStatus } from '../ai/image-gen.js';
import { handleTranscribe } from './controllers/transcribe.controller.js';
import { getStatus, getConfig, getSystemResources, generateContextMap, updateConfig, getYoloStatus, setYoloStatus, getFallbackStatus } from './controllers/system.controller.js';
import { getProjectTree, getFileContent, saveFile, getFilePreview } from './controllers/files.controller.js';
import { loadPreferences, savePreferences } from './preferences.js';
import { registerAuthRoutes, isRealLocalRequest, requireJson } from './middleware/auth.js';
import type { AuthRequest } from './middleware/auth.js';
import { loadUserMemory, clearUserMemory, setUserMemoryEnabled } from '../auth/user-memory.js';
import { isValidUserId } from '../auth/user-store.js';
import { searchWeb, formatSearchResults, getSearchDiagnostics } from '../tools/web-search.js';
import { RateLimiter } from './rate-limiter.js';
import { securityHeaders, getClientIP, createOriginGuard, createPublicAccessGuard, createEndpointBlocker, rateLimitResponse, createCorsMiddleware, createHostGuard, createLocalOnlyGuard, isLocalRequest, assertStartupSecurityConfig } from './security.js';
import { startServerWithWatchdog } from '../core/server-watchdog.js';
import { runCommandTool } from '../tools/run-command.js';
import { createNaghamRouter } from './routes/nagham.routes.js';
import type { Server } from 'node:http';

// Keep server reference alive so GC doesn't close it
let _serverRef: Server | null = null;

export function getServerRef() { return _serverRef; }
/**
 * Listen host for the coding server. In production it defaults to loopback so
 * the coding surface is never exposed by accident; only HYSA_HOST can widen it.
 */
export function resolveListenHost(host?: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return host || env.HYSA_HOST || (env.NODE_ENV === 'production' ? '127.0.0.1' : undefined);
}

// ── Rate limiters ────────────────────────────────────────────────
const generalLimiter = new RateLimiter({ windowMs: 60_000, maxRequests: 60 });
const chatLimiter = new RateLimiter({ windowMs: 600_000, maxRequests: 10 });
const imageLimiter = new RateLimiter({ windowMs: 600_000, maxRequests: 10 });
const transcribeLimiter = new RateLimiter({ windowMs: 600_000, maxRequests: 30 });

function rateLimitRoute(limiter: RateLimiter, label: string) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const ip = getClientIP(req);
    const result = limiter.check(ip);
    if (!result.allowed) {
      console.log(`[RateLimit] ip=${ip} route=${label} retryAfter=${result.retryAfter}`);
      return rateLimitResponse(res, result.retryAfter);
    }
    next();
  };
}

export async function startWebServer(port = 8787, host?: string): Promise<void> {
  assertStartupSecurityConfig();
  const app = express();

  // Trust proxy only when explicitly configured (HYSA_TRUST_PROXY).
  if (process.env.HYSA_TRUST_PROXY && !/^(0|false|no|off)$/i.test(process.env.HYSA_TRUST_PROXY.trim())) {
    app.set('trust proxy', 1);
  }

  app.use(['/api/chat', '/api/chat/stream', '/api/chat/continue'], express.json({ limit: '25mb' }));
  app.use('/api/transcribe', express.json({ limit: '20mb' }));
  app.use(['/api/file/save', '/api/file/preview'], express.json({ limit: '10mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(createCorsMiddleware());
  app.use(securityHeaders);
  app.use(createHostGuard());
  app.use(createOriginGuard());
  app.use(createPublicAccessGuard());

  // Auth (attaches req.user from session cookie/bearer; registers /api/auth/*)
  registerAuthRoutes(app);

  // Local-only endpoints: never reachable through a proxy/tunnel, any mode.
  const LOCAL_ONLY_PATHS = [
    '/api/run',
    '/api/yolo',
    '/api/config',
    '/api/file',
    '/api/file/save',
    '/api/file/preview',
    '/api/project/tree',
    '/api/logs',
    '/api/debug',
    '/api/download/exe',
    '/api/chat/fix-error',
    '/api/workspace',
    '/api/git',
  ];
  app.use(LOCAL_ONLY_PATHS, createLocalOnlyGuard());
  app.use(['/api/run', '/api/yolo'], createLocalOnlyGuard({ requireKey: true }));

  // Health check — minimal for non-local callers, detailed locally.
  app.get('/api/health', (req, res) => {
    if (!isLocalRequest(req)) {
      res.json({ status: 'ok' });
      return;
    }
    const mem = process.memoryUsage();
    res.json({ status: 'ok', uptime: process.uptime(), memory: { rss: mem.rss, heapUsed: mem.heapUsed }, production: process.env.NODE_ENV === 'production', publicUrl: process.env.HYSA_PUBLIC_URL || null, publicAccessKey: !!process.env.HYSA_PUBLIC_API_KEY });
  });

  // Version endpoint (no auth) — used by auto-updater and landing page
  app.get('/api/version', (_req, res) => {
    const version = HYSA_VERSION;
    const downloadUrl = process.env.HYSA_DOWNLOAD_URL || `https://github.com/klbmou/hysa-code/releases/download/v${version}/HYSA-Setup-${version}.exe`;
    res.json({
      version,
      releaseDate: '2026-06-25',
      downloadUrl,
      changelog: `https://github.com/klbmou/hysa-code/releases/tag/v${version}`,
      updateUrl: `https://github.com/klbmou/hysa-code/releases/download/v${version}`,
      isStable: true,
    });
  });

  // General rate limiter for all /api/* routes (baseline)
  app.use('/api', rateLimitRoute(generalLimiter, '/api/*'));

  // Nagham persona surface: isolated router, never the coding chat pipeline.
  // The local UI is same-origin loopback, so it needs no key; remote/proxied
  // callers still must present one.
  app.use('/api/nagham', createNaghamRouter({ allowLocalUi: true }));

  app.get('/api/status', async (_req, res) => {
    res.json(await getStatus());
  });

  // ── Live log tail (for LogViewer frontend) ──
  app.get('/api/logs', (req, res) => {
    const lines = Math.min(Math.max(parseInt(req.query.lines as string) || 50, 1), 500);
    const logFile = join(process.cwd(), 'logs', 'hysa-out.log');
    if (!existsSync(logFile)) return res.json({ ok: true, lines: [], file: logFile, totalLines: 0, truncated: false });
    try {
      const { statSync, openSync, readSync, closeSync } = require('node:fs');
      const st = statSync(logFile);
      if (st.size === 0) return res.json({ ok: true, lines: [], file: logFile, totalLines: 0, truncated: false });
      const avgBytesPerLine = 120;
      const readBytes = Math.min(lines * avgBytesPerLine, st.size);
      const fd = openSync(logFile, 'r');
      const buf = Buffer.alloc(readBytes);
      const br = readSync(fd, buf, 0, readBytes, Math.max(0, st.size - readBytes));
      closeSync(fd);
      const content = buf.toString('utf-8', 0, br);
      const tail = content.split('\n').filter(Boolean).slice(-lines);
      res.json({ ok: true, lines: tail, file: logFile, totalLines: tail.length, truncated: br < st.size, fileSize: st.size });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });



  app.get('/api/download/exe', (req, res) => {
    // Try process.execPath first (always the exact current version, no extra size)
    const execPath = process.execPath;
    const isNodeExe = basename(execPath).toLowerCase() === 'node.exe';
    const isTemp = execPath.toLowerCase().includes('\\temp\\') || execPath.toLowerCase().includes('\\tmp\\');
    let downloadPath: string | null = null;
    if (!isNodeExe && !isTemp && existsSync(execPath)) {
      downloadPath = execPath;
    } else {
      // Fall back to bundled download.exe
      const bundled = join(webDist, 'download.exe');
      if (existsSync(bundled)) {
        downloadPath = bundled;
      }
    }
    if (!downloadPath) {
      return res.status(404).json({ error: 'Download not available' });
    }
    try {
      const buffer = readFileSync(downloadPath);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', buffer.length);
      res.setHeader('Content-Disposition', 'attachment; filename="hysa.exe"');
      res.end(buffer);
    } catch (err: unknown) {
      res.status(500).json({ error: `Failed to read: ${(err as Error).message}` });
    }
  });

  app.get('/api/config', (_req, res) => {
    const config = getConfig();
    if (!config) return res.status(404).json({ error: 'No config found' });
    const apiKeys = config.apiKeys && typeof config.apiKeys === 'object'
      ? Object.fromEntries(Object.entries(config.apiKeys).map(([k, v]) => [k, v ? '[REDACTED]' : '']))
      : {};
    res.json({ ...config, apiKeys });
  });

  app.post('/api/config', (req, res) => {
    try {
      const updated = updateConfig(req.body);
      res.json(updated);
    } catch (err: unknown) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // -- User Preferences (scoped to authenticated user) ----------------------
  const resolveScopedUserId = (req: AuthRequest, res: express.Response): string | null => {
    // Identity comes ONLY from session. Never trust userId from body/query/header.
    if (req.user) {
      if (!isValidUserId(req.user.id)) { res.status(401).json({ error: 'Authentication required' }); return null; }
      const param = typeof req.params.userId === 'string' ? req.params.userId : '';
      if (param && param !== req.user.id) { res.status(403).json({ error: 'Forbidden' }); return null; }
      return req.user.id;
    }
    // Local fallback ONLY for real loopback requests with no proxy headers.
    if (isRealLocalRequest(req)) {
      const param = typeof req.params.userId === 'string' ? req.params.userId : '';
      if (param && param !== 'local') { res.status(403).json({ error: 'Forbidden' }); return null; }
      return 'local';
    }
    res.status(401).json({ error: 'Authentication required' });
    return null;
  };

  app.get('/api/preferences/:userId', (req: AuthRequest, res) => {
    try {
      const uid = resolveScopedUserId(req, res); if (!uid) return;
      res.json(loadPreferences(uid));
    } catch (_err: unknown) {
      res.status(500).json({ error: 'Failed to load preferences' });
    }
  });

  app.post('/api/preferences/:userId', requireJson, (req: AuthRequest, res) => {
    try {
      const uid = resolveScopedUserId(req, res); if (!uid) return;
      res.json(savePreferences(uid, req.body));
    } catch (_err: unknown) {
      res.status(500).json({ error: 'Failed to save preferences' });
    }
  });

  app.put('/api/preferences/:userId', requireJson, (req: AuthRequest, res) => {
    try {
      const uid = resolveScopedUserId(req, res); if (!uid) return;
      res.json(savePreferences(uid, req.body));
    } catch (_err: unknown) {
      res.status(500).json({ error: 'Failed to save preferences' });
    }
  });

  // -- Per-user memory (strictly scoped) ------------------------------------
  const memoryUserId = (req: AuthRequest, res: express.Response): string | null => {
    if (req.user) {
      if (!isValidUserId(req.user.id)) { res.status(401).json({ error: 'Authentication required' }); return null; }
      return req.user.id;
    }
    if (isRealLocalRequest(req)) return 'local';
    res.status(401).json({ error: 'Authentication required' });
    return null;
  };

  app.get('/api/memory', (req: AuthRequest, res) => {
    const uid = memoryUserId(req, res); if (!uid) return;
    res.json(loadUserMemory(uid));
  });

  app.patch('/api/memory', requireJson, (req: AuthRequest, res) => {
    const uid = memoryUserId(req, res); if (!uid) return;
    const body = (req.body || {}) as { enabled?: boolean };
    if (typeof body.enabled === 'boolean') return res.json(setUserMemoryEnabled(uid, body.enabled));
    res.json(loadUserMemory(uid));
  });

  app.delete('/api/memory', requireJson, (req: AuthRequest, res) => {
    const uid = memoryUserId(req, res); if (!uid) return;
    res.json(clearUserMemory(uid));
  });

  app.get('/api/project/tree', (_req, res) => {
    try {
      res.json(getProjectTree());
    } catch (err: unknown) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/file', (req, res) => {
    const filePath = req.query.path as string;
    if (!filePath) return res.status(400).json({ error: 'Missing path parameter' });
    const result = getFileContent(filePath);
    if (result.content === null) {
      return res.status(404).json({ error: result.error || 'File not found' });
    }
    res.json({ content: result.content });
  });

  app.post('/api/file/save', (req, res) => {
    const { path, content } = req.body as { path: string; content: string };
    if (!path) return res.status(400).json({ error: 'Missing path' });
    const result = saveFile(path, content);
    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }
    res.json({ success: true, diff: result.diff });
  });

  app.post('/api/file/preview', (req, res) => {
    const { path, content } = req.body as { path: string; content: string };
    if (!path) return res.status(400).json({ error: 'Missing path' });
    const diff = getFilePreview(path, content);
    res.json({ diff });
  });

  app.post('/api/chat', rateLimitRoute(chatLimiter, '/api/chat'), async (req, res) => {
    try {
      const result = await handleChat(req.body);
      res.json(result);
    } catch (err: unknown) {
      const e = err as Error;
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/chat/fix-error', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    handleErrorFix(req, (event: any) => res.write(event));
  });

  app.post('/api/git/generate-commit', generateCommitMessage);

  app.post('/api/transcribe', rateLimitRoute(transcribeLimiter, '/api/transcribe'), async (req, res) => {
    const result = await handleTranscribe(req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/chat/stream', rateLimitRoute(chatLimiter, '/api/chat/stream'), async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const writeEvent = (event: string) => {
      try { res.write(event); } catch { /* client disconnected */ }
    };

    await handleChatStream(req.body, writeEvent);
    res.end();
  });

  app.post('/api/chat/continue', rateLimitRoute(chatLimiter, '/api/chat/continue'), async (req, res) => {
    try {
      const { messages, toolCalls, toolResults } = req.body as { messages: { role: string; content: string }[]; toolCalls: { type: string; params: Record<string, string> }[]; toolResults: string[] };
      if (!messages || !toolCalls || !toolResults) {
        return res.status(400).json({ error: 'Missing messages, toolCalls, or toolResults' });
      }
      const result = await continueChat(messages, toolCalls, toolResults);
      res.json(result);
    } catch (err: unknown) {
      const e = err as Error;
      res.status(500).json({ error: e.message });
    }
  });

  // ── Agent Action Resolution ─────────────────────────
  app.post('/api/agent/resolve-action', async (req, res) => {
    try {
      const { actionId, approved } = req.body as { actionId: string; approved: boolean };
      if (!actionId || typeof approved !== 'boolean') {
        return res.status(400).json({ ok: false, error: 'Missing actionId or approved flag' });
      }

      const { resolvePendingAction } = await import('./action-resolver.js');
      const result = resolvePendingAction(actionId, approved);
      if (!result.ok) {
        return res.status(404).json({ ok: false, error: result.error });
      }

      res.json({ ok: true, actionId, approved, status: result.action?.status });
    } catch (err: unknown) {
      const e = err as Error;
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.get('/api/agent/pending-actions', async (_req, res) => {
    try {
      const { listPendingActions } = await import('./action-resolver.js');
      res.json({ ok: true, actions: listPendingActions() });
    } catch (err: unknown) {
      const e = err as Error;
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── Agent Tool Plan / Execute / Multi-step ─────────────────────
  app.post('/api/agent/plan-tools', async (req, res) => {
    try {
      const { handlePlanTools } = await import('./agent-api.js');
      const result = handlePlanTools(req.body);
      res.json({ ok: true, ...result });
    } catch (err: unknown) {
      const e = err as Error;
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  app.post('/api/agent/execute-tools', async (req, res) => {
    try {
      const { handleExecuteTools } = await import('./agent-api.js');
      const result = await handleExecuteTools(req.body);
      res.json({ ok: true, ...result });
    } catch (err: unknown) {
      const e = err as Error;
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  app.post('/api/agent/multi-step', async (req, res) => {
    try {
      const { handleMultiStep } = await import('./agent-api.js');
      const result = await handleMultiStep(req.body);
      res.json({ ok: true, ...result });
    } catch (err: unknown) {
      const e = err as Error;
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  // ── Workspace Management Endpoints ─────────────────
  app.get('/api/workspace/current', async (_req, res) => {
    try {
      const { getWorkspaceInfo } = await import('./workspace.js');
      res.json(getWorkspaceInfo());
    } catch (err: unknown) {
      const e = err as Error;
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.get('/api/workspace/select', async (_req, res) => {
    try {
      const { getWorkspaceInfo } = await import('./workspace.js');
      res.json(getWorkspaceInfo());
    } catch (err: unknown) {
      const e = err as Error;
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.post('/api/workspace/select', async (_req, res) => {
    try {
      const { pickFolderNative, setActiveWorkspaceRoot, getWorkspaceInfo } = await import('./workspace.js');
      const folder = await pickFolderNative();
      if (!folder) {
        return res.json({ cancelled: true, ...getWorkspaceInfo() });
      }
      const switchResult = setActiveWorkspaceRoot(folder);
      if (!switchResult.ok) {
        return res.status(400).json({ ok: false, error: switchResult.error });
      }
      res.json({ ok: true, changed: true, path: switchResult.path, name: switchResult.name });
    } catch (err: unknown) {
      const e = err as Error;
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.post('/api/workspace/pick-folder', async (_req, res) => {
    try {
      const { pickFolderNative, setActiveWorkspaceRoot, getWorkspaceInfo } = await import('./workspace.js');
      const folder = await pickFolderNative();
      if (!folder) {
        return res.json({ cancelled: true, ...getWorkspaceInfo() });
      }
      const switchResult = setActiveWorkspaceRoot(folder);
      if (!switchResult.ok) {
        return res.status(400).json({ ok: false, error: switchResult.error });
      }
      res.json({ ok: true, changed: true, path: switchResult.path, name: switchResult.name });
    } catch (err: unknown) {
      const e = err as Error;
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.post('/api/workspace/set-folder', async (req, res) => {
    try {
      const { path } = req.body as { path: string };
      if (!path) return res.status(400).json({ ok: false, error: 'Missing path parameter' });
      const { setActiveWorkspaceRoot } = await import('./workspace.js');
      const switchResult = setActiveWorkspaceRoot(path);
      if (!switchResult.ok) {
        return res.status(400).json({ ok: false, error: switchResult.error });
      }
      res.json(switchResult);
    } catch (err: unknown) {
      const e = err as Error;
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── Desktop Executable Endpoints ────────────────────
  app.get('/api/desktop/status', async (_req, res) => {
    try {
      const { getDesktopBinaryInfo } = await import('./desktop.js');
      const info = getDesktopBinaryInfo();
      if (!info.ready) {
        return res.status(404).json(info);
      }
      res.json(info);
    } catch (err: unknown) {
      const e = err as Error;
      res.status(500).json({ ready: false, error: e.message });
    }
  });

  app.get('/api/desktop/download', async (_req, res) => {
    try {
      const { getDesktopBinaryPath } = await import('./desktop.js');
      const exePath = getDesktopBinaryPath();
      if (!exePath) {
        return res.status(404).json({ error: 'HYSA.exe not found on server disk.' });
      }
      res.download(exePath, 'HYSA.exe', (err) => {
        if (err && !res.headersSent) {
          res.status(500).json({ error: 'Failed to stream desktop executable' });
        }
      });
    } catch (err: unknown) {
      const e = err as Error;
      if (!res.headersSent) {
        res.status(500).json({ error: e.message });
      }
    }
  });

  app.post('/api/run', createEndpointBlocker({ envVar: 'HYSA_ENABLE_DANGEROUS_WEB_ACTIONS', label: 'dangerous' }), async (req, res) => {
    const { command } = req.body as { command: string };
    if (!command) return res.status(400).json({ error: 'Missing command' });
    try {
      const { getActiveWorkspaceRoot } = await import('./workspace.js');
      // Route through the same classifier/approval pipeline as the run_command tool.
      const toolResult = await runCommandTool.run(
        { command },
        { cwd: getActiveWorkspaceRoot(), approved: true, source: 'web' },
      );
      if (!toolResult.ok) {
        return res.status(403).json({ stdout: '', stderr: toolResult.error || 'Command blocked', error: toolResult.error || 'Command blocked' });
      }
      const output = toolResult.output as { stdout?: string; stderr?: string } | undefined;
      res.json({ stdout: (output?.stdout || '').trim(), stderr: (output?.stderr || '').trim() });
    } catch {
      res.status(500).json({ stdout: '', stderr: 'Command failed', error: 'Command failed' });
    }
  });

  app.get('/api/yolo', createEndpointBlocker({ envVar: 'HYSA_ENABLE_DANGEROUS_WEB_ACTIONS', label: 'dangerous' }), (_req, res) => {
    res.json(getYoloStatus());
  });

  app.post('/api/yolo', createEndpointBlocker({ envVar: 'HYSA_ENABLE_DANGEROUS_WEB_ACTIONS', label: 'dangerous' }), (req, res) => {
    const { enabled } = req.body as { enabled: boolean };
    res.json(setYoloStatus(enabled));
  });

  // Image generation goes through 9Router only. One image at a time: the
  // upstream call can take tens of seconds and a local machine must not be
  // exhausted by parallel generations.
  let imageInFlight = false;
  app.get('/api/image/status', async (_req, res) => {
    try {
      const status = await getImageStatus();
      res.json({ available: status.available, reason: status.reason, model: status.model });
    } catch {
      res.json({ available: false, reason: 'حالة الصور غير متاحة الآن.' });
    }
  });

  app.post('/api/image/generate', rateLimitRoute(imageLimiter, '/api/image/generate'), async (req, res) => {
    if (imageInFlight) {
      return res.status(429).json({ ok: false, error: 'IMAGE_BUSY', message: 'صورة واحدة في كل مرة. انتظر قليلًا.' });
    }
    const { prompt } = req.body as { prompt: string };
    if (!prompt) return res.status(400).json({ ok: false, error: 'الطلب فارغ. اكتب وصف الصورة.' });
    imageInFlight = true;
    try {
      const result = await generateImage(prompt);
      const status = result.imageUrl ? 200 : result.code === 'IMAGE_RATE_LIMITED' ? 429 : 503;
      res.status(status).json(result);
    } catch {
      res.status(500).json({ ok: false, error: 'تعذّر إنشاء الصورة الآن. جرّب مرة أخرى.' });
    } finally {
      imageInFlight = false;
    }
  });

  app.get('/api/debug/image', createEndpointBlocker({ envVar: 'HYSA_ENABLE_DEBUG_API', label: 'debug' }), async (_req, res) => {
    const status = await getImageStatus();
    res.json({ ok: status.available, backend: '9Router', available: status.available, model: status.model, reason: status.reason });
  });

  app.get('/api/debug/search', createEndpointBlocker({ envVar: 'HYSA_ENABLE_DEBUG_API', label: 'debug' }), async (req, res) => {
    try {
      const q = (req.query.q as string) || 'test';
      const diag = getSearchDiagnostics();
      const results = await searchWeb(q, { maxResults: 5 });
      res.json({ ok: true, query: q, provider: diag.provider, hasTavilyKey: diag.hasTavilyKey, isReliable: diag.isReliable, resultCount: results.length, results: results.map(r => ({ title: r.title, url: r.url, snippet: r.snippet?.slice(0, 200) })) });
    } catch (err) {
      res.status(500).json({ ok: false, error: (err as Error).message });
    }
  });

  app.get('/api/fallback', (_req, res) => {
    res.json(getFallbackStatus());
  });

  // Catch-all for unmatched /api/* routes — return JSON, never HTML
  app.use('/api', (req, res) => {
    res.status(404).json({
      ok: false,
      error: 'API route not found',
      method: req.method,
      path: req.originalUrl,
    });
  });

  // Serve static frontend
  // __dirname depends on context:
  //   - pkg CJS bundle (dist/bundle.cjs): __dirname = snapshot root/dist/
  //   - plain Node.js: __dirname = src/web/
  //   - fallback: process.cwd()
  let webDist = join(_dirname, '..', 'web', 'dist');    // from dist/
  if (!existsSync(webDist)) {
    webDist = join(_dirname, '..', '..', 'web', 'dist'); // from src/web/
  }
  if (!existsSync(webDist)) {
    webDist = join(_dirname, 'web', 'dist');             // from project root
  }
  if (existsSync(webDist)) {
    app.use(express.static(webDist));
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api/')) {
        res.sendFile(join(webDist, 'index.html'));
      } else {
        next();
      }
    });
  } else {
    app.get('/', (_req, res) => {
      res.send('HYSA Web UI not built. Run: cd web && npm install && npm run build');
    });
  }

  // Catch-all for non-API GET routes — serve error.html if available
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api/')) {
      const errorPage = join(process.cwd(), 'web', 'public', 'error.html');
      if (existsSync(errorPage)) {
        res.status(503).sendFile(errorPage);
      } else {
        res.status(503).type('html').send('<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>HYSA Offline</title><style>body{background:#0d0d10;color:#e4e4e8;display:flex;align-items:center;justify-content:center;min-height:100vh;font-family:sans-serif}.c{text-align:center}.t{color:#8a8f98;font-size:14px}.m{color:#555;font-size:12px;margin-top:8px}</style></head><body><div class="c"><div class="t">HYSA System Updating</div><div class="m">Please retry in 30 seconds.</div></div></body></html>');
      }
    } else {
      next();
    }
  });

  // Centralised error handler: always JSON, never an HTML stack trace.
  app.use((err: any, req: any, res: any, next: any) => {
    if (res.headersSent) return next(err);

    if (err?.type === 'entity.too.large' || err?.status === 413) {
      res.status(413).json({
        ok: false,
        error: 'PAYLOAD_TOO_LARGE',
        message: 'Request body exceeds the allowed size for this endpoint.',
      });
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({
        ok: false,
        error: 'INVALID_JSON',
        message: 'Request body is not valid JSON.',
      });
      return;
    }

    const status = Number(err?.status || err?.statusCode) || 500;
    if (status >= 500) {
      console.error(`[web] ${req?.method} ${req?.originalUrl} failed:`, err?.message || err);
      res.status(500).json({
        ok: false,
        error: 'INTERNAL_ERROR',
        message: 'Internal server error.',
      });
      return;
    }

    res.status(status).json({
      ok: false,
      error: 'REQUEST_ERROR',
      message: typeof err?.message === 'string' ? err.message : 'Request failed.',
    });
  });

  return new Promise<void>((resolveStart, reject) => {
    const listenHost = resolveListenHost(host);
    const server = listenHost
      ? app.listen(port, listenHost, () => {
          console.log(`\n  [HYSA Web] Frontend served on http://${listenHost}:${port}`);
          console.log(`  [HYSA Web] API server listening on port ${port}`);
          console.log(`  [HYSA Web] API routes registered:`);
          const apiRoutes = ['/api/status', '/api/config', '/api/preferences/:userId', '/api/project/tree', '/api/file', '/api/file/save', '/api/file/preview', '/api/chat', '/api/chat/stream', '/api/chat/continue', '/api/agent/resolve-action', '/api/agent/pending-actions', '/api/run', '/api/yolo', '/api/image/generate', '/api/image/status', '/api/debug/image', '/api/debug/search', '/api/fallback', '/api/download/exe'];
          for (const r of apiRoutes) console.log(`    · ${r}`);
          console.log(`  [HYSA Web] JSON 404 catch-all active for unmatched /api/*`);
          resolveStart();
        })
      : app.listen(port, () => {
          console.log(`\n  [HYSA Web] Frontend served on http://localhost:${port}`);
          console.log(`  [HYSA Web] API server listening on port ${port}`);
          console.log(`  [HYSA Web] API routes registered:`);
          const apiRoutes = ['/api/status', '/api/config', '/api/preferences/:userId', '/api/project/tree', '/api/file', '/api/file/save', '/api/file/preview', '/api/chat', '/api/chat/stream', '/api/chat/continue', '/api/agent/resolve-action', '/api/agent/pending-actions', '/api/run', '/api/yolo', '/api/image/generate', '/api/image/status', '/api/debug/image', '/api/debug/search', '/api/fallback', '/api/download/exe'];
          for (const r of apiRoutes) console.log(`    · ${r}`);
          console.log(`  [HYSA Web] JSON 404 catch-all active for unmatched /api/*`);
          resolveStart();
        });
    _serverRef = server;
    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        reject(new Error(`Port ${port} is already in use. Try a different port or close the other process.`));
      } else {
        reject(err);
      }
    });
  });
}

export async function startWebServerWithWatchdog(port = 8787, host?: string): Promise<void> {
  console.log(`[HYSA v${HYSA_VERSION}] | [ServerWatchdog] High-Availability Mode Active`);
  await startServerWithWatchdog(
    () => startWebServer(port, host),
    {
      onRestart: (count) => {
        if (count % 10 === 0) {
          console.warn(`[ServerWatchdog] ${count} restarts so far — check for persistent errors.`);
        }
      },
    }
  );
}


