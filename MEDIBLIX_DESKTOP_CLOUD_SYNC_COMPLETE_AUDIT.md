# Mediblix Desktop ↔ Cloud — Complete Data Synchronization Audit

**Date:** 2026-12-14  
**Auditor Mode:** Read-Only Architecture & Integration Investigation  
**Desktop Workspace:** `C:\Users\iamar\Mediblix-Desktop` (`feature/mediblix-desktop-final-review`)  
**Cloud Repository Inspected:** `cloud/master` (`https://github.com/codevern-org/Mediblix.git`, commit `0bf5482` / `a4008cb`)  

---

## 1. Executive Summary

- **VERIFIED — Desktop Sync Client Is Implemented, But Cloud Sync Endpoints Are Missing on `cloud/master`:** Desktop implements a full outbound/inbound sync client (`electron/sync/syncService.js`), DPAPI device auth (`electron/sync/deviceAuth.js`), and standalone runner (`electron/sync/syncRunner.js`). However, inspection of `cloud/master:backend/` confirms **zero** `/api/sync/*` routes, controllers, or device models exist in the official Cloud codebase. Similarly, `/api/medagent/hybrid-chat` is absent from `cloud/master:backend/routes/medAgentRoutes.js`.
- **VERIFIED — Zero Production Syncs Have Ever Completed:** Read-only inspection of `%APPDATA%\Mediblix\mediblix.db` shows `sync_history` is **empty (`[]`)**, `last_cloud_sync_time` is **unset**, `sync_metadata` holds test fixture values (`MDEV-A1B2C3D4E5F6`, `org_test_67890`, `sync_jwt_expires_at: "0"`), and all local records (`8` products, `8` customers, `8` sales, `5` suppliers, `3` purchase orders, `2` returns, `1` tombstone) remain `pending`.
- **VERIFIED — Nightly Sync (`MediblixNightlySync`) Fails With Exit Code `1` Before Reaching Sync Logic:** `syncRunner.js` fails in `getSyncToken()` → `exchangeDeviceToken()` (`POST https://backend.app.mediblix.com/api/sync/auth/token`) before `performBidirectionalSync()` can log to `sync_history`, and writes no persistent log file.
- **Conclusion:** Mediblix Desktop is **NOT** currently synchronizing data with Mediblix Cloud in production. Cloud-side sync/device-auth endpoints must be deployed (or verified on the live AWS deployment if maintained outside `cloud/master`), and several Desktop sync bugs (timestamp format mismatch, missing `sale_returns` push, FK-unsafe tombstone deletes, missing `.env` loading in `syncRunner.js`) must be fixed before production use.

---

## 2. Verified Architecture Diagram

```text
+-------------------------------------------------------------------+
|                   Mediblix Desktop (Windows)                      |
|                                                                   |
|  [Electron Main: electron/main.js]                                |
|    |-- Spawns Express Backend (backend/index.js on 127.0.0.1:5001)|
|    |-- IPC: device:get-status / device:activate -> deviceAuth.js  |
|    |-- Startup sync (packaged or MEDIBLIX_ENABLE_STARTUP_SYNC)    |
|    |-- Registers Windows Task: MediblixNightlySync (02:00 AM)     |
|                                                                   |
|  [Express Backend: backend/index.js]                              |
|    |-- Repositories (database/repositories/*.js)                  |
|    |     -> Sets sync_status='pending', records sync_tombstones   |
|    |-- MedAgent (controllers/medAgentController.js)               |
|    |     -> services/cloudAIService.js -> deviceAuth.js           |
|                                                                   |
|  [Standalone Sync Runner: electron/sync/syncRunner.js]            |
|    |-- Invoked by Windows Task Scheduler (build/bin/node.exe)     |
|    |-- Uses .sync.lock (15-min stale window)                      |
|    |-- Reads DPAPI creds (%APPDATA%\Mediblix\.device-auth\...)    |
|    |-- Calls syncService.performBidirectionalSync()               |
+---------------------------+---------------------------------------+
                            | HTTPS (makeRequest / fetch)
                            | Default: https://backend.app.mediblix.com
                            v
+-------------------------------------------------------------------+
|              Mediblix Cloud (cloud/master:backend/)               |
|                                                                   |
|  Expected by Desktop:              Actual on cloud/master:        |
|   - POST /api/sync/auth/token       [NOT IMPLEMENTED]             |
|   - POST /api/sync/push             [NOT IMPLEMENTED]             |
|   - GET  /api/sync/status/:jobId    [NOT IMPLEMENTED]             |
|   - GET  /api/sync/pull             [NOT IMPLEMENTED]             |
|   - POST /api/medagent/hybrid-chat  [NOT IMPLEMENTED]             |
+-------------------------------------------------------------------+
```

