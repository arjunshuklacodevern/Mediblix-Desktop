# Mediblix Desktop — Complete Data Synchronization Audit

**Date:** 2026-12-21  
**Mode:** Read-Only Technical Audit  
**Workspace:** `C:\Users\iamar\Mediblix-Desktop` (`feature/mediblix-desktop-final-review`)  
**Cloud Repository Inspected:** `cloud/master`, `cloud/main`, `cloud/arjun` (`https://github.com/codevern-org/Mediblix.git`)  

---

## 1. Current Architecture Diagram

```text
+-----------------------------------------------------------------------+
|                    Mediblix Desktop (Windows)                         |
|                                                                       |
|  [Electron Main: electron/main.js]                                    |
|    |-- Spawns Express (backend/index.js on 127.0.0.1:5001)            |
|    |-- IPC: device:get-status / device:activate -> deviceAuth.js      |
|    |-- Registers Windows Task: MediblixNightlySync (02:00 AM)         |
|    |-- Startup sync (5s after ready; BUG: process.type === 'browser') |
|                                                                       |
|  [Express Backend + SQLite: %APPDATA%\Mediblix\mediblix.db]           |
|    |-- Repositories (database/repositories/*.js)                      |
|    |     -> Sets sync_status='pending', writes sync_tombstones        |
|                                                                       |
|  [Standalone Runner: electron/sync/syncRunner.js]                     |
|    |-- Run by Task Scheduler via build/bin/node.exe                   |
|    |-- Acquires .sync.lock (15-min stale threshold)                   |
|    |-- Calls deviceAuth.getOrRefreshDeviceToken() -> DPAPI            |
|    |-- Calls syncService.performBidirectionalSync()                   |
+-----------------------------------+-----------------------------------+
                                    | HTTPS (makeRequest, 30s timeout)
                                    | Default: https://backend.app.mediblix.com
                                    v
+-----------------------------------------------------------------------+
|                  Mediblix Cloud (cloud/master & cloud/arjun)          |
|                                                                       |
|  Expected by Desktop:              Actual in Cloud Repository:        |
|   - POST /api/sync/auth/token       [NOT PRESENT in cloud/master]     |
|   - POST /api/sync/push             [NOT PRESENT in cloud/master]     |
|   - GET  /api/sync/status/:jobId    [NOT PRESENT in cloud/master]     |
|   - GET  /api/sync/pull             [NOT PRESENT in cloud/master]     |
|   (feature/cloud-sync-integration not present in local/cloud refs)    |
+-----------------------------------------------------------------------+
```

---

## 2. Complete Push Workflow (Desktop → Cloud)

Implemented in `electron/sync/syncService.js`:
1. **Change Detection:** Repositories (`productRepository.js`, `customerRepository.js`, `supplierRepository.js`, `purchaseOrderRepository.js`, `saleRepository.js`) set `sync_status = 'pending'` on inserts/updates and call `baseRepository.recordTombstone()` on deletes.
2. **Collection (`collectPendingChanges(orgId)`, lines 28–163):** Queries `WHERE sync_status = 'pending'` across `products`, `customers`, `sales` (+ `sale_items`), `suppliers`, `purchase_orders` (+ `purchase_order_items`), and `sync_tombstones`. *(Bug: ignores `orgId`.)*
3. **Authentication (`deviceAuth.getOrRefreshDeviceToken()`):** Exchanges DPAPI-encrypted `{ deviceId, enrollmentKey }` at `POST {cloudUrl}/api/sync/auth/token` for an in-memory JWT.
4. **Push (`performBidirectionalSync()`, lines 502–515):** Sends `POST {cloudUrl}/api/sync/push` with `{ clientSyncId, changes, deletions }`.
5. **Ack & Poll (lines 521–552):** Expects HTTP `200`/`202` + `jobId`, then polls `GET {cloudUrl}/api/sync/status/:jobId` every 1s up to 60s until `status === 'completed'`.
6. **Local Confirmation (`markLocalRecordsSynced()`, lines 168–220):** Updates `sync_status = 'synced', synced_at = nowIso` in a SQLite transaction and clears `pending_client_sync_id` (reused across retries for idempotency).

---

## 3. Complete Pull Workflow (Cloud → Desktop)

