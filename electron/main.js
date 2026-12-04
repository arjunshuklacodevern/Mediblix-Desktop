/**
 * Mediblix Desktop — Electron Main Process
 *
 * Manages application lifecycle, creates windows for both portals,
 * and provides a secure IPC bridge to the renderer processes.
 */

const { app, BrowserWindow, ipcMain, Menu, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const url = require('url');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

const {
  DEFAULT_PORT,
  startBackend: supervisorStartBackend,
  stopBackend: supervisorStopBackend,
  checkBackendHealth,
  resolveNodeRuntime,
  isSpawnedByElectron,
  getBackendChild
} = require('./backend-supervisor');
// Packaged apps ship `database/` outside app.asar (it is an extra resource).
const dbPaths = app.isPackaged
  ? require(path.join(process.resourcesPath, 'database', 'paths.js'))
  : require('../database/paths');
const { getCanonicalDbPath, getInitialCredentialsPath } = dbPaths;
const dbCredentials = app.isPackaged
  ? require(path.join(process.resourcesPath, 'database', 'credentials.js'))
  : require('../database/credentials');
const { getManagerCredentialsPath, readProtectedCredentials } = dbCredentials;
const { createLocalAISupervisor } = require('./local-ai-supervisor');
const { createAIControlServer } = require('./ai-control-server');
const { getHardwareProfile } = require('./hardware-profile');
const { resolveTier } = require('./ai-catalog');
const {
  parseCredentials,
  shouldNotify,
  archiveCredentialsFile
} = require('./first-run-notice');
const { openSafeExternalUrl } = require('./external-url');

// Device authentication and enrollment service
const deviceAuthModule = app.isPackaged
  ? require(path.join(process.resourcesPath, 'electron', 'sync', 'deviceAuth.js'))
  : require('./sync/deviceAuth');
const {
  saveDeviceCredentials,
  loadDeviceCredentials,
  exchangeDeviceToken,
  getCredentialsFilePath,
  _getMemoryCache
} = deviceAuthModule;

// ─── Environment ──────────────────────────────────────────────────────────────
const IS_DEV = !app.isPackaged && !process.argv.includes('--production');
const FRONTEND_DEV_URL = 'http://localhost:5173';
const ADMIN_DEV_URL    = 'http://localhost:5174';

// ─── Canonical Database Path (%APPDATA%/Mediblix/mediblix.db) ─────────────────
const DB_PATH = getCanonicalDbPath();

let isQuitting = false;
let localAI = null;
let aiControl = null;

// ─── Backend Process Management ─────────────────────────────────────────────
async function startBackend(extraEnv = {}) {
  const backendScript = app.isPackaged
    ? path.join(process.resourcesPath, 'backend', 'index.js')
    : path.join(__dirname, '..', 'backend', 'index.js');

  const backendCwd = app.isPackaged
    ? path.join(process.resourcesPath, 'backend')
    : path.join(__dirname, '..', 'backend');

  // Packaged builds run the backend on Electron's embedded Node when no
  // separate node binary is bundled, so no system Node.js is required.
  const nodeRuntime = resolveNodeRuntime(app.isPackaged ? process.resourcesPath : null);

  return supervisorStartBackend({
    port: Number(process.env.PORT) || DEFAULT_PORT,
    backendScript,
    backendCwd,
    nodeBin: nodeRuntime.bin,
    nodeEnv: nodeRuntime.env,
    isDev: IS_DEV,
    env: extraEnv
  });
}

function stopBackend(timeoutMs) {
  return supervisorStopBackend(timeoutMs);
}

// Paths to built frontend assets
const FRONTEND_DIST = IS_DEV
  ? null
  : path.join(
      app.isPackaged ? process.resourcesPath : __dirname,
      app.isPackaged ? 'frontend-dist' : '../frontend/dist'
    );

// ─── Window references ──────────────────────────────────────────────────────
let pharmacyWindow = null; // Pharmacy Desktop portal (Primary)

// ─── Shared window options ──────────────────────────────────────────────────
const COMMON_WEB_PREFS = {
  preload: path.join(__dirname, 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
};

// ─── Pharmacy Application Window (Direct Launch) ────────────────────────────
function createPharmacyWindow() {
  if (pharmacyWindow) {
    pharmacyWindow.focus();
    return;
  }

  pharmacyWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'Mediblix — Pharmacy Management',
    icon: getIconPath(),
    webPreferences: COMMON_WEB_PREFS,
    show: false,
  });

  pharmacyWindow.once('ready-to-show', () => {
    pharmacyWindow.show();
  });

  pharmacyWindow.on('closed', () => {
    pharmacyWindow = null;
  });

  pharmacyWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.error(`[Electron] webContents failed to load (${errorCode}): ${errorDescription} [${validatedURL}]`);
  });

  pharmacyWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('[Electron] Render process gone:', details);
  });

  if (IS_DEV) {
    pharmacyWindow.loadURL(FRONTEND_DEV_URL).catch((err) => {
      console.error('[Electron] Failed to load frontend dev URL:', err.message);
    });
    pharmacyWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    pharmacyWindow.loadFile(path.join(FRONTEND_DIST, 'index.html')).catch((err) => {
      console.error('[Electron] Failed to load index.html:', err.message);
    });
  }
}

