# Mediblix Desktop ↔ Main Mediblix Cloud MedAgent Integration Audit

**Date:** 2026-12-16  
**Mode:** Read-Only Technical Audit  
**Desktop Workspace:** `C:\Users\iamar\Mediblix-Desktop` (`feature/mediblix-desktop-final-review`)  
**Cloud Repository Inspected:** `cloud/master` (`https://github.com/codevern-org/Mediblix.git`, `0bf5482`)  

---

## 1. Executive Summary & Final Verdict

- **Overall Verdict:** **`PARTIAL`** (Desktop client & offline/local-DB fallback are implemented and verified, **but** live Cloud MedAgent integration is **`FAIL` / `NOT VERIFIED` against `cloud/master` and `https://backend.app.mediblix.com`**).
- **Key Findings:**
  1. **Desktop uses `cloudAIService.sendHybridChat()` → `POST https://backend.app.mediblix.com/api/medagent/hybrid-chat`** (verified in `backend/controllers/medAgentController.js:837` and `backend/services/cloudAIService.js:82`). `aiProvider.js` is imported in `medAgentController.js:3` but **unused**.
  2. **`cloud/master` does NOT implement `/api/medagent/hybrid-chat` or `/api/sync/auth/token`:** Inspection of `cloud/master:backend/routes/medAgentRoutes.js` and `cloud/master:backend/controllers/medAgentController.js` confirms only `/chat`, `/alternatives`, and `/categories` exist on `cloud/master`.
  3. **Live Cloud endpoint (`https://backend.app.mediblix.com`) is unreachable from this environment:** Live probes to `/api/health`, `/api/medagent/hybrid-chat`, and `/api/sync/auth/token` all timed out after 8000 ms (`The operation was aborted due to timeout`).
  4. **No structured tool-call protocol exists:** Desktop does **not** receive or execute Cloud-issued structured tool calls (`tool_call` / `functionCall`). Instead, Desktop pre-builds a static, zero-PII `localContext` snapshot (`buildLocalContext()`) and sends it in one HTTP POST.

---

## 2. Actual Architecture & Request-Flow Diagram

```text
[React ChatWindow.jsx]
   |-- POST http://localhost:5001/api/medagent/chat ({ message, conversationHistory })
   v
[Desktop Express: medAgentController.js -> handleChat()]
   |-- 1. detectEmergency(message) -----------> safety-gate (200)
   |-- 2. buildLocalContext(message, orgId) --> SQLite products snapshot (ZERO PII)
   |-- 3. isInventoryOrGuidanceQuery(message)-> local-db short-circuit (200, offline:false)
   |-- 4. cloudAIService.sendHybridChat({ message, conversationHistory, localContext })
   |         |
   |         |-- deviceAuth.getOrRefreshDeviceToken() -> POST {cloudUrl}/api/sync/auth/token
   |         |-- POST {cloudUrl}/api/medagent/hybrid-chat (Bearer <deviceJWT>)
   |         |
   |         +-- [On timeout / network / missing token / non-2xx]
   v
[handleOfflineDeterministicChat()] -----------> local-db fallback (200, offline:true)
```

---

## 3. Relevant Files & Functions (`PASS`)

