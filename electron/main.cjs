const { app, BrowserWindow, dialog, shell, ipcMain } = require('electron');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { pathToFileURL } = require('node:url');

// Global error handlers to prevent silent crashes
process.on('uncaughtException', (err) => {
  console.error('[HYSA Desktop Fatal Error]', err);
  try {
    dialog.showErrorBox('HYSA Startup Error', String(err?.stack || err?.message || err));
  } catch {}
});

process.on('unhandledRejection', (reason) => {
  console.error('[HYSA Desktop Unhandled Rejection]', reason);
  try {
    dialog.showErrorBox('HYSA Unhandled Rejection', String(reason?.stack || reason));
  } catch {}
});

const DEFAULT_PORT = parseInt(process.env.PORT || '8787', 10);
const HOST = process.env.HYSA_BIND_HOST || '127.0.0.1';
const SERVER_TIMEOUT_MS = 15000;

let mainWindow = null;
let activePort = DEFAULT_PORT;

function isPortAvailable(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.once('close', () => resolve(true)).close();
    });
    server.listen(port, host);
  });
}

async function findAvailablePort(startPort, host = '127.0.0.1') {
  let p = startPort;
  while (p < startPort + 50) {
    if (await isPortAvailable(p, host)) return p;
    p++;
  }
  return startPort;
}

async function isBackendAlive(port, host) {
  return new Promise((res) => {
    const req = http.get({ host, port, path: '/api/health', timeout: 1500 }, (r) => {
      res(r.statusCode === 200);
    });
    req.on('error', () => res(false));
    req.on('timeout', () => { req.destroy(); res(false); });
  });
}

async function startBackend() {
  // 1. If backend is already responsive on DEFAULT_PORT, attach to it
  const defaultAlive = await isBackendAlive(DEFAULT_PORT, HOST);
  if (defaultAlive) {
    console.log(`[HYSA Desktop] Attached to existing backend on http://${HOST}:${DEFAULT_PORT}`);
    activePort = DEFAULT_PORT;
    return;
  }

  // 2. Check if DEFAULT_PORT is available to bind; otherwise find next open port
  const portFree = await isPortAvailable(DEFAULT_PORT, HOST);
  if (portFree) {
    activePort = DEFAULT_PORT;
  } else {
    activePort = await findAvailablePort(DEFAULT_PORT + 1, HOST);
    console.log(`[HYSA Desktop] Port ${DEFAULT_PORT} occupied; selecting fallback port ${activePort}`);
  }

  // 3. Initiate Express server
  try {
    const serverPath = path.resolve(__dirname, '..', 'dist', 'web', 'server.js');
    const fileUrl = pathToFileURL(serverPath).href;
    const serverModule = await import(fileUrl);
    if (serverModule && typeof serverModule.startWebServer === 'function') {
      await serverModule.startWebServer(activePort, HOST);
      console.log(`[HYSA Desktop] Express backend initiated on http://${HOST}:${activePort}`);
    }
  } catch (err) {
    console.warn(`[HYSA Desktop] Internal server launch notice: ${err.message}`);
  }

  // 4. Poll for readiness
  const start = Date.now();
  while (Date.now() - start < SERVER_TIMEOUT_MS) {
    const ready = await isBackendAlive(activePort, HOST);
    if (ready) return;
    await new Promise(r => setTimeout(r, 300));
  }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'HYSA — Autonomous Intelligence',
    backgroundColor: '#131314',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  const targetUrl = `http://${HOST}:${activePort}/#/chat`;
  mainWindow.loadURL(targetUrl);

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isVisible()) {
      mainWindow.show();
    }
  });

  // Safety fallback: guarantee window shows within 2.5s even if ready-to-show is delayed
  setTimeout(() => {
    if (mainWindow && !mainWindow.isVisible()) {
      console.log('[HYSA Desktop] Safety fallback showing window');
      mainWindow.show();
    }
  }, 2500);

  // Load failure recovery
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`[HYSA Desktop] Load failure for ${validatedURL}: ${errorDescription} (${errorCode})`);
    if (mainWindow && !mainWindow.isVisible()) {
      mainWindow.show();
    }
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(targetUrl);
      }
    }, 1200);
  });

  // Open external links in default OS browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http:') || url.startsWith('https:')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Native "Open Folder" picker surfaced to the renderer via preload.cjs.
// Replaces the slow PowerShell FolderBrowserDialog fallback when running
// inside the packaged Electron app.
ipcMain.handle('dialog:open-directory', async () => {
  try {
    const options = {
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
  await startBackend();
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
