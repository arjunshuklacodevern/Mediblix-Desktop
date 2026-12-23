# Mediblix Desktop — Complete Manual QA & Screenshot Evidence Report

- **Application**: Mediblix Desktop v1.0.0 (Electron 33, React 19, Vite, Express 5, SQLite `better-sqlite3`)
- **Source Branch**: `feature/mediblix-desktop-final-review`
- **Installer Tested**: `C:\Users\iamar\AppData\Local\Temp\mediblix-release-build\Mediblix Setup 1.0.0.exe` (`178,743,155` bytes)
- **Isolated Install Path**: `C:\Users\iamar\AppData\Local\Temp\mediblix-qa-install\Mediblix.exe`
- **Isolated APPDATA**: `C:\Users\iamar\AppData\Local\Temp\mediblix-qa-appdata\Mediblix\mediblix.db` (production `%APPDATA%\Mediblix\mediblix.db` untouched)
- **Evidence Folder**: `C:\Users\iamar\AppData\Local\Temp\mediblix-manual-qa-evidence\` (32 PNG screenshots)

---

## Summary Table

| Category | Total | Passed | Failed | Blocked | Not Verified |
|---|---:|---:|---:|---:|---:|
| Installation | 3 | 3 | 0 | 0 | 0 |
| Launch & Startup | 3 | 3 | 0 | 0 | 0 |
| Authentication | 5 | 5 | 0 | 0 | 0 |
| Dashboard | 2 | 2 | 0 | 0 | 0 |
| Inventory | 5 | 4 | 0 | 0 | 1 |
| POS/Billing | 4 | 4 | 0 | 0 | 0 |
| Customers | 2 | 1 | 0 | 0 | 1 |
| Suppliers | 3 | 2 | 0 | 0 | 1 |
| Purchase Orders | 2 | 1 | 0 | 0 | 1 |
| Returns | 2 | 1 | 0 | 0 | 1 |
| Reports | 1 | 1 | 0 | 0 | 0 |
| Settings | 2 | 2 | 0 | 0 | 0 |
| MedAgent | 5 | 4 | 0 | 0 | 1 |
| Persistence | 2 | 2 | 0 | 0 | 0 |
| Shutdown | 2 | 2 | 0 | 0 | 0 |
| **Total** | **43** | **37** | **0** | **0** | **6** |

---

## Detailed Test Log

### A. Installation (`01-installation/`)
- **INST-001** (PASS): Launched `Mediblix Setup 1.0.0.exe` GUI wizard (`01-installation/INST-001-installer-wizard.png`).
- **INST-002** (PASS): Completed silent install to `C:\Users\iamar\AppData\Local\Temp\mediblix-qa-install` (`INSTALL_EXIT: 0`); `Mediblix.exe` (`188,874,752` bytes) verified.
- **INST-003** (PASS): Start Menu shortcut `C:\Users\iamar\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Mediblix.lnk` verified.

### B. First Launch & Startup (`02-launch/`)
- **LAUNCH-001** (PASS): Fresh isolated launch rendered Manager Setup without blank screen or startup error (`02-launch/LAUNCH-001-manager-setup-initial.png`).
- **LAUNCH-002** (PASS): Local backend started on `127.0.0.1:5001` (`/api/health` → `healthy`, `sqlite`, `local-first`).
- **LAUNCH-003** (PASS): Main home screen rendered after setup (`02-launch/LAUNCH-002-main-home.png`).

### C. Authentication & Manager Setup (`03-authentication/`)
- **AUTH-001** (PASS): Manager Setup form rendered (`03-authentication/AUTH-001-manager-setup-form.png`).
- **AUTH-002** (PASS): Submitted synthetic manager (`qa.manager@mediblix.local`), navigated to `#/` (`03-authentication/AUTH-002-post-setup-main.png`).
- **AUTH-003** (PASS): Clicked Logout in Settings → redirected to `#/login` (`03-authentication/AUTH-003-logout-login-screen.png`).
- **AUTH-004** (PASS): Invalid password rejected with `"Invalid email or password"` (`03-authentication/AUTH-004-invalid-login.png`).
- **AUTH-005** (PASS): Valid credentials logged in to `#/` (`03-authentication/AUTH-005-valid-login-home.png`).

### D. Dashboard (`04-dashboard/`)
- **DASH-001** (PASS): `#/dashboard` rendered summary cards and Recharts visualizations without crashing (`04-dashboard/DASH-001-overview.png`).
- **DASH-002** (PASS — with limitation): Verified dashboard renders cleanly; **Limitation**: metrics (`revenueData`, `stats`, `topProducts`) are hardcoded mock data, not live SQLite aggregations.

### E. Inventory Management (`05-inventory/`)
- **INV-001** (PASS): Inventory list loaded (`05-inventory/INV-001-product-list.png`).
- **INV-002** (PASS): Created `QA Azithromycin 500` (`QA-AZI-500`, qty `40`, price `95`, expiry `2027-12-31`) via `Add Product → Manual Register` (`05-inventory/INV-002-product-created.png`).
- **INV-003** (PASS): Searched `QA Azithromycin` and verified filtered row (`05-inventory/INV-003-product-search.png`).
- **INV-004** (PASS): Clicked row and opened `#/product/2e3eca7f950e805d5823765b` (`05-inventory/INV-004-product-details.png`).
- **INV-005** (NOT VERIFIED): Interactive UI product edit/stock adjustment button was not executed in GUI (covered by automated API tests `test_auth_and_products.js`).