- [ChatWindow.jsx](file:///c:/Users/iamar/Mediblix-Desktop/frontend/src/components/MedAgent/ChatWindow.jsx#L101-L140): `sendMessage()` sends `{ message, conversationHistory }` (last 5 messages) via `medAgentService.sendMessage()`.
- [medAgentService.js](file:///c:/Users/iamar/Mediblix-Desktop/frontend/src/services/medAgentService.js#L3-L28): Calls `/medagent/chat`, `/medagent/alternatives`, `/medagent/categories` on `http://localhost:5001/api`.
- [medAgentController.js](file:///c:/Users/iamar/Mediblix-Desktop/backend/controllers/medAgentController.js#L736-L885): `handleChat()`, `buildLocalContext()`, `isInventoryOrGuidanceQuery()`, `handleOfflineDeterministicChat()`.
- [cloudAIService.js](file:///c:/Users/iamar/Mediblix-Desktop/backend/services/cloudAIService.js#L44-L164): `sendHybridChat()`.
- [deviceAuth.js](file:///c:/Users/iamar/Mediblix-Desktop/electron/sync/deviceAuth.js#L454-L548): `exchangeDeviceToken()`, `getOrRefreshDeviceToken()`.

---

## 4. Exact Cloud Endpoint & Authentication Flow (`PASS` in Desktop / `FAIL` on `cloud/master`)

- **Cloud URL:** `process.env.MEDIBLIX_CLOUD_URL || "https://backend.app.mediblix.com"` (`cloudAIService.js:31`, `deviceAuth.js:27`).
- **Auth Flow:** `cloudAIService.sendHybridChat()` calls `deviceAuth.getOrRefreshDeviceToken()`, which exchanges DPAPI-encrypted `{ deviceId, enrollmentKey }` at `POST {cloudUrl}/api/sync/auth/token` for a short-lived in-memory JWT, attached as `Authorization: Bearer <token>` on `POST {cloudUrl}/api/medagent/hybrid-chat` (with 8s `AbortSignal.timeout` and 1x retry on HTTP 401).

---

## 5. Runtime Evidence of Cloud Communication (`FAIL` / `NOT VERIFIED`)

Live `fetch()` probes (8000 ms timeout) executed against `https://backend.app.mediblix.com`:
- `GET https://backend.app.mediblix.com/api/health` → `ERR: The operation was aborted due to timeout`
- `POST https://backend.app.mediblix.com/api/medagent/hybrid-chat` → `ERR: The operation was aborted due to timeout`
- `POST https://backend.app.mediblix.com/api/sync/auth/token` → `ERR: The operation was aborted due to timeout`

Additionally, `%APPDATA%\Mediblix\mediblix.db` `sync_metadata` holds test fixture IDs (`MDEV-A1B2C3D4E5F6`, `org_test_67890`). Live authenticated Cloud MedAgent communication is therefore **NOT VERIFIED**.

---

## 6. Test Scenarios & Results

| Scenario | Prompt | Actual Code Path & Result | Verdict |
|---|---|---|---|
| **A. General AI question** | `"What is Mediblix and what does it do?"` | Passes `isInventoryOrGuidanceQuery()`, calls `cloudAIService.sendHybridChat()`. When Cloud is unreachable/unenrolled, falls back to `handleOfflineDeterministicChat()` (`type: "general"`, `offline: true`, honest internet-required message). Live Cloud response **NOT VERIFIED**. | **PARTIAL** |
| **B. Local database question** | `"How many products are currently in my inventory?"` | `"inventory"` matches `APP_GUIDE_FALLBACKS[3]` (`medAgentController.js:200`) inside `isInventoryOrGuidanceQuery()`, returning static `app_guidance` for `/inventory` instead of Cloud AI or `pharmacySummary.totalActiveProducts`! No structured tool-call loop exists. | **FAIL** (misrouted to guidance; no tool-call protocol) |
| **C. Application guidance** | `"How can I create a purchase order in Mediblix?"` | Matches `findOfflineGuide()` → handled deterministically by built-in `app_guidance` (`provider: "local-db"`, `offline: false`), bypassing Cloud AI. | **PASS** (deterministic local guide) |
| **D. Offline behaviour** | Network/Cloud unavailable | Verified in `hybrid_offline_chat.test.js` (`6/6`), `test_ai_online_offline.js` (`75/75`), and Manual QA (`MA-002`, `MA-003`, `MA-004`). Gracefully falls back to SQLite/guidance without claiming Cloud AI is online. | **PASS** |

---

## 7. HTTP 500 Investigation (`NOT VERIFIED` on prior screenshots / `PASS` in current runtime)

- In `medAgentController.js`, Cloud timeouts/errors do **not** return HTTP `500` (they fall back to HTTP `200` `local-db` or `429` rate limit). `500` in `medAgentController.js:879,915,936` only fires on unhandled exceptions in `getTenantContext()`, `buildLocalContext()`, or SQLite queries.
- In `backend/index.js:85`, any uncaught Express error without a custom status defaults to `500`.
- During Manual QA (`task-447`, `task-458`, `task-463`) and `dev_audit.js`, `/api/medagent/chat` and `/api/medagent/categories` returned `200`. Prior DevTools screenshots showing `500` were not in the workspace with request/response payloads, so those historical `500`s cannot be attributed without their exact failing URLs (`NOT VERIFIED`).

---

## 8. Cloud / Desktop API Compatibility Findings (`FAIL`)

- **Desktop expects:** `POST /api/sync/auth/token` + `POST /api/medagent/hybrid-chat` accepting `{ message, conversationHistory, localContext }`.
- **`cloud/master` implements:** `POST /api/medagent/chat` (`{ message, conversationHistory }`), `POST /api/medagent/alternatives`, `GET /api/medagent/categories` — **no** `/api/medagent/hybrid-chat`, **no** `/api/sync/auth/token`, and **no** `localContext` parameter.

---

## 9. Local SQLite Tool Execution & Security Findings (`PASS`)

- **Tool execution:** No dynamic Cloud-to-Desktop tool-call execution exists; `buildLocalContext()` pre-queries `products` only (`name`, `sku`, `category`, `quantity`, `price`, `mrp`, `status`, `expiryDate`, `rackLocation`, `batchNumber`, `totalActiveProducts`, `lowStockCount`).
- **Security:**
  - Zero customer PII (`customers`, `sales`) is included in `localContext` (verified in `hybrid_offline_chat.test.js` Test 6).
  - Zero arbitrary SQL or write operations can be triggered by Cloud responses.
  - Device credentials are DPAPI-encrypted with strict `icacls` ACLs; JWTs are held in process memory only.
  - **Minor defect:** `medAgentController.js:837` treats `cloudResult.status === 500` (when `isOffline: false`) the same as offline, falling through to `handleOfflineDeterministicChat()` with `X-Mediblix-AI-Fallback: deterministic-sqlite`.

---

## 10. Identified Defects & Severity

| Severity | Defect | File & Line |
|---|---|---|
| **Critical** | `cloud/master` lacks `/api/medagent/hybrid-chat` and `/api/sync/auth/token`; `https://backend.app.mediblix.com` timed out | `cloud/master:backend/routes/medAgentRoutes.js`, `cloudAIService.js:82` |
| **High** | Inventory count queries like `"How many products are currently in my inventory?"` are misrouted by `APP_GUIDE_FALLBACKS` (`/\b(stock\|inventory\|...)\b/i`) to static `/inventory` navigation guidance instead of answering with count or Cloud AI | `backend/controllers/medAgentController.js:200,755` |
| **Medium** | No structured tool-call protocol exists between Cloud MedAgent and Desktop (only pre-built `localContext` snapshot) | `backend/controllers/medAgentController.js`, `backend/services/cloudAIService.js` |
| **Low** | Dead import `import aiProvider from "../services/aiProvider.js"` in `medAgentController.js` | `backend/controllers/medAgentController.js:3` |

---

## 11. Final Verdict

- **Offline / Local-First MedAgent:** **PASS**
- **Live Cloud Hybrid MedAgent Integration:** **FAIL / NOT VERIFIED** (Cloud endpoints missing on `cloud/master`, `https://backend.app.mediblix.com` unreachable/timed out, and no enrolled production device credentials).
- **Overall Audit Verdict:** **`PARTIAL`**