// ─── Helper: get icon path ─────────────────────────────────────────────────
function getIconPath() {
  const icoPath = path.join(__dirname, '..', 'build', 'icon.ico');
  const pngPath = path.join(__dirname, 'Mediblix-logo.png');
  const fallbackPng = path.join(__dirname, '..', 'frontend', 'public', 'Mediblix-logo.png');
  try {
    require('fs').accessSync(icoPath);
    return icoPath;
  } catch {
    try {
      require('fs').accessSync(pngPath);
      return pngPath;
    } catch {
      return fallbackPng;
    }
  }
}

// ─── Application menu ──────────────────────────────────────────────────────
function createAppMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'New Pharmacy Window',
          click: () => createPharmacyWindow(),
        },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About Mediblix',
          click: () => {
            dialog.showMessageBox({
              type: 'info',
              title: 'About Mediblix',
              message: 'Mediblix Desktop v1.0.0',
              detail: 'Pharmacy Management System\n© 2026 Mediblix',
            });
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ─── IPC Handlers ───────────────────────────────────────────────────────────
function setupIPC() {
  // Pharmacy launch
  ipcMain.on('portal:open-pharmacy', () => {
    createPharmacyWindow();
  });

  // App info
  ipcMain.handle('app:get-info', () => ({
    version: app.getVersion(),
    name: app.getName(),
    userData: app.getPath('userData'),
    dbPath: DB_PATH,
    isDev: IS_DEV,
  }));

  // Database path (for future SQLite integration)
  ipcMain.handle('db:get-path', () => DB_PATH);

  // Local AI runtime health (read-only; no shell access is exposed)
  ipcMain.handle('localai:status', async () => {
    if (!localAI) return { available: false, reason: 'not-initialized' };
    return localAI.status({ probeNow: true });
  });

  ipcMain.handle('localai:ensure', async (_event, kind = 'text') => {
    if (!localAI) return { ok: false, reason: 'not-initialized' };
    return localAI.ensureModel(kind === 'vision' ? 'vision' : 'text');
  });

  ipcMain.handle('localai:unload', async (_event, kind = 'vision') => {
    if (!localAI) return { unloaded: false, reason: 'not-initialized' };
    return localAI.unloadModel(kind === 'vision' ? 'vision' : 'text');
  });

  ipcMain.handle('localai:stop', async () => {
    if (!localAI) return { stopped: false, reason: 'not-initialized' };
    return localAI.stopAll();
  });

  // Open external links (strict http:/https: protocol allowlist)
  ipcMain.on('shell:open-external', (_event, url) => {
    openSafeExternalUrl(url, (safeUrl) => shell.openExternal(safeUrl));
  });

  // Device enrollment status
  ipcMain.handle('device:get-status', async () => {
    try {
      const creds = loadDeviceCredentials();
      const isLocallyEnrolled = Boolean(creds && creds.deviceId && creds.enrollmentKey);

      // Check if memory token cache holds a valid, unexpired live cloud token
      const memCache = typeof _getMemoryCache === 'function' ? _getMemoryCache() : null;
      const isCloudAuthenticated = Boolean(
        memCache &&
        memCache.token &&
        memCache.expiresAt &&
        new Date(memCache.expiresAt) > new Date()
      );

      return {
        isEnrolled: isLocallyEnrolled,
        isCloudAuthenticated,
        deviceId: creds?.deviceId || null,
        source: creds?.source || 'none'
      };
    } catch (err) {
      return {
        isEnrolled: false,
        isCloudAuthenticated: false,
        deviceId: null,
        error: err.message
      };
    }
  });

  // Device activation / pairing
  ipcMain.handle('device:activate', async (_event, params = {}) => {
    const deviceId = typeof params.deviceId === 'string' ? params.deviceId.trim() : '';
    const enrollmentKey = typeof params.enrollmentKey === 'string' ? params.enrollmentKey.trim() : '';

    if (!deviceId) {
      return { success: false, error: 'Device ID is required.' };
    }
    if (!enrollmentKey) {
      return { success: false, error: 'Enrollment Key is required.' };
    }

    if (!/^MDEV-[A-F0-9]{12}$/i.test(deviceId)) {
      return { success: false, error: 'Invalid Device ID format. Expected format: MDEV-XXXXXXXXXXXX' };
    }
    if (!/^mbx_sec_[a-f0-9]{64}$/i.test(enrollmentKey)) {
      return { success: false, error: 'Invalid Enrollment Key format. Expected format: mbx_sec_...' };
    }

    const credPath = getCredentialsFilePath();
    const preExistingCredsExisted = fs.existsSync(credPath);
    let newlyCreatedFile = false;

    try {
      if (!preExistingCredsExisted) {
        newlyCreatedFile = true;
      }

      // 1. Securely store credentials using DPAPI and Windows SID ACLs
      saveDeviceCredentials(deviceId, enrollmentKey);

      // 2. Perform live authentication exchange with Cloud Backend (POST /api/sync/auth/token)
      // Validates organization and active subscription status; caches token in memory
      const tokenResult = await exchangeDeviceToken({
        credentials: {
          deviceId,
          enrollmentKey
        }
      });

      return {
        success: true,
        deviceId,
        organizationId: tokenResult.organizationId || null,
        message: 'Device successfully activated and paired with Cloud organization.'
      };
    } catch (err) {
      // Mandatory Correction 1: Only clean up a credential file newly created by that exact attempt.
      // Never delete or overwrite existing device credentials when an activation attempt fails.
      if (newlyCreatedFile && fs.existsSync(credPath)) {
        try {
          fs.unlinkSync(credPath);
        } catch (_) {}
      }

      return {
        success: false,
        error: err.message || 'Device activation failed. Please verify credentials and connectivity.',
        code: err.code || 'ACTIVATION_FAILED'
      };
    }
  });
}

let firstRunNoticeHandled = false;

/**
 * Shows the initial-administrator credentials exactly once, and only when the
 * running backend process actually provisioned the superadmin.
 *
 * Ordinary launches, backend restarts, health polling and dialog dismissal can
 * never replay it: the provisioning flag is per-backend-process, an in-memory
 * guard covers the current app run, and the file is archived after display.
 */
async function notifyFirstRunCredentials() {
  try {
    if (firstRunNoticeHandled) return;

    const health = await checkBackendHealth(Number(process.env.PORT) || DEFAULT_PORT, null);
    if (!health.isHealthy || !health.provisionedAdmin) return;

    let credentials = null;
    let credPath = null;

    // 1. Retrieve through DPAPI from protected manager credentials file
    const managerCredPath = getManagerCredentialsPath();
    if (fs.existsSync(managerCredPath)) {
      try {
        const pkg = readProtectedCredentials(managerCredPath);
        if (pkg && pkg.email && pkg.password) {
          credentials = { email: pkg.email, password: pkg.password };
          credPath = managerCredPath;
        }
      } catch (dpapiErr) {
        console.error('[Electron] Failed to read protected manager credentials via DPAPI:', dpapiErr.message);
      }
    }

    // 2. Legacy plaintext fallback if present from prior versions
    if (!credentials) {
      const legacyCredPath = getInitialCredentialsPath();
      if (fs.existsSync(legacyCredPath)) {
        credentials = parseCredentials(fs.readFileSync(legacyCredPath, 'utf8'));
        credPath = legacyCredPath;
      }
    }

    if (!shouldNotify({ provisionedAdmin: true, credentials, alreadyHandled: firstRunNoticeHandled })) {
      return;
    }

    // Display initial Pharmacy Manager credentials strictly through native modal dialog
    dialog.showMessageBoxSync({
      type: 'info',
      title: 'Mediblix Desktop — Pharmacy Manager Account',
      message: 'Initial Pharmacy Manager Account Provisioned',
      detail: [
        'A secure Pharmacy Manager account has been provisioned on this device:\n',
        `Email:    ${credentials.email}`,
        `Password: ${credentials.password}\n`,
        'Please log in and update your password immediately.',
        'Business and AI operations will remain locked until your password is changed.'
      ].join('\n'),
      buttons: ['I Have Copied These Credentials']
    });

    // Mark handled to prevent any replay
    firstRunNoticeHandled = true;

    // Archive legacy plaintext file if one was used
    if (credPath && credPath.endsWith('.txt')) {
      const archive = archiveCredentialsFile(credPath);
      if (archive.archived) {
        console.log('[Electron] Legacy first-run credentials archived:', archive.path);
      }
    }
  } catch (err) {
    console.error('[Electron] Credential notification error:', err.message);
  }
}

// ─── App lifecycle ──────────────────────────────────────────────────────────
app.whenReady().then(async () => {
  createAppMenu();
  setupIPC();

  try {
    // The local AI runtime is created before the backend, because the backend
    // needs its control channel to load models on demand. Nothing here blocks
    // the UI: no model is started until a feature actually needs one.
    const catalog = require('./ai-model-catalog.json');
    const hardware = getHardwareProfile({
      requestedTier: process.env.MEDIBLIX_AI_TIER || null,
      availableTiers: Object.keys(catalog.tiers || {}),
    });
    const activeTier = resolveTier(catalog, hardware.tier);

    localAI = createLocalAISupervisor({
      catalog,
      appDataDir: app.getPath('userData'),
      resourcesPath: app.isPackaged ? process.resourcesPath : null,
      devRoot: app.isPackaged ? null : path.join(__dirname, '..'),
      env: { ...process.env },
      hardware,
      tier: activeTier.id,
    });

    // One line of startup evidence that the packaged runtime and the models in
    // user data are both visible, without spawning a model.
    localAI
      .status()
      .then((aiStatus) => {
        console.log(
          `[Electron] Local AI: runtime=${
            aiStatus.runtime.installed ? aiStatus.runtime.path : "MISSING"
          } models=${aiStatus.modelDir} ready(chat=${aiStatus.ready.chat}, vision=${aiStatus.ready.vision}) tier=${aiStatus.tier?.id}`
        );
      })
      .catch((error) => console.warn(`[Electron] Local AI status failed: ${error.message}`));

    aiControl = createAIControlServer({ supervisor: localAI });
    const control = await aiControl.listen();

    console.log(
      `[Electron] Hardware: ${hardware.cpuCount} cores, ${hardware.totalMemGb} GB RAM, ${hardware.platformKey} — AI tier "${activeTier.id}"`
    );
    for (const warning of hardware.warnings || []) {
      console.warn(`[Electron] ${warning}`);
    }

    await startBackend({
      MEDIBLIX_AI_CONTROL_URL: control.url,
      MEDIBLIX_AI_CONTROL_TOKEN: control.token,
      MEDIBLIX_MODEL_DIR: localAI.modelDir,
      MEDIBLIX_MODEL_CATALOG: path.join(__dirname, 'ai-model-catalog.json'),
      MEDIBLIX_AI_TIER: activeTier.id || '',
      MEDIBLIX_AI_HARDWARE: JSON.stringify(hardware),
    });

    localAI
      .status()
      .then((status) => {
        const ready = status.ready || {};
        console.log(
          `[Electron] Local AI models: chat=${Boolean(ready.chat)} document=${Boolean(ready.document)} vision=${Boolean(ready.vision)} setupRequired=${Boolean(status.setupRequired)}`
        );
      })
      .catch((error) => console.warn('[Electron] Local AI status error:', error.message));

    await notifyFirstRunCredentials();

    // Register 2:00 AM nightly sync task in Windows Task Scheduler
    try {
      const { registerDailySyncTask } = require('./sync/scheduler');
      registerDailySyncTask();
    } catch (_) {}

    // Trigger non-blocking opportunistic sync in background if online
    if (app.isPackaged || process.env.MEDIBLIX_ENABLE_STARTUP_SYNC) {
      setTimeout(() => {
        try {
          const { run: runSync } = require('./sync/syncRunner');
          runSync().catch(e => console.log('[Electron] Startup sync non-blocking notice:', e.message));
        } catch (_) {}
      }, 5000);
    }

    createPharmacyWindow();
  } catch (err) {
    console.error('[Electron] Fatal startup error:', err);
    try {
      await stopBackend(SHUTDOWN_TIMEOUT_MS);
    } catch {}
    dialog.showErrorBox(
      'Mediblix Startup Failed',
      `${err.message || err}\n\nThe application will now close.`
    );
    app.quit();
    return;
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createPharmacyWindow();
    }
  });
});