---

## 3. Local SQLite Data Inventory (`VERIFIED`)

**Actual DB path:** `%APPDATA%\Mediblix\mediblix.db` (`C:\Users\iamar\AppData\Roaming\Mediblix\mediblix.db`), resolved by `database/paths.js` → `getCanonicalDbPath()`.

| Table | Category | Sync Tracked? | Deletion Tracking |
|---|---|---|---|
| `products` | Business / Inventory | Yes (`sync_status`, `synced_at`) | Tombstone (`product`) |
| `customers` | Business / CRM | Yes (`sync_status`, `synced_at`) | Tombstone (`customer`) |
| `sales` | Business / POS Header | Yes (`sync_status`, `synced_at`) | **None** (`sales` has no delete/tombstone) |
| `sale_items` | Business / POS Lines | Indirectly via `sales` | Cascade on `sales` |
| `suppliers` | Business / Suppliers | Yes (`sync_status`, `synced_at`) | Tombstone (`supplier`) |
| `purchase_orders` | Business / PO Header | Yes (`sync_status`, `synced_at`) | Tombstone (`purchase_order`) |
| `purchase_order_items` | Business / PO Lines | Indirectly via `purchase_orders` | Cascade on `purchase_orders` |
| `sale_returns` | Business / Returns | Column exists (`sync_status`), **NOT synced by `syncService.js`** | None |
| `sale_return_items` | Business / Return Lines | No | Cascade |
| `sale_revisions` | Business / Audit | No | None |
| `import_history` | Business / Bulk Import | No | None |
| `organizations` | Tenant Metadata | No | None |
| `users` | Auth / Sessions | No | None |
| `sync_tombstones` | Sync Metadata | Yes (`sync_status`, `synced_at`) | Self |
| `sync_history` | Sync Telemetry | N/A | N/A |
| `sync_metadata` | Sync Key-Value Cursor | N/A | N/A |
| `app_metadata`, `schema_migrations` | App / Schema State | N/A | N/A |

- **Current local DB state (read-only):** `products: 8 pending`, `customers: 8 pending`, `sales: 8 pending`, `suppliers: 5 pending`, `purchase_orders: 3 pending`, `sale_returns: 2 pending`, `sync_tombstones: 1 pending`, `sync_history: 0 rows`.

---

## 4. Outbound Synchronization Flow (Desktop → Cloud) (`VERIFIED`)

Implemented in `electron/sync/syncService.js`:
1. **`collectPendingChanges(orgId)`** (lines 28–163): Queries `WHERE sync_status = 'pending'` across `products`, `customers`, `sales` (+ `sale_items`), `suppliers`, `purchase_orders` (+ `purchase_order_items`), and `sync_tombstones`. *(Bug: ignores `orgId` parameter.)*
2. **`POST {cloudUrl}/api/sync/push`** (lines 502–515): Sends `{ clientSyncId, changes: { products, customers, sales, suppliers, purchaseOrders }, deletions: tombstones }` with `Authorization: Bearer <token>`. Expects HTTP `200` or `202` with `{ jobId }`.
3. **`GET {cloudUrl}/api/sync/status/{jobId}`** (lines 524–552): Polls every `1000ms` up to `60` attempts (`60s` max) until `status === 'completed'`.
4. **`markLocalRecordsSynced(pending, nowIso)`** (lines 168–220): Updates `sync_status = 'synced', synced_at = nowIso` in a SQLite transaction and clears `pending_client_sync_id`.
- **Excluded from outbound sync:** `sale_returns`, `sale_return_items`, `sale_revisions`, `import_history`, `users`, `organizations`.

