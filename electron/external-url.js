/**
 * Mediblix Desktop — External URL Security Validator
 *
 * Enforces an explicit protocol allowlist (http: and https: only) before any
 * renderer-supplied or navigation URL is passed to Electron's shell.openExternal().
 */

const path = require('path');
const { fileURLToPath } = require('url');

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:']);
const MAX_EXTERNAL_URL_LENGTH = 2048;

/**
 * Validates and normalizes an external URL candidate using the standard URL API.
 *
 * @param {unknown} rawUrl
 * @returns {{ allowed: boolean, url: string | null, protocol?: string, reason?: string }}
 */
function validateExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { allowed: false, url: null, reason: 'URL must be a string' };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { allowed: false, url: null, reason: 'URL must not be empty' };
  }

  if (trimmed.length > MAX_EXTERNAL_URL_LENGTH) {
    return { allowed: false, url: null, reason: 'URL exceeds maximum permitted length' };
  }

  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    return { allowed: false, url: null, reason: 'URL contains forbidden control characters' };
  }

  if (/^https?:\/\/\//i.test(trimmed)) {
    return { allowed: false, url: null, reason: 'Malformed authority in URL' };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { allowed: false, url: null, reason: 'Malformed URL' };
  }

  if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
    return {
      allowed: false,
      url: null,
      protocol: parsed.protocol,
      reason: `Unsupported protocol: ${parsed.protocol}`,
    };
  }

  if (!parsed.hostname) {
    return {
      allowed: false,
      url: null,
      protocol: parsed.protocol,
      reason: 'Missing hostname',
    };
  }

  return { allowed: true, url: parsed.href, protocol: parsed.protocol };
}

/**
 * Validates a URL and opens it externally only when strictly http: or https:.
 *
 * @param {unknown} rawUrl
 * @param {(url: string) => any} openExternalFn
 * @returns {boolean}
 */
function openSafeExternalUrl(rawUrl, openExternalFn) {
  const verdict = validateExternalUrl(rawUrl);
  if (!verdict.allowed) {
    console.warn(`[Security] Blocked external URL launch (${verdict.reason || 'invalid URL'}).`);
    return false;
  }

  if (typeof openExternalFn === 'function') {
    openExternalFn(verdict.url);
  }
  return true;
}

/**
 * Checks whether a target file path resolves inside a trusted base directory.
 *
 * @param {string} targetPath
 * @param {string} baseDir
 * @returns {boolean}
 */
function isPathInsideDir(targetPath, baseDir) {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedBase = path.resolve(baseDir);
  const normalizedTarget = process.platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget;
  const normalizedBase = process.platform === 'win32' ? resolvedBase.toLowerCase() : resolvedBase;
  const rel = path.relative(normalizedBase, normalizedTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Evaluates whether an in-window navigation (`will-navigate`) should be allowed.
 *
 * Distinguishes trusted local app navigation from external HTTP/HTTPS and
 * rejects unexpected protocols or untrusted destinations.
 *
 * @param {unknown} rawUrl
 * @param {object} [options]
 * @param {boolean} [options.isDev=false]
 * @param {string[]} [options.allowedDevOrigins=[]]
 * @param {string | null} [options.distDir=null]
 * @returns {{ allowed: boolean, kind: string, reason?: string }}
 */
function isTrustedNavigationUrl(rawUrl, options = {}) {
  const { isDev = false, allowedDevOrigins = [], distDir = null } = options;

  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { allowed: false, kind: 'invalid', reason: 'Navigation URL must be a non-empty string' };
  }

  if (/[\u0000-\u001F\u007F]/.test(rawUrl)) {
    return { allowed: false, kind: 'invalid', reason: 'Navigation URL contains forbidden control characters' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, kind: 'invalid', reason: 'Malformed navigation URL' };
  }

  if (parsed.protocol === 'devtools:') {
    return { allowed: true, kind: 'devtools' };
  }

  if (isDev) {
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      allowedDevOrigins.includes(parsed.origin)
    ) {
      return { allowed: true, kind: 'dev-server' };
    }
    return {
      allowed: false,
      kind: parsed.protocol === 'http:' || parsed.protocol === 'https:' ? 'external-http' : 'unexpected-protocol',
      reason: `Untrusted navigation in development mode: ${parsed.protocol}//${parsed.host}`,
    };
  }

  if (parsed.protocol === 'file:') {
    if (!distDir) {
      return { allowed: false, kind: 'untrusted-file', reason: 'No trusted dist directory configured' };
    }
    try {
      const targetPath = fileURLToPath(parsed);
      if (isPathInsideDir(targetPath, distDir)) {
        return { allowed: true, kind: 'local-app' };
      }
      return { allowed: false, kind: 'untrusted-file', reason: 'File navigation outside packaged frontend directory' };
    } catch {
      return { allowed: false, kind: 'untrusted-file', reason: 'Invalid file:// navigation URL' };
    }
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    return {
      allowed: false,
      kind: 'external-http',
      reason: `External ${parsed.protocol} navigation blocked in production`,
    };
  }

  return {
    allowed: false,
    kind: 'unexpected-protocol',
    reason: `Unsupported navigation protocol: ${parsed.protocol}`,
  };
}

module.exports = {
  ALLOWED_EXTERNAL_PROTOCOLS,
  validateExternalUrl,
  openSafeExternalUrl,
  isTrustedNavigationUrl,
};