Implemented in `electron/sync/syncService.js`:
1. **Cursor (`line 570`):** Reads `last_cloud_sync_time` from `sync_metadata` (defaults to `'1970-01-01T00:00:00.000Z'`).
2. **Request (`lines 573–577`):** `GET {cloudUrl}/api/sync/pull?lastSyncTime=<ISO>` (no pagination).
3. **Apply (`applyPulledChanges(changes, defaultOrgId)`, lines 225–444):** Inside `runInTransaction()`:
   - Deletes local rows for Cloud `tombstones` (`product`, `customer`, `supplier`, `purchase_order`).
   - Upserts `products`, `customers`, `suppliers` (`ON CONFLICT(_id) DO UPDATE ... WHERE excluded.updated_at >= table.updated_at OR table.sync_status = 'synced'`).
   - Inserts `sales` (+ `sale_items`) with `INSERT OR IGNORE` (local-authoritative).
4. **Cursor Update (`line 597`):** Calls `setSyncMetadata('last_cloud_sync_time', newSyncCursor)` after transaction commit.

---

## 4. Entity Synchronization Matrix

| Entity | Push | Pull | Delete Sync | Conflict Handling | Status |
|---|---|---|---|---|---|
| **Products** | Yes (`syncService.js:32`) | Yes (`ON CONFLICT(_id) DO UPDATE`, `line 256`) | Push & Pull (`product` tombstone) | Last-write-wins (`excluded.updated_at >= products.updated_at` or `sync_status='synced'`) | **Implemented (Desktop-only)** |
| **Customers** | Yes (`line 63`) | Yes (`ON CONFLICT(_id) DO UPDATE`, `line 322`) | Push & Pull (`customer` tombstone) | Last-write-wins (`updated_at` / `sync_status='synced'`) | **Implemented (Desktop-only)** |
| **Sales** | Yes (`line 78`) | Insert-only (`INSERT OR IGNORE`, `line 394`) | **No** (no delete/tombstone) | Local-authoritative (never overwritten on pull) | **Partial (No delete/update pull)** |
| **Sale Items** | Yes (nested in `sales`, `line 80`) | Insert-only (nested in `sales`, `line 416`) | Cascade on `sales` | Local-authoritative | **Partial** |
| **Suppliers** | Yes (`line 111`) | Yes (`ON CONFLICT(_id) DO UPDATE`, `line 360`) | Push & Pull (`supplier` tombstone) | Last-write-wins (`updated_at` / `sync_status='synced'`) | **Implemented (Desktop-only)** |
| **Purchase Orders** | Yes (`line 122`) | **No** (missing in `applyPulledChanges`) | Push & Pull (`purchase_order` tombstone) | Push-only | **Partial (No Pull)** |
| **Purchase Order Items** | Yes (nested in `purchaseOrders`, `line 124`) | **No** | Cascade on `purchase_orders` | Push-only | **Partial (No Pull)** |
| **Sale Returns** | **No** (`sync_status` column exists in `schema.js:318`, never queried) | **No** | **No** | None | **Not Implemented** |
| **Tombstones** | Yes (`sync_tombstones`, `line 148`) | Yes (`changes.tombstones`, `line 233`) | Self | Hard `DELETE` in SQLite (FK risk) | **Partial (FK bug on `products`)** |

---

## 5. Automatic Sync Behavior

- **While Desktop is open:** Runs **only once** 5 seconds after `app.whenReady()` (`electron/main.js:441-448`) in packaged builds (or if `MEDIBLIX_ENABLE_STARTUP_SYNC` is set).
- **Manual sync ("Sync Now"):** **Not implemented** (no UI button or IPC channel in `preload.js`).
- **Online reconnect trigger:** **Not implemented** (no network online listener).
- **Background interval:** **Not implemented** (no `setInterval`).
- **When Desktop is closed:** Windows Task Scheduler (`MediblixNightlySync`) runs `build/bin/node.exe electron/sync/syncRunner.js` daily at `02:00:00` (`Logon Mode: Interactive only` — requires user `iamar` logged in).
- **Concurrent execution guard:** `.sync.lock` in `%APPDATA%\Mediblix\` (15-minute stale expiry, `syncRunner.js:23-37`).
- **Sync logs persisted:** `sync_history` SQLite table logs runs *after* `performBidirectionalSync()` starts, **but `syncRunner.js` has no persistent file log** for auth/startup errors.

---

## 6. Nightly Sync Failure Investigation (`02:00 AM` Console Window)

Observed `schtasks.exe /Query /TN "MediblixNightlySync" /V /FO LIST`:
- **Task To Run:** `C:\Users\iamar\Mediblix-Desktop\build\bin\node.exe C:\Users\iamar\Mediblix-Desktop\electron\sync\syncRunner.js`
- **Last Run:** `14-12-2026 02:00:01` → **`Last Result: 1`**

**Why the console window shows only two lines and vanishes with no further output:**
1. `build/bin/node.exe` is a console-subsystem executable, so Windows opens a visible terminal window at 2:00 AM.
2. `syncRunner.js:63` prints `[SyncRunner] Starting Mediblix data synchronization...`.
3. `syncRunner.js:75` calls `initDatabase()`, printing `[DB] Opening SQLite database: ...\Mediblix\mediblix.db`.
4. `syncRunner.js:79` calls `getSyncToken(db)` → `deviceAuth.exchangeDeviceToken()` → `makeRequest('https://backend.app.mediblix.com/api/sync/auth/token')` (30s timeout).
5. Because `%APPDATA%\Mediblix\mediblix.db` holds test credentials (`MDEV-A1B2C3D4E5F6`) and `https://backend.app.mediblix.com` is unreachable / lacks `/api/sync/auth/token` in `cloud/master`, `exchangeDeviceToken()` throws **before** `performBidirectionalSync()` can write to `sync_history` (which currently has `0` rows).
6. `syncRunner.js:94-97` prints the error to `console.error` and **immediately calls `process.exit(1)`**, closing the window instantaneously so no error output can be seen or saved.

