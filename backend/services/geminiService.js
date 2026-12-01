/**
 * Mediblix Desktop — Gemini (online) AI service
 *
 * This is the existing online implementation extracted from the controllers.
 * Behaviour (endpoint, model, payload shape) is unchanged; what is new is:
 *   - one place that talks to Gemini,
 *   - typed errors so a missing key, an auth failure, quota exhaustion and a
 *     network failure are distinguishable,
 *   - request timeouts,
 *   - no secrets or document payloads in logs.
 */

import { AI_ERROR, AIError, toAIError } from "./aiErrors.js";

const API_ROOT = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_MODEL = "gemini-2.5-flash";
const DEFAULT_TIMEOUT_MS = 45000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_BASE_MS = 800;
const DEFAULT_MAX_RETRY_DELAY_MS = 8000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function redactKey(text, apiKey) {
  if (!apiKey || typeof text !== "string") return text;
  return text.replaceAll(apiKey, "[REDACTED]");
}

function parseRetryAfterSeconds(response, data) {
  const headerVal = response?.headers?.get?.("retry-after");
  if (headerVal) {
    const trimmed = String(headerVal).trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const secs = Math.ceil(Number(trimmed));
      if (Number.isFinite(secs) && secs >= 0) return secs;
    } else {
      const dateMs = Date.parse(trimmed);
      if (Number.isFinite(dateMs)) {
        return Math.max(0, Math.ceil((dateMs - Date.now()) / 1000));
      }
    }
  }

  const details = Array.isArray(data?.error?.details) ? data.error.details : [];
  for (const item of details) {
    if (typeof item?.retryDelay === "string") {
      const match = item.retryDelay.trim().match(/^(\d+(?:\.\d+)?)s$/i);
      if (match) {
        const secs = Math.ceil(Number(match[1]));
        if (Number.isFinite(secs) && secs >= 0) return secs;
      }
    }
  }

  return null;
}

function isDailyQuotaExhaustion(data, apiMessage, retryAfterSeconds) {
  const details = Array.isArray(data?.error?.details) ? data.error.details : [];
  for (const item of details) {
    const violations = Array.isArray(item?.violations) ? item.violations : [];
    for (const v of violations) {
      const quotaSig = `${v?.quotaId || ""} ${v?.quotaMetric || ""} ${v?.description || ""}`;
      if (/perday|free_tier_requests|per day/i.test(quotaSig)) {
        return true;
      }
    }
  }
  if (/per day|daily|check your plan and billing/i.test(apiMessage)) {
    return true;
  }
  if (retryAfterSeconds !== null && retryAfterSeconds > 60) {
    return true;
  }
  return false;
}

function classifyGeminiHttpError(response, data, apiKey) {
  const apiError = data?.error || {};
  const apiMessage = redactKey(
    String(apiError.message || `Gemini responded with HTTP ${response.status}`),
    apiKey
  );
  const apiStatus = String(apiError.status || "").toUpperCase();
  const httpStatus = Number(apiError.code || response.status);
  const retryAfterSeconds = parseRetryAfterSeconds(response, data);

  if (httpStatus === 401 || httpStatus === 403 || /api key|permission|credential/i.test(apiMessage)) {
    return new AIError(
      AI_ERROR.GEMINI_AUTH,
      "Gemini rejected the configured API key. Check GEMINI_API_KEY, or use offline AI.",
      { provider: "gemini", retryable: false, details: { httpStatus } }
    );
  }

  if (httpStatus === 429 || apiStatus === "RESOURCE_EXHAUSTED" || /quota|rate limit|resource_exhausted/i.test(apiMessage)) {
    const dailyExhausted = isDailyQuotaExhaustion(data, apiMessage, retryAfterSeconds);
    const details = {
      httpStatus,
      quotaExhausted: dailyExhausted,
      quotaScope: dailyExhausted ? "daily" : "rate_limit",
      ...(retryAfterSeconds !== null ? { retryAfterSeconds } : {}),
    };

    if (dailyExhausted) {
      return new AIError(
        AI_ERROR.GEMINI_QUOTA,
        "The Gemini API daily quota has been reached for this key. Enable billing in Google AI Studio or wait for the daily quota reset, then try again.",
        { provider: "gemini", retryable: false, details }
      );
    }

    return new AIError(
      AI_ERROR.GEMINI_QUOTA,
      "The Gemini API quota or rate limit has been reached. Try again later, or use offline AI.",
      { provider: "gemini", retryable: true, details }
    );
  }

  if (httpStatus >= 500) {
    return new AIError(
      AI_ERROR.GEMINI_UNAVAILABLE,
      "Gemini is temporarily unavailable (server error).",
      {
        provider: "gemini",
        retryable: true,
        details: {
          httpStatus,
          ...(retryAfterSeconds !== null ? { retryAfterSeconds } : {}),
        },
      }
    );
  }

  return new AIError(AI_ERROR.GEMINI_UNAVAILABLE, apiMessage, {
    provider: "gemini",
    retryable: false,
    details: { httpStatus },
  });
}

export function getModel() {
  return process.env.GEMINI_MODEL || DEFAULT_MODEL;
}