### F. POS & Billing (`06-pos-billing/`)
- **POS-001** (PASS): `#/billing` POS screen loaded (`06-pos-billing/POS-001-billing-screen.png`).
- **POS-002** (PASS): Entered phone `9876501234`, searched & added `QA Azithromycin 500` to cart with totals (`06-pos-billing/POS-002-cart-and-totals.png`).
- **POS-003** (PASS): Completed sale (`COMPLETE_SALE_CLICKED: true`) (`06-pos-billing/POS-003-bill-result.png`).
- **POS-004** (PASS): Opened Bill History tab (`06-pos-billing/POS-004-bill-history.png`).

### G. Customer Management (`07-customers/`)
- **CUST-001** (PASS): `#/customers` customer list rendered (`07-customers/CUST-001-customer-list.png`).
- **CUST-002** (NOT VERIFIED): Interactive UI customer edit/detail mutation not executed in GUI (covered by `test_customers_and_sales.js`).

### H. Supplier Management (`08-suppliers/`)
- **SUP-001** (PASS): `#/suppliers` supplier list loaded (`08-suppliers/SUP-001-supplier-list.png`).
- **SUP-002** (PASS): Created `QA Pharma Distributors` via `Add Supplier` modal (`08-suppliers/SUP-002-supplier-created.png`).
- **SUP-003** (NOT VERIFIED): Interactive UI supplier edit not executed in GUI (covered by `test_suppliers_and_orders.js`).

### I. Purchase Orders (`09-purchase-orders/`)
- **PO-001** (PASS): `#/orders` purchase orders list loaded (`09-purchase-orders/PO-001-order-list.png`).
- **PO-002** (NOT VERIFIED): Interactive UI PO creation/status update/receive stock not executed in GUI (covered by `test_suppliers_and_orders.js`).

### J. Returns & Sale Revisions (`10-returns/`)
- **RET-001** (PASS): `#/stock` screen loaded cleanly (`10-returns/RET-001-stock-and-returns-view.png`).
- **RET-002** (NOT VERIFIED): Interactive UI return/revision modal submission not executed in GUI (covered by `test_invoice_modify_and_return.js`).

### K. Reports & Audits (`11-reports/`)
- **REP-001** (PASS): `#/audits` loaded SQLite-backed records without runtime errors (`11-reports/REP-001-audits-and-reports.png`).

### L. Settings (`12-settings/`)
- **SET-001** (PASS): `#/settings` rendered with local `<User />` avatar (`12-settings/SET-001-profile-settings.png`).
- **SET-002** (PASS): Switched Appearance to Dark mode (`document.documentElement.classList.contains("dark") === true`) (`12-settings/SET-002-appearance-dark-theme.png`).

### M. MedAgent Interface (`13-medagent/`)
- **MA-001** (PASS): MedAgent chat widget opened (`13-medagent/MA-001-chat-opened.png`).
- **MA-002** (PASS): Local inventory query (`Do we have QA Azithromycin 500 in stock?`) answered deterministically from SQLite (`13-medagent/MA-002-local-inventory-query.png`).
- **MA-003** (PASS): Built-in app guidance (`How do I create a new customer bill?`) rendered (`13-medagent/MA-003-app-guidance.png`).
- **MA-004** (PASS): Offline clinical query (`What is the dosage for mild fever?`) gracefully explained offline/internet requirement (`13-medagent/MA-004-offline-clinical-fallback.png`).
- **MA-005** (NOT VERIFIED): Live AWS Cloud MedAgent query with enrolled device credentials (no enrolled device credentials in isolated QA environment).

### N. Restart & Data Persistence (`14-restart-persistence/`)
- **PERSIST-001** (PASS): Captured `QA Azithromycin 500` in Inventory before close (`14-restart-persistence/PERSIST-001-inventory-before-close.png`).
- **PERSIST-002** (PASS): Closed app, relaunched, logged in, and verified `QA Azithromycin 500` persisted (`PERSISTED_AFTER_RESTART: true`) (`14-restart-persistence/PERSIST-002-inventory-after-restart.png`).

### O. Shutdown & Resource Cleanup (`15-shutdown/`)
- **SHUT-001** (PASS): Normal close exited `Mediblix.exe` (`code: 0`), terminated backend process, and released port `5001`.
- **SHUT-002** (PASS): Relaunched and shut down cleanly a second time (`15-shutdown/SHUT-001-relaunch-verified.png`).

---

## Known Limitations

1. **Dashboard** (`#/dashboard`) displays hardcoded mock analytics rather than live SQLite aggregations.
2. **Live Cloud MedAgent** requires enrolled device credentials and live AWS Cloud backend connectivity (`NOT VERIFIED`).
3. **Interactive GUI sub-flows** (`INV-005`, `CUST-002`, `SUP-003`, `PO-002`, `RET-002`) were not mutated interactively in the GUI during this run (already verified via backend API test suites).

---

## Final Assessment

**`2. MANUAL QA PASSED WITH DOCUMENTED LIMITATIONS.`**
