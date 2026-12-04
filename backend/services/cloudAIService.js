/**
 * Mediblix Desktop — Cloud AI Service Client
 *
 * Connects Desktop Express backend to the dedicated AWS Cloud Hybrid AI endpoint
 * (POST /api/medagent/hybrid-chat) using the authenticated DPAPI device token.
 *
 * Implements:
 *  - Secure HTTPS communication
 *  - In-memory JWT retrieval with proactive refresh via deviceAuth
 *  - Automated 401 token invalidation and single retry
 *  - Strict 8-second circuit-breaker timeout
 *  - Graceful fallback indication for deterministic offline SQLite mode
 */

import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

// Safely resolve and load deviceAuth CommonJS module from electron/sync
let deviceAuth = null;
try {
  deviceAuth = require("../../electron/sync/deviceAuth.js");
} catch (loadErr) {
  console.warn("[CloudAIService] Unable to load deviceAuth module:", loadErr.message);
}

const DEFAULT_CLOUD_URL = process.env.MEDIBLIX_CLOUD_URL || "https://backend.app.mediblix.com";
const CLOUD_TIMEOUT_MS = Number(process.env.MEDIBLIX_CLOUD_TIMEOUT_MS || 8000);

/**
 * Sends user query, conversation history, and sanitized localContext to Cloud Hybrid AI endpoint.
 *
 * @param {Object} params
 * @param {string} params.message - Sanitized user message
 * @param {Array} [params.conversationHistory=[]] - Previous conversation turns (max 5)
 * @param {Object} [params.localContext={}] - Authoritative local SQLite inventory data (NO PII)
 * @param {string} [params.cloudUrl] - Optional cloud base URL override
 * @returns {Promise<{success: boolean, data?: Object, isOffline?: boolean, rateLimited?: boolean, error?: string}>}
 */
export async function sendHybridChat({
  message,
  conversationHistory = [],
  localContext = {},
  cloudUrl = DEFAULT_CLOUD_URL,
}) {
  if (!deviceAuth) {
    return {
      success: false,
      isOffline: true,
      error: "Device authentication module unavailable.",
    };
  }

  // 1. Obtain valid device sync JWT
  let token = null;
  try {
    token = await deviceAuth.getOrRefreshDeviceToken({ cloudUrl });
  } catch (tokenErr) {
    // Device may not be enrolled, or device credential exchange failed (e.g. offline)
    console.warn("[CloudAIService] Device token retrieval failed:", tokenErr.message);
    return {
      success: false,
      isOffline: true,
      error: "DEVICE_TOKEN_UNAVAILABLE",
      details: tokenErr.message,
    };
  }

  if (!token) {
    return {
      success: false,
      isOffline: true,
      error: "DEVICE_NOT_ENROLLED",
    };
  }

  // 2. Prepare payload
  const endpoint = `${cloudUrl.replace(/\/+$/, "")}/api/medagent/hybrid-chat`;
  const payload = {
    message,
    conversationHistory,
    localContext,
  };

  // Helper function to execute HTTPS POST
  const executePost = async (bearerToken) => {
    return await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS),
    });
  };

  try {
    let response = await executePost(token);

    // Handle 401 Unauthorized — invalidate cached token and retry once
    if (response.status === 401) {
      console.warn("[CloudAIService] Received 401 from Cloud, refreshing token cache...");
      deviceAuth.invalidateCachedToken();
      try {
        const refreshedToken = await deviceAuth.getOrRefreshDeviceToken({ cloudUrl, forceRefresh: true });
        if (refreshedToken) {
          response = await executePost(refreshedToken);
        }
      } catch (refreshErr) {
        return {
          success: false,
          isOffline: true,
          error: "TOKEN_REFRESH_FAILED",
          details: refreshErr.message,
        };
      }
    }

    // Handle 429 Rate Limit
    if (response.status === 429) {
      const retryAfter = response.headers.get("retry-after") || "60";
      return {
        success: false,
        rateLimited: true,
        error: "RATE_LIMITED",
        retryAfterSeconds: parseInt(retryAfter, 10) || 60,
      };
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      return {
        success: false,
        isOffline: false,
        status: response.status,
        error: `Cloud API returned HTTP ${response.status}`,
        details: errorText,
      };
    }

    const data = await response.json();
    return {
      success: true,
      data,
    };
  } catch (netErr) {
    // Timeout or network unreachable
    const isTimeout = netErr.name === "TimeoutError" || netErr.name === "AbortError";
    console.warn(`[CloudAIService] Cloud request failed (${isTimeout ? "Timeout" : "Network"}):`, netErr.message);

    return {
      success: false,
      isOffline: true,
      isTimeout,
      error: isTimeout ? "CLOUD_TIMEOUT" : "NETWORK_ERROR",
      details: netErr.message,
    };
  }
}

export default {
  sendHybridChat,
};