app.on('window-all-closed', async () => {
  if (localAI) {
    try {
      await localAI.stopAll();
    } catch {}
  }
  if (aiControl) {
    try {
      await aiControl.close();
    } catch {}
  }
  await stopBackend();
  app.quit();
});

app.on('before-quit', async (e) => {
  if (isQuitting) return;

  const ownsBackend = Boolean(getBackendChild() && isSpawnedByElectron());
  const ownsLocalAI = Boolean(
    localAI && Object.values(localAI.getOwnership()).some((slot) => slot.startedByUs)
  );

  if (!ownsBackend && !ownsLocalAI) return;

  e.preventDefault();
  isQuitting = true;
  console.log('[Electron] before-quit: releasing owned services...');

  // Only stop the local AI runtimes this application started.
  if (ownsLocalAI) {
    try {
      await localAI.stopAll();
    } catch (error) {
      console.warn('[Electron] Local AI shutdown error:', error.message);
    }
  }

  if (aiControl) {
    try {
      await aiControl.close();
    } catch (error) {
      console.warn('[Electron] Local AI control shutdown error:', error.message);
    }
  }

  await stopBackend();
  app.quit();
});

app.on('will-quit', async () => {
  if (localAI) {
    try {
      await localAI.stopAll();
    } catch {}
  }
  if (aiControl) {
    try {
      await aiControl.close();
    } catch {}
  }
  await stopBackend();
});

// Security: Prevent new windows from being opened via links
app.on('web-contents-created', (event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    // Allow devtools
    if (url.startsWith('devtools://')) return { action: 'allow' };
    // Open safe http:/https: external links in default browser
    openSafeExternalUrl(url, (safeUrl) => shell.openExternal(safeUrl));
    return { action: 'deny' };
  });

  // Prevent navigation to external sites in production
  contents.on('will-navigate', (event, navigationUrl) => {
    const parsedUrl = new URL(navigationUrl);
    if (!IS_DEV && parsedUrl.origin !== 'file://') {
      event.preventDefault();
    }
  });
});