---

## 5. Inbound Synchronization Flow (Cloud → Desktop) (`VERIFIED`)

Implemented in `electron/sync/syncService.js`:
1. **Cursor:** Reads `last_cloud_sync_time` from `sync_metadata` (defaults to `'1970-01-01T00:00:00.000Z'`, line 570).
2. **`GET {cloudUrl}/api/sync/pull?lastSyncTime=<ISO>`** (lines 573–577): No pagination parameters (`page`/`limit`).
3. **`applyPulledChanges(changes, defaultOrgId)`** (lines 225–444): Runs inside `runInTransaction()`:
   - Deletes local rows for `tombstones` (`product`, `customer`, `supplier`, `purchase_order` — **`sale` not handled**).
   - Upserts `products`, `customers`, `suppliers` (`ON CONFLICT(_id) DO UPDATE ... WHERE excluded.updated_at >= table.updated_at OR table.sync_status = 'synced'`).
   - Inserts `sales` + `sale_items` via `INSERT OR IGNORE` (local-authoritative).
   - **`purchaseOrders` is NOT ingested** in `applyPulledChanges()`.
4. **Cursor update:** `setSyncMetadata('last_cloud_sync_time', newSyncCursor)` (line 597) only after commit.

---

## 6. API Endpoint Inventory & Desktop vs Cloud Contract Comparison (`VERIFIED`)

| Endpoint Called by Desktop | Caller File & Line | Present in `cloud/master`? | Status |
|---|---|---|---|
| `POST /api/sync/auth/token` | `electron/sync/deviceAuth.js:462` | **No** | **NOT IMPLEMENTED** in `cloud/master` |
| `POST /api/sync/push` | `electron/sync/syncService.js:502` | **No** | **NOT IMPLEMENTED** in `cloud/master` |
| `GET /api/sync/status/:jobId` | `electron/sync/syncService.js:533` | **No** | **NOT IMPLEMENTED** in `cloud/master` |
| `GET /api/sync/pull` | `electron/sync/syncService.js:573` | **No** | **NOT IMPLEMENTED** in `cloud/master` |
| `POST /api/medagent/hybrid-chat` | `backend/services/cloudAIService.js:82` | **No** (`medAgentRoutes.js` has `/chat`, `/alternatives`, `/categories` only) | **NOT IMPLEMENTED** in `cloud/master` |

*(Note: If `https://backend.app.mediblix.com` runs a separate private/AWS branch not yet merged into `cloud/master`, those endpoints are `UNKNOWN` on the live AWS server without live credentials/access.)*

---

## 7. Authentication & Device Registration (`VERIFIED`)

- **Storage (`electron/sync/deviceAuth.js`):** Credentials (`deviceId` matching `^MDEV-[A-F0-9]{12}$`, `enrollmentKey` matching `^mbx_sec_[a-f0-9]{64}$`) are encrypted with Windows DPAPI (`ProtectedData::Protect`, `DataProtectionScope.CurrentUser`) and stored at `%APPDATA%\Mediblix\.device-auth\.device_credentials.enc` with strict `icacls` ACLs (inheritance disabled, CurrentUser + SYSTEM only) and symlink rejection (`assertNotSymlink`).
- **Token Exchange:** `exchangeDeviceToken()` posts `{ deviceId, enrollmentKey, deviceInfo }` to `POST /api/sync/auth/token` and caches the returned JWT **in process memory only** (`memoryTokenCache`), refreshing 10 minutes prior to expiry.
- **Standalone capability:** `syncRunner.js` CAN decrypt DPAPI credentials independently when Electron is closed—**provided** it runs under the same Windows user (`iamar`) and valid credentials + reachable Cloud `/api/sync/auth/token` exist.

