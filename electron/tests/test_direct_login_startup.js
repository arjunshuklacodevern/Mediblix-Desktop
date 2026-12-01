/**
 * Mediblix Desktop — Direct Login Startup Verification (Real Electron BrowserWindow)
 *
 * Uses an isolated temporary userData directory so %APPDATA% is never touched.
 * Verifies against the built frontend/dist/index.html + electron/preload.js:
 *  1. Fresh unenrolled launch opens #/login directly (no Activate Terminal wall)
 *  2. Navigating to #/activate redirects to #/login
 *  3. Protected routes (#/inventory, #/dashboard, #/orders) redirect to #/login when logged out
 *  4. Restarting window while logged out opens #/login directly
 *  5. Authenticated state with unenrolled device shows non-blocking Cloud Sync notice and loads Dashboard
 *  6. Clearing session (logout) returns immediately to #/login and re-locks protected routes
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const { app, BrowserWindow, ipcMain } = require('electron');

const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'mediblix-login-startup-'));
app.setPath('userData', tempUserData);

const PRELOAD_PATH = path.join(__dirname, '..', 'preload.js');
const FRONTEND_HTML = path.join(__dirname, '..', '..', 'frontend', 'dist', 'index.html');

const COMMON_PREFS = {
  preload: PRELOAD_PATH,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
};

let passed = 0;
let failed = 0;

function check(condition, label) {
  if (condition) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.error(`  ✗ FAIL: ${label}`);
    failed++;
  }
}

async function waitForCondition(win, jsExpr, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const val = await win.webContents.executeJavaScript(jsExpr);
      if (val) return val;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 80));
  }
  return false;
}

async function run() {
  console.log('===============================================================');
  console.log(' Mediblix Desktop — Direct Login Startup Electron Verification ');
  console.log('===============================================================');

  // Simulate fresh/unregistered workstation
  ipcMain.handle('device:get-status', async () => ({
    isEnrolled: false,
    isCloudAuthenticated: false,
    deviceId: null,
    source: 'none',
  }));

  // 1. Fresh unenrolled startup
  const win1 = new BrowserWindow({ show: false, webPreferences: COMMON_PREFS });
  await win1.loadFile(FRONTEND_HTML);
  const loginReady = await waitForCondition(
    win1,
    `window.location.hash === '#/login' && document.body.innerText.includes('Login Now')`
  );
  const body1 = await win1.webContents.executeJavaScript('document.body.innerText');
  check(Boolean(loginReady), 'Fresh unenrolled installation opens #/login directly');
  check(!/Activate Terminal|Enrollment Key|Device ID/i.test(body1), 'No Activate Terminal / Device ID / Enrollment Key screen shown');

  // 2. Direct #/activate route redirects to #/login
  await win1.webContents.executeJavaScript(`window.location.hash = '#/activate'`);
  const redirectedFromActivate = await waitForCondition(win1, `window.location.hash === '#/login'`);
  check(Boolean(redirectedFromActivate), 'Navigating to #/activate redirects to #/login');

  // 3. Protected routes require authentication
  for (const route of ['#/inventory', '#/dashboard', '#/orders', '#/settings']) {
    await win1.webContents.executeJavaScript(`window.location.hash = '${route}'`);
    const bounced = await waitForCondition(win1, `window.location.hash === '#/login'`);
    check(Boolean(bounced), `Protected route ${route} redirects unauthenticated user to #/login`);
  }

  win1.close();

  // 4. Existing installation restart when logged out
  const win2 = new BrowserWindow({ show: false, webPreferences: COMMON_PREFS });
  await win2.loadFile(FRONTEND_HTML);
  const restartLogin = await waitForCondition(
    win2,
    `window.location.hash === '#/login' && document.body.innerText.includes('Login Now')`
  );
  check(Boolean(restartLogin), 'Restarting when logged out opens #/login directly');

  // 5. Authenticated session while device is unenrolled -> Dashboard + non-blocking Cloud Sync notice
  await win2.webContents.executeJavaScript(`
    localStorage.setItem('userInfo', JSON.stringify({
      _id: 'test-user-1',
      name: 'Local Pharmacist',
      email: 'pharmacist@mediblix.local',
      role: 'staff',
      token: 'eyJhbGciOiJIUzI1NiJ9.eyJpZCI6MX0.signature',
      mustChangePassword: false
    }));
    window.location.hash = '#/';
    window.location.reload();
  `);
  const dashboardWithNotice = await waitForCondition(
    win2,
    `window.location.hash === '#/' && document.body.innerText.includes('Inventory Hub') && document.body.innerText.includes('Cloud synchronization requires device registration')`
  );
  check(Boolean(dashboardWithNotice), 'Authenticated unenrolled terminal loads Dashboard with non-blocking Cloud Sync notice');

  // 6. Logout clears session and re-locks protected routes
  await win2.webContents.executeJavaScript(`
    localStorage.removeItem('userInfo');
    localStorage.removeItem('active_device_session');
    window.location.reload();
  `);
  const backToLogin = await waitForCondition(
    win2,
    `window.location.hash === '#/login' && document.body.innerText.includes('Login Now')`
  );
  check(Boolean(backToLogin), 'Logged-out session returns immediately to #/login');

  await win2.webContents.executeJavaScript(`window.location.hash = '#/inventory'`);
  const relocked = await waitForCondition(win2, `window.location.hash === '#/login'`);
  check(Boolean(relocked), 'Protected route #/inventory remains blocked after logout');

  win2.close();
}

app.whenReady()
  .then(run)
  .catch((err) => {
    console.error('Unexpected Electron verification error:', err);
    failed++;
  })
  .finally(() => {
    try {
      fs.rmSync(tempUserData, { recursive: true, force: true });
    } catch (_) {}
    console.log('\n===============================================================');
    console.log(` Summary: ${passed} Passed, ${failed} Failed`);
    console.log('===============================================================');
    app.exit(failed > 0 ? 1 : 0);
  });