---

## 7. Cloud API Compatibility (`cloud/master`, `cloud/main`, `cloud/arjun`)

- `cloud/master`, `cloud/main`, and `cloud/arjun` contain **zero** `/api/sync/auth/token`, `/api/sync/push`, `/api/sync/status/:jobId`, or `/api/sync/pull` routes, controllers, or Redis/BullMQ workers.
- `feature/cloud-sync-integration` is not present in local or `cloud` remote refs.
- Live probes to `https://backend.app.mediblix.com` timed out after 8s.

---

## 8. Data Integrity & Confirmed Bugs

| Severity | Bug / Risk | File & Function |
|---|---|---|
| **Critical** | Cloud `/api/sync/*` endpoints absent from `cloud/master` | `cloud/master:backend/index.js` |
| **Critical** | Startup sync in `electron/main.js:444` runs `syncRunner.run()` inside `process.type === 'browser'`, where `syncUtils.js:69,82` stubs out `getSyncMetadata`/`setSyncMetadata` to `null`/no-op | `electron/main.js:444`, `electron/sync/syncUtils.js:69,82` |
| **High** | Timestamp format mismatch: SQLite `datetime('now')` (`YYYY-MM-DD HH:MM:SS`) vs ISO-8601 (`YYYY-MM-DDTHH:MM:SS.sssZ`) causes Cloud updates to always win on the same day (`'T' > ' '`) | `electron/sync/syncService.js:285,336,372` |
| **High** | Product tombstone `DELETE FROM products WHERE _id = ?` fails with `SQLITE_CONSTRAINT_FOREIGNKEY` when referenced by `sale_items`, rolling back the entire pull | `electron/sync/syncService.js:237-238`, `database/schema.js:158` |
| **High** | `sale_returns` never pushed; `purchase_orders` never pulled | `electron/sync/syncService.js:28-163, 225-444` |
| **Medium** | `syncRunner.js` never loads `.env` (`dotenv`), ignores `MEDIBLIX_CLOUD_URL` in `.env`, and writes no persistent `sync.log` | `electron/sync/syncRunner.js` |
| **Medium** | `collectPendingChanges(orgId)` ignores `orgId` filter; `pull` lacks pagination | `electron/sync/syncService.js:28-37, 573` |
| **Low** | Nightly task uses `Interactive only` logon mode and visible `node.exe` console window | `electron/sync/scheduler.js` |

---

## 9. Exact Changes Required for Reliable Bidirectional Sync

1. **Cloud backend:** Implement/deploy `POST /api/sync/auth/token`, `POST /api/sync/push`, `GET /api/sync/status/:jobId`, and `GET /api/sync/pull` against Cloud MongoDB.
2. **Desktop `electron/main.js`:** Run startup/periodic sync in a child `node.exe` process (not inside Electron's `browser` process) so `better-sqlite3` ABI and `syncUtils.js` metadata work properly.
3. **Desktop `syncService.js`:** Normalize all timestamps to ISO-8601 UTC (`strftime('%Y-%m-%dT%H:%M:%fZ','now')`), handle FK-safe soft-deletes for `products`, add `sale_returns` push and `purchase_orders` pull, scope `collectPendingChanges` by `orgId`, and add `pull` pagination.
4. **Desktop `syncRunner.js` & `scheduler.js`:** Load `dotenv`, write persistent logs to `%APPDATA%\Mediblix\logs\sync.log`, and hide the console window (`windowsHide` / `wscript` or background runner).
5. **UX:** Add a manual "Sync Now" IPC + online-reconnect trigger, and enroll real production device credentials via Device Activation.
