# Mediblix Desktop — GST Parity (Option B) Independent QA Report

**Date:** 2026-12-23  
**Author:** Agent 3 (Independent QA, Testing, Screenshots & Documentation Engineer)  
**Mode:** Production edits **frozen** (G1 + G2 complete). Zero production source files, `package.json`, `.env`, or `C:\Users\iamar\AppData\Roaming\Mediblix\` were modified or accessed.

---

## 1. Executive Summary

- **Automated regression suites:** **6/6 passed** (exit code `0`).
- **Frontend production build:** `npm --prefix frontend run build` **passed** (exit code `0`, `22.95s`, `2683 modules`).
- **Independent E2E GST parity script:** **55 passed, 7 failed** — ALL 7 failures point to **one confirmed high-severity backend bug**:
  - **`POST /api/products` (`backend/controllers/productController.js`) does not destructure, validate, or forward `gstPercent` to `productRepository.create(...)`.** Valid rates `0, 5, 12, 18, 28` silently round-trip as `null`, and invalid rates `-5` and `35` return HTTP `201` instead of `400`.
- **All other GST Parity areas passed 100%:** Migration v4→v5 upgrade preserving legacy `sales`/`sale_items` as `NULL`, `gstReporting.js` ↔ `gstMath.js` exact parity & odd-paise split, mixed-rate checkout & spoofed `lineTotal` override, `extraCharges` isolation, inclusive `IGST`, proportional return GST reversal with immutable original invoice tax, `modifyInvoice` using saved snapshot & keeping legacy `NULL`, `fromDate`/`toDate` filtering & `400` validation, and PDF rendering (`%PDF-`, `Rs.`, zero garbled `₹`, `CGST/SGST`, `IGST`, `"Unavailable"`).
- **Isolated Electron dark-theme screenshots:** **3/3 saved** in `docs/pos-ui-evidence/after/` (`GST-001`, `GST-002`, `GST-003`).

---

## 2. Automated Regression Suite Results

| Command | Exit Code | Result |
| :--- | :---: | :--- |
| `node database/tests/test_database.js` | `0` | **7/7 suites passed** (incl. migration v5 columns, v3→v5 upgrade, concurrency & rollback) |
| `node database/tests/test_repositories.js` | `0` | **7/7 suites passed** |
| `node backend/tests/test_customers_and_sales.js` | `0` | **62 passed, 0 failed** |
| `node backend/tests/test_invoice_modify_and_return.js` | `0` | **40 passed, 0 failed** |
| `node backend/tests/test_auth_and_products.js` | `0` | **45 passed, 0 failed** |
| `node --test frontend/tests/draft_isolation.test.js` | `0` | **11 passed, 0 failed** (306.84 ms) |

---

## 3. Production Frontend Build

- **Command:** `npm --prefix frontend run build`
- **Exit Code:** `0`
- **Duration:** `22.95s`
- **Output:** `dist/index.html` (`0.88 kB`), `dist/assets/index-C_miifTp.css` (`105.33 kB`), `dist/assets/index-DxaZgSdG.js` (`2,015.25 kB`).
- **Pre-existing warnings only:** Vite >500 kB chunk warning and `theme-init.js` non-module script notice.

---

## 4. Independent E2E GST Parity Verification Results

Executed from a `%TEMP%` script with isolated `APPDATA`, `MEDIBLIX_DB_PATH`, and fresh SQLite databases (all deleted in `finally`).

| Area | Status | Summary |
| :--- | :---: | :--- |
| 1. Migration v4 → v5 Upgrade Safety | **PASS (5/5)** | Applied real `MIGRATIONS.slice(0, 4)` → seeded legacy sale → upgraded via `initDatabase()`. Legacy `sales.gst_amount`, `subtotal_amount`, `cgst_amount`, `sgst_amount`, `igst_amount`, and `sale_items.gst_percent` all stayed `NULL`. |
| 2. Frontend `gstReporting.js` vs Backend `gstMath.js` | **PASS (13/13)** | Exact match across Exclusive 18%, Inclusive 18%, Odd-paise split 5% & 12% qty 3, IGST 18%, 0% GST, and `null` GST. `cgst + sgst === gst` verified. `calculateInvoiceTax()` returns `available: false` / `"Unavailable"` for legacy rows. |
| 3. Product-Specific GST Rates (`POST /api/products`) | **FAIL (7/14)** | **CONFIRMED BUG:** `0, 5, 12, 18, 28` all persisted as `null`; `-5` and `35` accepted with HTTP `201`. (`productController.js` lines 42–81 omit `gstPercent` destructuring, validation, and repo pass-through.) |
| 4. Mixed-Rate Invoice + Spoofed `lineTotal` + `extraCharges` | **PASS (8/8)** | Items at `5%` + `12%` (10% disc) + `18%` + `extraCharges: 50` + spoofed `totalAmount: 1, gstAmount: 0, lineTotal: 1`. Server computed `subtotalAmount=390`, `gstAmount=38.8`, `cgst=19.4`, `sgst=19.4`, `extraCharges=50`, `totalAmount=478.8`, `taxAvailable=true`. |
| 5. Inclusive `IGST` Invoice | **PASS (4/4)** | `118 @ 18%` inclusive IGST → `subtotalAmount=100`, `gstAmount=18`, `igstAmount=18`, `cgstAmount=0`, `sgstAmount=0`, `totalAmount=118`. |
| 6. Proportional Return GST Reversal | **PASS (3/3)** | Partial return of 1 unit (`Med GST 5`, qty 2 → return 1) succeeded with `refundAmount=105` (proportional GST included). Original invoice `subtotalAmount=390` and `gstAmount=38.8` remained **immutable**. |
| 7. `modifyInvoice` Recomputes Tax & Legacy Stays `NULL` | **PASS (4/4)** | IGST sale qty 1 → 2 recomputed from saved snapshot (`subtotalAmount=200`, `igstAmount=36`, `totalAmount=236`). Legacy NULL-tax sale qty 2 → 3 kept `taxAvailable=false` and `gstAmount=null`. |
| 8. Date Filtering (`fromDate` / `toDate`) | **PASS (3/3)** | Jan range returned only `Inv-LEG99`; invalid `fromDate` → `400`; inverted range → `400`. |
| 9. Invoice PDF Rendering | **PASS (7/7)** | Valid `%PDF-` header on all 3 PDFs. Uses `Rs.` with zero garbled `₹`. Mixed PDF shows `CGST`/`SGST` `19.40`; IGST PDF shows `IGST` `36.00`; Legacy PDF shows `GST Breakdown Unavailable`. |

**Total E2E GST parity assertions:** **55 passed, 7 failed** (all 7 from Defect #1 below).

---

## 5. Isolated Electron Dark-Theme Screenshots

Captured via `electron.exe v33.4.11 --no-sandbox --disable-gpu-sandbox` at `1440×900` (`1899×986` DPR-scaled PNGs) against freshly built `frontend/dist/` with isolated `APPDATA`, `MEDIBLIX_DB_PATH`, and `--user-data-dir` in `%TEMP%`.

**GST-001: POS Controls, Per-Item GST Dropdowns (`12%` / `5%`), `Rate/Pack` Header & GST Bar (Dark Theme)**  
![GST-001 POS Controls Dark](./pos-ui-evidence/after/GST-001-pos-controls-dark.png)

**GST-002: Audits & Reports — `Invoices GST Audit Log` Showing Legacy `"Unavailable"` Banner & Badge (Dark Theme)**  
![GST-002 Audits GST Compliance Dark](./pos-ui-evidence/after/GST-002-audits-gst-compliance-dark.png)

**GST-003: Returns Tab Dark-Mode Search Input Contrast Fix (Dark Theme)**  
![GST-003 Returns Dark Contrast](./pos-ui-evidence/after/GST-003-returns-dark-contrast.png)

*(Note on `GST-002`: the QA seed passed `customer` instead of `customerId` to `saleRepository.createSale` for the two v5 sample invoices, so only the legacy `Inv-LEG01` row appeared in the table — verifying the `"Unavailable"` warning banner, KPI cards, and table row badges in dark mode.)*

---

## 6. Defects Found

### High Severity (Blocks Option B Release)
1. **`POST /api/products` drops `gstPercent` and skips validation (`backend/controllers/productController.js`, lines 42–81):**
   - `createProduct` does not destructure `gstPercent` from `req.body`, validate `[0, 28]` (or `null`), or pass it to `productRepository.create(...)`.
   - Impact: Users creating products via the API/UI cannot save product-specific GST rates (`0/5/12/18/28`) — they silently become `null`, and invalid values (`-5`, `35`) succeed with `201`.

### Medium / Low Severity (Visual Polish)
2. **POS bottom summary bar vertically clipped at `1440×900` (`GST-001-pos-controls-dark.png`):**
   - After adding the GST controls bar (`Rate without GST (Excl.)`, `Tax Type`, `Extra Charges`), the bottom summary bar (`TAXABLE`, `CGST + SGST`, `GRAND TOTAL`, `Cash`/`Card`/`UPI`, `Save Draft`, `Complete Sale`) clips halfway off the bottom edge, and the floating MedAgent button overlaps `Complete Sale`.
3. **Active tab pill highlight lag (shared pattern on both `Billing` and `Audits`):**
   - In `GST-003`, the green pill remained on `New Bill (F1)` while rendering `Select Bill to Process Return`.
   - In `GST-002`, the green pill remained on `Reports & GST Generator` while rendering `Invoices GST Audit Log`.
4. **Low-contrast Quick Report preset cards on `Audits & Reports` dark theme** (observed during initial capture pass before switching to `GST & Tax Audit Logs`):
   - `GST & Tax Breakdown` card title had dark-green-on-dark-green text; the other 3 preset cards rendered as bright pastel light cards.
5. **Minor polish:**
   - `Pack` column text (`10 Tablets / Strip`) still clips to `10 Tablets /` at `1440px` (`GST-001`).
   - `Process Return` button renders white/light background inside the dark Returns table (`GST-003`).

---

## 7. Verified Fixes from Previous QA Pass
- **Returns search input dark-mode contrast (`GST-003-returns-dark-contrast.png`):** **FIXED** — dark background with crisp readable placeholder.
- **`Rate/Pack` column header (`GST-001-pos-controls-dark.png`):** **FIXED** — renamed from `Rate` to `Rate/Pack` to clarify pack rate vs `/loose` rate.
- **Product-specific `GST %` dropdown auto-population (`GST-001-pos-controls-dark.png`):** **VERIFIED** when `gstPercent` exists in SQLite (`12%` and `5%` loaded accurately).

---

## 8. Post-Fix Retest Outcome (2026-12-23)

After Agent 2 fixed both reported defects (`POST`/`PUT /api/products` `gstPercent` persistence/validation and POS bottom summary bar clearance at `1440×900`), production edits were frozen again and both areas were independently retested against isolated `%TEMP%` DB/`APPDATA`/`userData`:

1. **`POST /api/products` & `PUT /api/products/:id` `gstPercent` Retest — PASS (`20/20`, exit code `0`):**
   - `POST /api/products` with `0, 5, 12, 18, 28, null` → **6/6** returned `201` and round-tripped exact `gstPercent`.
   - `PUT /api/products/:id` with `0, 5, 12, 18, 28, null` → **6/6** returned `200` and round-tripped exact `gstPercent`.
   - `PUT /api/products/:id` omitting `gstPercent` → **1/1** preserved existing value (`18`).
   - Invalid values `-5, 35, "abc"` on both `POST` and `PUT` → **6/6** rejected with HTTP `400`.
   - Login setup assertion → **1/1** passed.
   - **Total: 20 passed, 0 failed.** (Defect #1 **CLOSED**.)
2. **Frontend Production Build — PASS (exit code `0`, `20.33s`, `2683 modules`).**
3. **Re-captured `GST-001-pos-controls-dark.png` (`1440×900` / `1899×986` DPR-scaled PNG) — PASS:**
   - Bottom summary bar (`TAXABLE (2) ₹125.00`, `CGST + SGST ₹12.90`, `GRAND TOTAL ₹137.90`, `Cash`/`Card`/`UPI`, `Save Draft`, `Complete Sale`) is now **100% unclipped and visible**.
   - Floating green MedAgent button clears `Complete Sale` completely with **zero overlap**.
   - *(Defect #2 **CLOSED**.)*
   - *Note:* With 2 items in the cart at `1440×900`, the table body scrolls vertically cleanly (showing row 02 in view after search/add) so the GST controls bar and bottom summary bar stay anchored without clipping.

**Retest Verdict:** Both blocking defects (**Defect #1** and **Defect #2**) are **FIXED & VERIFIED**. Only the previously noted non-blocking visual polish items (active tab pill transition lag, `Pack` text truncation, dark-mode styling of `Audits & Reports` Quick Report preset cards & `Process Return` button) remain optional follow-ups.
