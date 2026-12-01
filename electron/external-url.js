/**
 * Mediblix Desktop — External URL Security Validator
 *
 * Enforces an explicit protocol allowlist (http: and https: only) before any
 * renderer-supplied or navigation URL is passed to Electron's shell.openExternal().
 */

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

module.exports = {
  ALLOWED_EXTERNAL_PROTOCOLS,
  validateExternalUrl,
  openSafeExternalUrl,
};