export function isConfigured() {
  return Boolean((process.env.GEMINI_API_KEY || "").trim());
}

export function buildParts(entries = [], prompt) {
  const parts = entries.map((entry) => ({
    inlineData: {
      mimeType: entry.mimeType,
      data: entry.base64,
    },
  }));

  if (prompt) parts.push({ text: prompt });
  return parts;
}

/**
 * Calls Gemini generateContent with bounded exponential-backoff retry on
 * transient 429 rate-limits, 5xx server errors, and transient socket resets.
 * Non-retryable errors (missing/invalid API key, 400/403/404, daily quota
 * exhaustion, prompt blocks, offline DNS failures) fail immediately.
 *
 * @param {{ parts: Array, timeoutMs?: number, maxRetries?: number, retryBaseDelayMs?: number, maxRetryDelayMs?: number }} params
 * @returns {Promise<{ text: string, model: string, provider: 'gemini' }>}
 */
export async function generateContent({
  parts,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRetries = Number(process.env.MEDIBLIX_GEMINI_MAX_RETRIES ?? DEFAULT_MAX_RETRIES),
  retryBaseDelayMs = Number(process.env.MEDIBLIX_GEMINI_RETRY_BASE_MS ?? DEFAULT_RETRY_BASE_MS),
  maxRetryDelayMs = Number(process.env.MEDIBLIX_GEMINI_MAX_RETRY_DELAY_MS ?? DEFAULT_MAX_RETRY_DELAY_MS),
} = {}) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();

  if (!apiKey) {
    throw new AIError(
      AI_ERROR.GEMINI_NOT_CONFIGURED,
      "Gemini is not configured on this installation (GEMINI_API_KEY is missing).",
      { provider: "gemini" }
    );
  }

  if (!Array.isArray(parts) || parts.length === 0) {
    throw new AIError(AI_ERROR.INPUT_REQUIRED, "No content was supplied to the AI service.", {
      provider: "gemini",
    });
  }

  const model = getModel();
  const boundedRetries = Math.max(0, Math.min(4, Number.isFinite(maxRetries) ? maxRetries : DEFAULT_MAX_RETRIES));
  const deadline = Date.now() + timeoutMs;

  for (let attempt = 0; attempt <= boundedRetries; attempt++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new AIError(
        AI_ERROR.TIMEOUT,
        `Gemini did not respond within ${Math.round(timeoutMs / 1000)} seconds.`,
        { provider: "gemini", retryable: true }
      );
    }

    let response;
    let attemptError = null;

    try {
      response = await fetch(`${API_ROOT}/${model}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts }] }),
        signal: AbortSignal.timeout(remainingMs),
      });
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new AIError(
          AI_ERROR.TIMEOUT,
          `Gemini did not respond within ${Math.round(timeoutMs / 1000)} seconds.`,
          { provider: "gemini", retryable: true, cause: error }
        );
      }
      const code = error?.cause?.code || error?.code;
      if (code === "ECONNRESET" || code === "ETIMEDOUT") {
        attemptError = new AIError(
          AI_ERROR.GEMINI_UNAVAILABLE,
          "Connection to Gemini was interrupted. Please try again.",
          { provider: "gemini", retryable: true, details: { networkCode: code }, cause: error }
        );
      } else if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ECONNREFUSED") {
        throw new AIError(
          AI_ERROR.OFFLINE,
          "No internet connection could be reached for Gemini.",
          { provider: "gemini", retryable: false, details: { networkCode: code }, cause: error }
        );
      } else {
        throw toAIError(error, AI_ERROR.GEMINI_UNAVAILABLE);
      }
    }

    if (!attemptError && response) {
      const data = await response.json().catch(() => null);

      if (response.ok) {
        const blockReason = data?.promptFeedback?.blockReason;
        const text = (data?.candidates?.[0]?.content?.parts || [])
          .map((part) => part?.text || "")
          .join("")
          .trim();

        if (!text) {
          throw new AIError(
            AI_ERROR.GEMINI_EMPTY,
            blockReason
              ? `Gemini blocked this request (${blockReason}). Please review the document.`
              : "Gemini returned no content for this document.",
            { provider: "gemini", retryable: false, details: blockReason ? { blockReason } : null }
          );
        }

        return { text, model, provider: "gemini" };
      }

      attemptError = classifyGeminiHttpError(response, data, apiKey);
    }

    if (!attemptError.retryable || attempt >= boundedRetries) {
      throw attemptError;
    }

    const retryAfterSec = attemptError.details?.retryAfterSeconds;
    const expDelay = retryBaseDelayMs * (2 ** attempt);
    const jitter = Math.floor(Math.random() * Math.max(1, Math.round(expDelay * 0.2)));
    const waitMs =
      Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? retryAfterSec * 1000
        : expDelay + jitter;

    if (waitMs > maxRetryDelayMs) {
      throw attemptError;
    }

    const budgetLeftAfterWait = deadline - Date.now() - waitMs;
    if (budgetLeftAfterWait < 250) {
      throw attemptError;
    }

    await sleep(waitMs);
  }
}

export default { getModel, isConfigured, buildParts, generateContent };
