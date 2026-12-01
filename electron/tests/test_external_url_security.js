/**
 * Mediblix Desktop — External URL Security Validation Tests
 *
 * Verifies that shell.openExternal pathways strictly allow http: and https:
 * protocols via the standard URL API and reject dangerous or unsupported schemes.
 */

const assert = require('assert');
const { validateExternalUrl, openSafeExternalUrl } = require('../external-url');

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

console.log('\n=======================================================');
console.log(` Summary: ${passed} Passed, ${failed} Failed`);
console.log('=======================================================');

if (failed > 0) {
  process.exit(1);
}
