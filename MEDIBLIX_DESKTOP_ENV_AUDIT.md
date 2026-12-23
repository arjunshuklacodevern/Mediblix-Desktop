# Mediblix Desktop — Environment Configuration Audit

**Date:** 2026-12-15  
**Mode:** Read-Only Audit (no source, `.env`, `.env.example`, or build files modified; all secrets redacted)  
**Workspace:** `C:\Users\iamar\Mediblix-Desktop` (`feature/mediblix-desktop-final-review`)  

---

## 1. Existing `.env` & `.env.example` Inventory (Values Redacted)

| File | Tracked? | Keys Present | Notes |
|---|---|---|---|
| `frontend/.env` | Ignored | `VITE_BACKEND_URL` | Baked into Vite bundle at build time |
| `frontend/.env.example` | Tracked | `VITE_BACKEND_URL` | `http://localhost:5001` |
| `admin-frontend/.env` | Ignored | `VITE_BACKEND_URL` | Baked into Vite bundle at build time |
| `admin-frontend/.env.example` | Tracked | `VITE_BACKEND_URL` | `http://localhost:5001` |
| `backend/.env` | Ignored | `MONGODB_URI`, `GEMINI_API_KEY`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `PORT`, `NODE_ENV` | Contains legacy MongoDB/admin dev keys (**not** bundled into packaged app) |
| `backend/.env.example` | **Missing** | — | Not present in repo |
| Root `.env` / `.env.example` | **Missing** | — | Not present in repo |

---

## 2. Security & Packaging Checks (`VERIFIED`)

1. **Packaged `.env` exclusion (`package.json` `build`):** `files` and `extraResources` (`backend`, `database`) explicitly include `"!**/.env*"`. **Zero `.env` files are bundled** into `app.asar` or `resources/`.
2. **How packaged Desktop gets runtime config without `.env`:**
   - `electron/backend-supervisor.js` spawns `backend/index.js` with `PORT` (`5001`), `NODE_ENV` (`production`), and `JWT_SECRET` (auto-generated 256-bit hex secret persisted in `%APPDATA%\Mediblix\.jwt_secret` by `database/paths.js`).
   - `electron/main.js` passes `MEDIBLIX_AI_CONTROL_URL`, `MEDIBLIX_AI_CONTROL_TOKEN`, `MEDIBLIX_MODEL_DIR`, `MEDIBLIX_MODEL_CATALOG`, `MEDIBLIX_AI_TIER`, and `MEDIBLIX_AI_HARDWARE`.
   - `frontend/.env` (`VITE_BACKEND_URL`) is **inlined at build time** by Vite into `frontend/dist/assets/*.js` (must **never** hold secrets).
3. **`syncRunner.js` & `electron/main.js` `.env` loading:** Neither calls `dotenv.config()`. Only `backend/index.js` (lines 24–25) calls `dotenv.config()` for root `.env` and `backend/.env`. Thus `MEDIBLIX_CLOUD_URL` in `.env` is **ignored** by standalone `syncRunner.js` unless set in the OS environment.
4. **Hardcoded URLs / Ports:**
   - Local backend port: `5001` (`backend/index.js:128`, `electron/backend-supervisor.js:35`, `frontend/.env.example`).
   - Dev origins: `http://localhost:5173`, `http://localhost:5174` (`electron/main.js:51-52`).
   - Cloud URL fallback: `https://backend.app.mediblix.com` (`electron/sync/deviceAuth.js:27`, `electron/sync/syncService.js:21`, `backend/services/cloudAIService.js:31`).
5. **Device-specific vs shared credentials:** Device enrollment (`deviceId`, `enrollmentKey`) is **per-workstation** and stored DPAPI-encrypted at `%APPDATA%\Mediblix\.device-auth\.device_credentials.enc` (never in `.env` for production).

---

## 3. Complete Desktop Environment Variable Inventory

