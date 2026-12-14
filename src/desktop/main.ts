import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { startWebServer } from '../web/server.js';

const PORT = parseInt(process.env.PORT || '10000', 10);
const HOST = process.env.HYSA_BIND_HOST || '127.0.0.1';
const SERVER_TIMEOUT_MS = 15000;
const REMOTE_URL = process.env.HYSA_REMOTE_URL || '';
const IS_REMOTE_CLIENT = !!REMOTE_URL;
const UPDATE_CHECK_URL = process.env.HYSA_UPDATE_URL || 'http://localhost:10000/api/version';
const __dirname = dirname(fileURLToPath(import.meta.url));

function preloadPath(): string {
  return resolve(__dirname, '..', '..', 'electron', 'preload.cjs');
}

let mainWindow: BrowserWindow | null = null;
let updateDownloaded = false;

async function checkForUpdates(): Promise<void> {
  // Auto-updater checks disabled to prevent version mismatch popups
  return;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: preloadPath(),
    },
  });

  const targetUrl = REMOTE_URL || `http://${HOST}:${PORT}#/chat`;
  mainWindow.loadURL(targetUrl);

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function waitForServer(port: number, host: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: Error | undefined;
  while (Date.now() < deadline) {
    try {
      await startWebServer(port, host);
      return;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (lastError.message.includes('already in use')) throw lastError;
      await new Promise(r => setTimeout(r, 500));
    }
  }
  throw lastError || new Error(`Server did not start within ${timeoutMs}ms`);
}

// Native "Open Folder" picker surfaced to the renderer via preload.cjs.
ipcMain.handle('dialog:open-directory', async () => {
  try {
    const options: Electron.OpenDialogOptions = {
      title: 'Select HYSA Workspace Folder',
      properties: ['openDirectory', 'createDirectory'],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  } catch (err) {
    console.error('[HYSA Desktop] Folder dialog failed:', err);
    return null;
  }
});

app.whenReady().then(async () => {
  if (IS_REMOTE_CLIENT) {
    console.log(`  [HYSA Desktop] Remote client mode — connecting to ${REMOTE_URL}`);
    createWindow();
    console.log(`  [HYSA Desktop] Electron window opened (remote backend)`);
    return;
  }

  const loadingWindow = new BrowserWindow({
    width: 400,
    height: 200,
    autoHideMenuBar: true,
    frame: false,
    show: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  loadingWindow.loadURL(`data:text/html,
    <html><body style="display:flex;align-items:center;justify-content:center;
    font-family:sans-serif;background:#0f172a;color:#fff;margin:0;height:100%;">
    <div style="
    position: absolute; top: 0; left: 0; right: 0; bottom: 0;
    background-image: linear-gradient(rgba(99, 102, 241, 0.08) 1px, transparent 1px), linear-gradient(90deg, rgba(99, 102, 241, 0.08) 1px, transparent 1px);
    background-size: 20px 20px;
    z-index: 1; pointer-events: none;
  "></div>
  <div style="
    text-align:center;
    background: rgba(30, 41, 59, 0.85);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border: 1px solid rgba(255,255,255,0.1);
    padding: 30px;
    border-radius: 16px;
    box-shadow: 0 4px 30px rgba(0,0,0,0.5);
    z-index: 2;
  ">
      <h2 style="margin:0 0 8px;color:#fff">HYSA NEURAL CORE</h2>
      <p style="margin:0;font-size:13px">Initiating Neural Link...…</p>
    </div></body></html>`);

  try {
    await waitForServer(PORT, HOST, SERVER_TIMEOUT_MS);
    console.log(`  [HYSA Desktop] Express server ready on ${HOST}:${PORT}`);
    if (!loadingWindow.isDestroyed()) loadingWindow.close();
    createWindow();
    console.log(`  [HYSA Desktop] Electron window opened`);
  } catch (err) {
    console.error('[HYSA Desktop] Failed to start:', err);
    if (!loadingWindow.isDestroyed()) {
      loadingWindow.loadURL(`data:text/html,
        <html><body style="display:flex;align-items:center;justify-content:center;
        font-family:sans-serif;background:#1e1e1e;color:#f55;margin:0;height:100%">
        <div style="text-align:center">
          <h2 style="margin:0 0 8px;color:#f55">Startup Failed</h2>
          <p style="margin:0;font-size:13px">${String(err).slice(0, 120)}</p>
        </div></body></html>`);
      setTimeout(() => app.quit(), 3000);
    } else {
      app.quit();
    }
  }
});

app.on('window-all-closed', () => {
  if (!IS_REMOTE_CLIENT) {
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});
