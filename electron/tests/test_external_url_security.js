/**
 * Mediblix Desktop — External URL Security Validation Tests
 *
 * Verifies that shell.openExternal pathways strictly allow http: and https:
 * protocols via the standard URL API and reject dangerous or unsupported schemes.
 */

const path = require('path');
const { pathToFileURL } = require('url');
const assert = require('assert');
const { validateExternalUrl, openSafeExternalUrl, isTrustedNavigationUrl } = require('../external-url');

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

console.log('=======================================================');
console.log(' Mediblix Desktop — External URL Security Test Suite   ');
console.log('=======================================================');

// 1. Allowed protocols
console.log('\n[1] Allowed HTTP/HTTPS URLs');
const allowedCases = [
  'https://mediblix.com',
  'https://app.mediblix.com/docs?tab=billing#top',
  'http://localhost:5001/api/health',
  '  https://backend.app.mediblix.com/api/health  ',
  'HTTP://EXAMPLE.COM/path',
];

for (const raw of allowedCases) {
  let openedUrl = null;
  const result = openSafeExternalUrl(raw, (u) => {
    openedUrl = u;
  });
  const verdict = validateExternalUrl(raw);
  check(verdict.allowed === true && result === true && typeof openedUrl === 'string', `Allows valid URL: ${raw.trim()}`);
}

// 2. Rejected dangerous & unsupported protocols
console.log('\n[2] Rejected Dangerous & Unsupported Protocols');
const rejectedCases = [
  ['javascript:alert(1)', 'javascript:'],
  ['JAVASCRIPT:alert(document.cookie)', 'javascript: uppercase'],
  ['file:///C:/Windows/System32/cmd.exe', 'file:'],
  ['data:text/html,<script>alert(1)</script>', 'data:'],
  ['vbscript:msgbox(1)', 'vbscript:'],
  ['ms-msdt:/id PCWDiagnostic', 'ms-msdt:'],
  ['smb://192.168.1.10/share/payload.exe', 'smb:'],
  ['ftp://files.example.com/archive.zip', 'ftp:'],
  ['devtools://devtools/bundled/inspector.html', 'devtools:'],
  ['chrome://settings', 'chrome:'],
  ['mailto:support@mediblix.com', 'mailto:'],
  ['https://', 'https without host'],
  ['http:///no-host', 'http without host'],
  ['not a valid url', 'malformed string'],
  ['', 'empty string'],
  ['   ', 'whitespace string'],
  [null, 'null'],
  [undefined, 'undefined'],
  [12345, 'number'],
  [`https://example.com/?q=${'a'.repeat(2100)}`, 'oversized URL (> 2048 chars)'],
  ['https://example.com/\ninjected', 'control characters'],
];

for (const [raw, label] of rejectedCases) {
  let called = false;
  const result = openSafeExternalUrl(raw, () => {
    called = true;
  });
  const verdict = validateExternalUrl(raw);
  check(verdict.allowed === false && result === false && called === false, `Blocks rejected input (${label})`);
}

// 3. In-window navigation policy (Production mode)
console.log('\n[3] Navigation Policy (will-navigate) — Production Mode');
const mockDistDir = path.resolve(__dirname, '..', '..', 'frontend', 'dist');
const localIndexUrl = pathToFileURL(path.join(mockDistDir, 'index.html')).href;
const localHashUrl = `${localIndexUrl}#/login`;

const prodAllowed = [
  [localIndexUrl, 'local packaged index.html (file: protocol)'],
  [localHashUrl, 'local packaged SPA hash route'],
  ['devtools://devtools/bundled/inspector.html', 'devtools://'],
];
for (const [navUrl, label] of prodAllowed) {
  const verdict = isTrustedNavigationUrl(navUrl, {
    isDev: false,
    allowedDevOrigins: ['http://localhost:5173', 'http://localhost:5174'],
    distDir: mockDistDir,
  });
  check(verdict.allowed === true, `Production allows ${label}`);
}

const prodBlocked = [
  ['https://mediblix.com', 'external https:'],
  ['http://localhost:5173/login', 'dev http: in production'],
  ['http://example.com', 'external http:'],
  [pathToFileURL(path.resolve('C:/Windows/System32/cmd.exe')).href, 'file: outside distDir'],
  [pathToFileURL(path.resolve(mockDistDir, '..', '..', 'backend', 'index.js')).href, 'file: parent traversal outside distDir'],
  ['file://evil-server/share/payload.html', 'UNC file:// share'],
  ['javascript:alert(1)', 'javascript:'],
  ['data:text/html,<script>alert(1)</script>', 'data:'],
  ['vbscript:msgbox(1)', 'vbscript:'],
  ['smb://192.168.1.10/share', 'smb:'],
  ['not a valid url', 'malformed URL'],
  ['', 'empty URL'],
  ['https://example.com/\nfoo', 'control character in URL'],
];
for (const [navUrl, label] of prodBlocked) {
  const verdict = isTrustedNavigationUrl(navUrl, {
    isDev: false,
    allowedDevOrigins: ['http://localhost:5173', 'http://localhost:5174'],
    distDir: mockDistDir,
  });
  check(verdict.allowed === false, `Production blocks ${label}`);
}

// 4. In-window navigation policy (Development mode)
console.log('\n[4] Navigation Policy (will-navigate) — Development Mode');
const devAllowed = [
  ['http://localhost:5173/', 'Vite frontend dev origin'],
  ['http://localhost:5173/#/inventory', 'Vite frontend dev hash route'],
  ['http://localhost:5174/login', 'Vite admin dev origin'],
];
for (const [navUrl, label] of devAllowed) {
  const verdict = isTrustedNavigationUrl(navUrl, {
    isDev: true,
    allowedDevOrigins: ['http://localhost:5173', 'http://localhost:5174'],
    distDir: null,
  });
  check(verdict.allowed === true, `Development allows ${label}`);
}

const devBlocked = [
  ['https://evil.com', 'external https: in dev'],
  ['http://localhost:9999/', 'untrusted localhost port in dev'],
  [localIndexUrl, 'file:// in dev'],
  ['javascript:alert(1)', 'javascript: in dev'],
  ['data:text/html,hi', 'data: in dev'],
];
for (const [navUrl, label] of devBlocked) {
  const verdict = isTrustedNavigationUrl(navUrl, {
    isDev: true,
    allowedDevOrigins: ['http://localhost:5173', 'http://localhost:5174'],
    distDir: null,
  });
  check(verdict.allowed === false, `Development blocks ${label}`);
}

console.log('\n=======================================================');
console.log(` Summary: ${passed} Passed, ${failed} Failed`);
console.log('=======================================================');

if (failed > 0) {
  process.exit(1);
}