| Variable | Read By (File & Line) | Req / Opt | Scope | Secret? | Belongs To | Safe Example / Default | If Missing |
|---|---|---|---|---|---|---|---|
| `VITE_BACKEND_URL` | `frontend/src/services/api.js:4`, `AuthStates.jsx`, `MandatoryPasswordChangeModal.jsx`, `admin-frontend/.../adminApiService.js:3-4` | **Required** (build/dev) | Dev & Prod build-time | No | Desktop Frontend | `http://localhost:5001` | Falls back to relative `/api` (breaks `file://` packaged requests) |
| `PORT` | `backend/index.js:128`, `electron/main.js:76`, `electron/backend-supervisor.js:262` | Optional | Dev & Prod | No | Desktop Backend | `5001` | Defaults to `5001` |
| `NODE_ENV` | `backend/index.js:115,131` | Optional | Dev & Prod | No | Desktop Backend | `development` / `production` | Electron supervisor sets automatically |
| `JWT_SECRET` | `database/paths.js:42`, `backend/index.js:31-43`, `authMiddleware.js:10`, `generateToken.js:8`, `tenantHelper.js:9` | Auto-managed | Dev & Prod | **Yes** | Desktop Backend | Auto-generated in `%APPDATA%\Mediblix\.jwt_secret` | Auto-generated & persisted (min 32 chars; halts if invalid) |
| `MEDIBLIX_CLOUD_URL` | `electron/sync/deviceAuth.js:27`, `syncService.js:21`, `syncRunner.js:58,84`, `backend/services/cloudAIService.js:31` | Optional | Dev & Prod | No | Desktop (Sync & MedAgent) | `https://backend.app.mediblix.com` | Defaults to `https://backend.app.mediblix.com` |
| `MEDIBLIX_DB_PATH` / `SQLITE_DB_PATH` | `database/paths.js:22`, `deviceAuth.js:58` | Optional (Test/Override) | Dev / Test | No | Desktop SQLite | *(unset in prod)* | Uses canonical `%APPDATA%\Mediblix\mediblix.db` |
| `MEDIBLIX_AI_TIER` | `electron/main.js:375`, `localAIService.js:49`, `modelManager.js:77` | Optional | Dev & Prod | No | Desktop AI | `lite` | Auto-selected by `hardware-profile.js` |
| `MEDIBLIX_ENABLE_STARTUP_SYNC` | `electron/main.js:441` | Optional | Dev | No | Desktop Electron | `1` (or unset) | Startup sync runs only in packaged builds unless set |
| `GEMINI_API_KEY` | `backend/services/geminiService.js:149,180` | Optional | Dev / Local Override | **Yes** | Desktop AI / Cloud | *(never bundle in installer)* | Direct Gemini calls disabled; invoice parsing uses offline PDF/OCR |
| `GEMINI_MODEL` | `backend/services/geminiService.js:145` | Optional | Dev | No | Desktop AI | `gemini-2.5-flash` | Defaults to built-in model |
| `MEDIBLIX_GEMINI_TIMEOUT_MS`, `MEDIBLIX_GEMINI_MAX_RETRIES`, `MEDIBLIX_GEMINI_RETRY_BASE_MS`, `MEDIBLIX_GEMINI_MAX_RETRY_DELAY_MS` | `aiProvider.js:26`, `geminiService.js:176-178` | Optional | Dev & Prod | No | Desktop AI | `20000`, `2`, `400`, `4000` | Built-in defaults used |
| `MEDIBLIX_CLOUD_TIMEOUT_MS` | `cloudAIService.js:32` | Optional | Dev & Prod | No | Desktop MedAgent | `8000` | Defaults to `8000` ms |
| `MEDIBLIX_OFFLINE_OCR_TIMEOUT_MS` | `offlineInvoiceParser.js:27` | Optional | Dev & Prod | No | Desktop OCR | `25000` | Defaults to `25000` ms |
| `MEDIBLIX_SCAN_OCR`, `MEDIBLIX_LOCAL_AI*`, `MEDIBLIX_MODEL_*` | `localAIService.js`, `modelManager.js`, `aiProvider.js` | Internal / Optional | Dev & Prod | Token (runtime) | Desktop Electron↔Backend | Set internally by `electron/main.js` | Built-in defaults / disabled if no local server |
| `MEDIBLIX_DEVICE_ID`, `MEDIBLIX_ENROLLMENT_KEY`, `MEDIBLIX_SYNC_TOKEN` | `deviceAuth.js:407`, `syncRunner.js:52` | Optional (Test/Override) | Test / CI | **Yes** | Desktop Sync | *(never put in `.env`)* | Uses DPAPI `.device_credentials.enc` |
| `MEDIBLIX_CREDENTIALS_DIR`, `MEDIBLIX_CREDENTIALS_FILE`, `MEDIBLIX_TEST_WINDOWS_*` | `deviceAuth.js:56,73,96,99` | Test-only | Test | No | Desktop Sync Tests | *(unset)* | Uses `%APPDATA%\Mediblix\.device-auth` & `whoami.exe` |
| `MANAGER_EMAIL` / `ADMIN_EMAIL` | `database/db.js:204` | Legacy / Optional | Dev / Test | No | Desktop DB | *(unset)* | First-run Manager Setup UI creates manager |

---

## 4. Proposed Safe `.env.example` Templates

### Desktop `frontend/.env.example` & `admin-frontend/.env.example` (already present)
```env
VITE_BACKEND_URL=http://localhost:5001
```

### Proposed Desktop `backend/.env.example` (for local development only; never bundled)
```env
# Mediblix Desktop Local Backend (Development Template)
PORT=5001
NODE_ENV=development

# Cloud Sync & Hybrid MedAgent endpoint
MEDIBLIX_CLOUD_URL=https://backend.app.mediblix.com

# Optional: Leave unset to auto-generate & persist in %APPDATA%/Mediblix/.jwt_secret
# JWT_SECRET=replace_with_64_char_random_hex_for_dev_only

# Optional: Direct Gemini key for local dev invoice parsing (NEVER ship in packaged builds)
# GEMINI_API_KEY=
```

---

## 5. Cloud Backend Environment Variables (`cloud/master:backend/`)

Observed on `cloud/master` (must remain strictly on the Cloud server, **never** in Desktop):
- `MONGODB_URI` (Cloud MongoDB connection string — secret)
- `JWT_SECRET` (Cloud JWT signing secret — secret)
- `GEMINI_API_KEY` (Cloud AI / MedAgent Gemini key — secret)
- `ADMIN_EMAIL`, `ADMIN_PASSWORD` (Cloud bootstrap admin — secret)
- `FRONTEND_URL`, `ADMIN_URL` (Cloud CORS/redirect origins)
- `PORT`, `NODE_ENV`

---

## 6. Configuration Notes for Packaged Desktop Builds

1. **No `.env` changes needed for packaged SQLite/Express/JWT:** `backend-supervisor.js` + `database/paths.js` handle `PORT`, `NODE_ENV`, and `JWT_SECRET` automatically.
2. **Build-time prerequisite:** `frontend/.env` (`VITE_BACKEND_URL=http://localhost:5001`) **must** exist before running `npm run build:frontend` / `npm run pack`, otherwise `file://` production builds fall back to `/api` and fail to reach `127.0.0.1:5001`.
3. **Standalone `syncRunner.js`:** If a non-default `MEDIBLIX_CLOUD_URL` is needed in packaged/scheduled runs, either set it as a Windows user environment variable or add `dotenv` loading to `syncRunner.js` (not needed if using default `https://backend.app.mediblix.com`).