---

## 8. Windows Scheduled Sync Architecture & Failure Investigation (`VERIFIED`)

**Observed `schtasks.exe /Query /TN "MediblixNightlySync" /V /FO LIST`:**
- **Task To Run:** `C:\Users\iamar\Mediblix-Desktop\build\bin\node.exe C:\Users\iamar\Mediblix-Desktop\electron\sync\syncRunner.js`
- **Start In:** `C:\Users\iamar\Mediblix-Desktop\electron\sync`
- **Run As User:** `iamar` (`Logon Mode: Interactive only`)
- **Schedule:** Daily at `02:00:00` (30-minute execution limit, `-StartWhenAvailable` when registered via PowerShell)
- **Last Run:** `14-12-2026 02:00:01` → **`Last Result: 1`**

**Why `MediblixNightlySync` returned exit code `1`:**
1. `syncRunner.js:75` opened `C:\Users\iamar\AppData\Roaming\Mediblix\mediblix.db`.
2. `syncRunner.js:79` called `getSyncToken()` → `getOrRefreshDeviceToken()` → `exchangeDeviceToken()` **before** `performBidirectionalSync()` (so no row was written to `sync_history`).
3. `%APPDATA%\Mediblix\mediblix.db` contains test fixture metadata (`sync_device_id: 'MDEV-A1B2C3D4E5F6'`, `sync_cloud_org_id: 'org_test_67890'`), and `cloud/master` lacks `/api/sync/auth/token`. Thus `exchangeDeviceToken()` failed against `https://backend.app.mediblix.com/api/sync/auth/token`.
4. `syncRunner.js:94-97` caught the error, printed to `console.error` (no persistent log file), released `.sync.lock`, and exited with `process.exit(1)`.

---

## 9. Critical Bugs, Risks & Missing Implementations

| Severity | Issue | File & Function | Explanation & Recommended Correction |
|---|---|---|---|
| **Critical** | Cloud `/api/sync/*` & `/api/medagent/hybrid-chat` missing from `cloud/master` | `cloud/master:backend/index.js`, `routes/` | Deploy/merge Cloud sync & hybrid-chat endpoints into `cloud/master` or align Cloud URL/contracts. |
| **High** | Timestamp format mismatch in `applyPulledChanges()` conflict check | `electron/sync/syncService.js:285,336,372` | SQLite `datetime('now')` uses space (`YYYY-MM-DD HH:MM:SS`) while Cloud/JS uses `'T'` (`YYYY-MM-DDTHH:MM:SS.sssZ`). In ASCII, `'T' > ' '`, so Cloud updates always win on the same day. Normalize all timestamps to ISO-8601 UTC (`strftime('%Y-%m-%dT%H:%M:%fZ','now')`). |
| **High** | Foreign-key crash on product tombstone delete | `electron/sync/syncService.js:237-238`, `database/schema.js:158` | `DELETE FROM products WHERE _id = ?` fails with `SQLITE_CONSTRAINT_FOREIGNKEY` if referenced by `sale_items`, rolling back the entire pull transaction. Soft-delete (`deleted_at` / `status`) or handle FK references cleanly. |
| **High** | `sale_returns` & `purchaseOrders` pull not synced | `electron/sync/syncService.js:28-163, 225-444` | `sale_returns` has `sync_status` in schema v3 but is never pushed; `purchaseOrders` is pushed but never pulled. Add `sale_returns` to push and `purchaseOrders` to pull. |
| **Medium** | `syncRunner.js` does not load `.env` files | `electron/sync/syncRunner.js` | Standalone scheduled task ignores `MEDIBLIX_CLOUD_URL` if set in `.env` / `backend/.env`. Load `dotenv` at startup. |
| **Medium** | `collectPendingChanges(orgId)` ignores `orgId` | `electron/sync/syncService.js:28-37` | Queries all rows with `sync_status = 'pending'` without `WHERE organization_id = ?`. Scope queries to `orgId`. |
| **Medium** | No persistent log file for `syncRunner.js` | `electron/sync/syncRunner.js:94` | Errors go only to stdout/stderr (lost when run via Task Scheduler). Append logs to `%APPDATA%\Mediblix\logs\sync.log`. |
| **Medium** | No pagination on `GET /api/sync/pull` | `electron/sync/syncService.js:573` | Large initial pulls on a new device could time out (30s) or hit memory limits. Add cursor/page pagination. |
| **Low** | Task Scheduler `Interactive only` logon mode | `electron/sync/scheduler.js` | Task only runs at 2:00 AM if user `iamar` is logged in. |

