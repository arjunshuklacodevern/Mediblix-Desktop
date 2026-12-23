# Mediblix Desktop — Developer Readiness Audit

**Date:** 2026-12-13  
**Audited Workspace:** `C:\Users\iamar\Mediblix-Desktop` (branch `feature/mediblix-desktop-final-review`)  
**Published Snapshot Compared:** `cloud/master` (`a4008cb` → `desktop/`, 372 files)  
**Environment Observed:** Windows 10/11 (`10.0.26300`), Node.js `v24.14.1`, npm `11.11.0`

---

## 1. Executive Summary

A new developer **can** run, test, and build Mediblix Desktop from this codebase, **provided** they install `backend` dependencies (`npm install --prefix backend`) and supply `build/bin/node.exe` for `electron-builder` packaging. However, the existing `README.md` omits `backend` dependency installation, still describes MongoDB as active, and does not document `build/bin/node.exe` or `backend` environment variables—creating avoidable onboarding blockers for a fresh clone.

---

## 2. Existing README & Documentation Quality

- **[README.md](file:///c:/Users/iamar/Mediblix-Desktop/README.md)** — **Outdated / Incomplete**:
  - Lists `npm install`, `npm install --prefix frontend`, and `npm install --prefix admin-frontend`, **omitting `npm install --prefix backend`**.
  - Describes `backend/` as `Express + MongoDB backend (reference & dev API)` (`line 21`) and states `Full offline SQLite operation is staged for the subsequent phase` (`line 107`), whereas MongoDB has been removed and SQLite is the live primary store.
  - Lists `Mediblix Setup 1.0.0.exe (~92 MB)` (`line 27`), whereas the actual installer is `~170.5 MB`.
  - Automated verification section (`line 77`) only lists `node electron/runner.js electron/verify-runtime.js`.
- **[admin-frontend/SETUP.md](file:///c:/Users/iamar/Mediblix-Desktop/admin-frontend/SETUP.md)** & **[frontend/README.md](file:///c:/Users/iamar/Mediblix-Desktop/frontend/README.md)** — Present, basic Vite templates.
- **[database/MIGRATION_PLAN.md](file:///c:/Users/iamar/Mediblix-Desktop/database/MIGRATION_PLAN.md)** & **[docs/AI_OFFLINE_TEST_REPORT.md](file:///c:/Users/iamar/Mediblix-Desktop/docs/AI_OFFLINE_TEST_REPORT.md)** — Detailed architecture and offline AI documentation.

---

## 3. Required Setup Commands (Actual Prerequisites)

For a fresh clone of `desktop/` (or `Mediblix-Desktop`):

```bash
# 1. Install dependencies in all 4 packages
npm install
npm install --prefix backend
npm install --prefix frontend
npm install --prefix admin-frontend

# 2. Create env files from templates (required for frontend dev/build)
# frontend/.env       <- copy from frontend/.env.example (VITE_BACKEND_URL=http://localhost:5001)
# admin-frontend/.env <- copy from admin-frontend/.env.example (VITE_BACKEND_URL=http://localhost:5001)
# backend/.env        <- optional (PORT=5001, MEDIBLIX_CLOUD_URL, GEMINI_API_KEY)

# 3. Run combined development mode (Vite :5173 + :5174 + Electron + Express :5001)
npm run dev

# 4. Build frontends & package Windows app
npm run build:frontend
npm run pack   # requires build/bin/node.exe on Windows per package.json extraResources
```

---

## 4. Dependency & Native Module Readiness

- **Root (`package.json`)**: `electron@^33.3.1`, `electron-builder@^25.1.8`, `concurrently@^8.2.2`, `wait-on@^8.0.3`.
- **Backend (`backend/package.json`)**: `express@^5.2.1`, `better-sqlite3@^13.2.0`, `bcryptjs@^3.0.3`, `jsonwebtoken@^9.0.3`, `pdf-parse@^2.4.5`, `pdfkit@^0.17.2`, `exceljs@^4.4.0`, `cors@^2.8.6`, `dotenv@^17.2.4`.
- **Frontend (`frontend/package.json`)**: React `^19.2.0`, Vite `^7.2.4`, Tailwind CSS `^4.1.17`, `axios`, `recharts`, `lucide-react`, `jspdf`.
- **Native module (`better-sqlite3@13.2.0`)**: Verified `RESOLVED_OK: function` with prebuilt N-API binaries under `backend/node_modules/better-sqlite3/prebuilds/` (including `win32-x64.node`, `darwin-arm64.node`, `linux-x64.node`)—no local C++ compilation required on supported platforms.
- **Runtime binaries**: `build/runtime/win32-x64/llama-server.exe` and DLLs are tracked in Git; `build/bin/node.exe` (`91.4 MB`) is gitignored (`build/bin/`).
- **Hardcoded paths**: Zero hardcoded developer paths in application source (`git grep -i "iamar"` matched only `IMPLEMENTATION_STATUS.md` lines 4–5).

---

## 5. Local Development Execution Results (Isolated `APPDATA`)

Verified via combined `npm run dev` with `APPDATA=C:\Users\iamar\AppData\Local\Temp\mediblix-dev-audit-appdata` and `ELECTRON_RUN_AS_NODE` unset:

| Check | Result |
|---|---|
| Frontend Vite server (`http://localhost:5173/`) | **PASS** (`200`) |
| Admin Vite server (`http://localhost:5174/`) | **PASS** (`200`) |
| Electron + Backend (`http://127.0.0.1:5001/api/health`) | **PASS** (`200`, `status: "healthy"`, `database: "sqlite"`, `mode: "local-first"`) |
| SQLite initialization (`mediblix.db` in isolated `APPDATA`) | **PASS** (`DB_INITIALIZED: true`) |
| Manager Setup (`POST /api/users/setup-manager`) | **PASS** (`201`, JWT returned) |
| Inventory creation (`POST /api/products`) | **PASS** (`201`) |
| MedAgent local inventory query (`local-db`) | **PASS** (`200`, `currentStock: 25`) |
| MedAgent built-in app guidance (`app_guidance`) | **PASS** (`200`, `navigateTo: "/billing"`) |
| Clean shutdown & port `5001` release | **PASS** (`PORT_5001_AFTER_SHUTDOWN: false`) |

---

## 6. Automated Testing & Build Readiness

- **Frontend production build (`npm run build:frontend`)**: Previously verified **PASS** (exit `0`, `dist/index.html 0.88 kB` with `<meta>` CSP and `./theme-init.js`).
- **Windows packaging (`electron-builder --win nsis`)**: Previously verified **PASS** (exit `0`, `Mediblix Setup 1.0.0.exe` `178,743,155` bytes).
- **Test coverage & gaps**:
  - Core suites (`test_database`, `test_repositories`, `test_onboarding`, `test_auth_and_products`, `test_customers_and_sales`, `test_suppliers_and_orders`, `test_invoice_modify_and_return`, `test_first_run_manager_setup`, `test_offline_and_mongo_removal`, `test_jwt_secret_persistence`, `test_bidirectional_sync`, `test_external_url_security`, `test_hardware_profile`, `test_backend_supervisor`, `hybrid_offline_chat.test.js`, `test_invoice_parsing_resilience.js`, `test_ai_online_offline.js`) all pass.
  - **Limitation**: `npm test` in root `package.json` omits `hybrid_offline_chat.test.js`, `test_invoice_parsing_resilience.js`, `test_external_url_security.js`, `test_first_run_manager_setup.js`, and `test_invoice_modify_and_return.js`, and includes `test_device_auth.js` / `test_scheduler.js` which require non-sandboxed Windows ACL / Task Scheduler RPC access.

---

## 7. GitHub Publication Consistency

- `cloud/master` (`a4008cb`) contains `desktop/` with **372** tracked files matching the local Desktop workspace (excluding gitignored `.env*`, `node_modules/`, `dist/`, `dist-electron/`, `build/bin/`, `*.db*`, `INITIAL_MANAGER_CREDENTIALS.bin`, and `docs/Mediblix-Desktop.code-workspace`).

---

## 8. New Developer Blockers & Recommended Fixes

| Severity | Finding | Evidence | Recommended Fix |
|---|---|---|---|
| **P1** | `README.md` omits `npm install --prefix backend` and describes MongoDB as active | [README.md](file:///c:/Users/iamar/Mediblix-Desktop/README.md#L21-L39) | Update `README.md` to include `npm install --prefix backend`, accurate SQLite architecture, and current test/build commands. |
| **P1** | `package.json` `extraResources` requires gitignored `build/bin/node.exe` | [package.json](file:///c:/Users/iamar/Mediblix-Desktop/package.json#L67-L70), [.gitignore](file:///c:/Users/iamar/Mediblix-Desktop/.gitignore#L32) | Either document how to populate `build/bin/node.exe` before `npm run pack`/`dist`, or remove the hard `extraResources` requirement and rely on `backend-supervisor.js`'s `ELECTRON_RUN_AS_NODE=1` fallback. |
| **P2** | Missing `backend/.env.example` template | `Test-Path backend/.env.example` → `False` | Add `backend/.env.example` documenting `PORT`, `MEDIBLIX_CLOUD_URL`, and optional `GEMINI_API_KEY`. |
| **P2** | Root `npm test` omits newer Phase 1 test suites | [package.json](file:///c:/Users/iamar/Mediblix-Desktop/package.json#L34) | Add `hybrid_offline_chat.test.js`, `test_invoice_parsing_resilience.js`, `test_external_url_security.js`, `test_first_run_manager_setup.js`, and `test_invoice_modify_and_return.js` to `package.json` scripts. |
| **P3** | `IMPLEMENTATION_STATUS.md` mentions local path `C:\Users\iamar\...` | [IMPLEMENTATION_STATUS.md](file:///c:/Users/iamar/Mediblix-Desktop/IMPLEMENTATION_STATUS.md#L4-L5) | Replace machine-specific path references with generic repo-relative paths when convenient. |
| **INFO** | `better-sqlite3@13.2.0` ships N-API prebuilds (`prebuilds/*.node`) | `backend/node_modules/better-sqlite3/prebuilds/` | No C++ build toolchain needed for standard Windows/macOS/Linux installs. |