---

## 10. Explicit Answers to Final Questions

1. **Is Mediblix Desktop actually connected to Mediblix Cloud?** **No (NOT VERIFIED live / NOT IMPLEMENTED in `cloud/master`).** `cloud/master` has no `/api/sync/*` or `/api/medagent/hybrid-chat` endpoints, and local `sync_history` is empty (`0` syncs).
2. **Which data is uploaded from SQLite to Cloud?** Implemented in `syncService.js`: `products`, `customers`, `sales` (+ `sale_items`), `suppliers`, `purchase_orders` (+ `purchase_order_items`), and `sync_tombstones` (`product`, `customer`, `supplier`, `purchase_order`). (`sale_returns`, `sale_revisions`, `import_history`, `users`, `organizations` are NOT uploaded.)
3. **Which data is downloaded from Cloud to SQLite?** Implemented in `syncService.js`: `products`, `customers`, `suppliers`, `sales` (+ `sale_items`, `INSERT OR IGNORE`), and `tombstones` (`product`, `customer`, `supplier`, `purchase_order`). (`purchase_orders` and `sale_returns` are NOT downloaded.)
4. **Is synchronization one-way or bidirectional?** **Designed as bidirectional** (`performBidirectionalSync`), **partially asymmetric** in implementation (`purchaseOrders` push-only, `sale_returns` un-synced), and **inactive** until Cloud endpoints exist.
5. **Does synchronization work when Desktop is closed?** **Architecturally yes** (`syncRunner.js` runs standalone via `build/bin/node.exe` and reads DPAPI credentials for user `iamar`), **provided** valid device credentials are enrolled, the user is logged into Windows (`Interactive only`), and Cloud endpoints exist.
6. **Is nightly sync correctly implemented?** **Partially.** Registration (`MediblixNightlySync` at 02:00 AM) and `.sync.lock` work, but it lacks `.env` loading, persistent file logging, and interactive-off execution.
7. **Why did the latest scheduled execution return exit code 1?** `syncRunner.js` failed in `exchangeDeviceToken()` (`POST https://backend.app.mediblix.com/api/sync/auth/token`) using test fixture device metadata (`MDEV-A1B2C3D4E5F6`) against a Cloud backend without `/api/sync/auth/token` in `cloud/master`, hitting `process.exit(1)`.
8. **Is there any risk of duplicate records or data loss?** **Yes.** (a) ASCII `'T' > ' '` timestamp comparison can let Cloud overwrite newer local edits on the same day; (b) `DELETE FROM products` on a tombstone can fail on `sale_items` FK and roll back the whole pull; (c) `sale_returns` are never synced.
9. **What Cloud-side changes, if any, are required?** Implement and expose `POST /api/sync/auth/token`, `POST /api/sync/push`, `GET /api/sync/status/:jobId`, `GET /api/sync/pull`, and `POST /api/medagent/hybrid-chat` on `cloud/master` (or confirm their live AWS deployment).
10. **What must be fixed before considering synchronization production-ready?** (1) Deploy/verify Cloud `/api/sync/*` endpoints; (2) Fix ISO-8601 UTC timestamp normalization; (3) Handle `sale_items` FK on product tombstone deletes; (4) Add `sale_returns` push & `purchaseOrders` pull; (5) Add persistent `sync.log` and `dotenv` loading to `syncRunner.js`; (6) Enroll real production device credentials via Device Activation UI.
