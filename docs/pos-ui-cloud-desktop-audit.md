# Cloud POS vs Desktop POS — UI & Feature Audit Specification

> **Audit Author:** Agent 1 (`Cloud POS UI/Feature Auditor`, read-only `research` subagent)  
> **Audit Mode:** Strictly read-only inspection via `git show cloud/master:<path>` and local Desktop workspace reads in `C:\Users\iamar\Mediblix-Desktop`.  
> **Visual Capture Note:** Visual Cloud screenshots could **not** be captured in this read-only sandbox environment (no running Cloud app / browser automation access, and Cloud `.git` at `C:\Users\iamar\Mediblix` is inaccessible). All UI/layout findings below are derived strictly from source code, Tailwind classes, CSS custom properties, and component structure in `cloud/master` vs Desktop.

---

## 1. Inventory of Cloud vs Desktop POS Files

| Layer | Cloud (`cloud/master`) | Cloud Lines | Desktop (`C:\Users\iamar\Mediblix-Desktop`) | Desktop Lines | Status |
| :--- | :--- | :---: | :--- | :---: | :--- |
| POS Page | `frontend/src/pages/Billing.jsx` | 3,183 | `frontend/src/pages/Billing.jsx` | 2,896 (3,043 w/ blanks) | Diverged (`-976 / +675` lines) |
| Items Table | `frontend/src/components/Billing/BillingItemsTable.jsx` | 354 | *Missing* | — | Missing in Desktop |
| Search Portal | `frontend/src/components/Inventory/ProductSuggestionsPortal.jsx` | 110 | *Missing* | — | Missing in Desktop |
| Billing Context | `frontend/src/context/BillingContext.js` | 10 | *Missing* | — | Missing in Desktop |
| Billing Provider | `frontend/src/context/BillingStates.jsx` | 88 | *Missing* | — | Missing in Desktop |
| Pharmacy Utils | `frontend/src/utils/pharmacyItemUtils.js` | 185 | *Missing* | — | Missing in Desktop |
| Stock Bus Util | `frontend/src/utils/stockDashboardLoader.js` | *Present* | *Missing* | — | Missing in Desktop |
| Draft Storage | `frontend/src/utils/draftStorage.js` | 161 | `frontend/src/utils/draftStorage.js` | 175 (197 w/ blanks) | Ported + Desktop quarantine enhancement |
| Sale Service | `frontend/src/services/saleService.js` | 25 | `frontend/src/services/saleService.js` | 36 (42 w/ blanks) | Desktop has `modifyInvoice` + object `processReturn` |
| App Router/Providers | `frontend/src/App.jsx` | 69 | `frontend/src/App.jsx` | 88 (97 w/ blanks) | Desktop uses `HashRouter` + `ThemeProvider` + setup routes; no `BillingProvider` |
| Theme Tokens | `frontend/src/index.css` | Light-only | `frontend/src/index.css` | 165 (207 w/ blanks) | Desktop has full `.dark` CSS var tokens & utility overrides |
| AI Badge | *Not in Cloud `Billing.jsx`* | — | `frontend/src/components/AIProviderBadge.jsx` | *Present* | Desktop-only (keep when porting) |
| Pharmacy Inventory Table | `frontend/src/components/Inventory/PharmacyItemsTable.jsx` | *Present* | *Missing* | — | Out of POS scope unless reused |

---

## 2. Feature-by-Feature Comparison Matrix

| # | Feature | Classification | Summary |
| :-: | :--- | :--- | :--- |
| 1 | Billing session persistence (`BillingContext` / `BillingStates`) | **Missing** | Cloud wraps app in `<BillingProvider>` so cart, customer, doctor, GST toggle, extra charges, and invoice state survive route navigation and reset on account/org switch. Desktop stores all state locally in `Billing.jsx`. |
| 2 | Customer & doctor info (address, doctor name, doctor mobile) | **Missing** | Cloud adds `customerAddress`, `doctorName`, `doctorMobile`, `creatingCustomerRef` guard, inline customer save on `Enter`/`Blur`, and compact top bar. Desktop only has phone + new customer name. |
| 3 | Product search & autocomplete / `ProductSuggestionsPortal` | **Partially implemented** | Desktop has basic search dropdown matching `name`/`sku` only (no HSN, no keyboard arrow navigation, no out-of-stock badge, no inline row portal). Cloud adds HSN search, `ArrowUp`/`ArrowDown`/`Enter`/`Escape`, highlighted row, out-of-stock styling, and `ProductSuggestionsPortal` rendered to `document.body`. |
| 4 | `BillingItemsTable` (spreadsheet-style 15-col grid) | **Missing** | Cloud replaces Desktop's basic cart cards + `showDirectAddRow` with a sticky-header spreadsheet table (`#`, `Product`, `Pack`, `Batch`, `Expiry`, `HSN`, `CF`, `Qty`, `Loose`, `Rate`, `MRP`, `Disc %`, `GST %`, `Amount`, Remove) with empty search rows and `Add Row`. |
| 5 | Strip / loose quantity breakdown (`pharmacyItemUtils.js`) | **Missing** | Cloud computes `cf`, `packQty`, `looseQty`, `totalUnits`, `looseRate`, and formats stock as `X Strips, Y Loose (Z Tabs)`. Desktop treats everything as flat tablet `quantity` with `+/-` buttons. |
| 6 | Quantity controls & focus (`selectNumericInput`, `focusRowTarget`) | **Missing** | Cloud auto-focuses and selects `Qty` input after adding a product (`focusRowTarget` + `requestAnimationFrame`), and auto-selects numeric inputs on focus via `selectNumericInput`. Desktop has no focus-handoff. |
| 7 | GST-inclusive pricing & extra charges | **Missing** | Cloud supports per-item `gstPercent` (`0/5/12/18/28`), `rateIncludesGst` toggle (`Rate with GST` / `Rate without GST`), and `extraCharges` (₹) added to grand total. Desktop hardcodes `gst = (taxableValue * 18) / 100` and has no `rateIncludesGst` or `extraCharges`. |
| 8 | Payment summary bar | **Requires adaptation** | Cloud replaces Desktop's 2-column side-panel `Bill Summary` with a full-width bottom bar showing `Items`, `Qty (Pack:Loose)`, `Subtotal`, `Discount`, `Gst`, `Previous Returns`, `Payment`, `Extra Charges (₹)`, `Grand total`, `Save Draft`, `Complete Sale` (with hover `missingHints`), and `Print`/`Pdf`. Needs Desktop dark-theme styling. |
| 9 | Account-scoped drafts (Bug #25) | **Already implemented** | Both share `resolveDraftIdentity`, `getDraftStorageKey`, `isDraftOwnedBy`, `loadDraftsForIdentity`, `saveDraftForIdentity`, `deleteDraftForIdentity`. Desktop is *ahead* by adding `LEGACY_QUARANTINE_DRAFT_KEY` (`mediblix_bill_drafts_legacy_unowned`) in `cleanupLegacySharedDrafts()`. Keep Desktop's version! |
| 10 | Returns & refunds (pack:loose + net refund price) | **Partially implemented** | Cloud adds `getItemCf`, `getNetUnitRefundPrice`, `formatUnitsBreakdown`, `{ packQty, looseQty }` return inputs, `notifyStockUpdated`, and live available-qty checks. Desktop only supports flat tablet `returnQuantities[itemId]` and simple `price * (1 - discount/100)`. Note: Desktop `saleService.processReturn` supports `(saleId, payloadObject)` or legacy `(saleId, itemId, qty)` — keep backward compat. |
| 11 | Sale validation & finalized-cart lock | **Partially implemented** | Cloud validates phone (10 digits), new customer name, non-empty cart, live `fetchProducts()` stock check before submit, `totalUnits > 0`, highlights invalid inputs via `validationErrors`, and guards `generateInvoice()` with `if (invoiceGenerated) return;`. Desktop only checks `if (!customer || cart.length === 0) return;` without visual error state or fresh stock re-check. |
| 12 | Invoice-only printing | **Partially implemented** | Both Cloud and Desktop call `window.print()` inside `handlePrintInvoice()` and `saleService.generateInvoice(id)` for PDF download. Neither `index.css` nor `Billing.jsx` in `cloud/master` defines `@media print` / `print:` invoice-only rules — true invoice-only print isolation is a net-new CSS improvement if desired. |
| 13 | Scanning / voice / audio cleanup | **Already implemented** | `stopRecording()`, `clearRecording()`, and `closeScanModal()` are identical in Cloud and Desktop `Billing.jsx`. Desktop additionally renders `<AIProviderBadge className="mt-2" />` inside the scan modal (line 2358) — preserve it. |
| 14 | Keyboard navigation (`F1`–`F6`, `Esc`, arrows) | **Partially implemented** | Both implement `F1`–`F6` and `Escape` + modal Tab focus trap in `handleGlobalKeyDown`. Cloud adds `ArrowUp`/`ArrowDown`/`Enter`/`Escape` in both the top search bar (`searchHighlightedIndex`) and inline `BillingItemsTable` rows (`highlightedIndex`). |
| 15 | Loading / empty / error / success states | **Partially implemented** | Cloud adds empty-inventory warning banner (`!loadingProducts && products.length === 0`), inline `"Medicine not found in inventory"` empty state, out-of-stock pill, `missingHints` tooltip on `Complete Sale`, and `validationErrors` red ring highlights. Desktop has toast + scan loader only. |
| 16 | Accessibility & responsive behavior | **Requires adaptation** | Cloud uses `flex-wrap xl:flex-nowrap` header bar, horizontal scroll container on `BillingItemsTable`, `title` attributes, `type="button"` on non-submit buttons, and `scrollIntoView({ block: 'nearest' })` on highlighted autocomplete items. Desktop's fixed `col-span-2` summary layout is less flexible on narrower Electron windows. Needs dark-theme contrast review & `aria-*` attributes. |
| 17 | Dark-theme consistency | **Requires adaptation** | Cloud has **no** dark theme (`bg-white`, `bg-gray-50`, `text-gray-800`, `bg-red-50`, `bg-green-50`, `border-green-100`). Desktop uses `.dark` CSS custom properties (`--bg-main`, `--bg-card`, `--bg-card-subtle`, `--text-primary`, `--text-secondary`, `--accent`, `--accent-light`, `--border-soft`, `--border-strong`, `--input-bg`, `--input-border`, `--input-focus`) plus `.dark .bg-white`/`.bg-gray-50` overrides. Ported Cloud components **must** adapt hardcoded light utility classes (especially `bg-red-50/40`, `bg-amber-50`, `bg-orange-50`, `bg-blue-50`, `hover:bg-green-50`, `text-gray-300`, `text-gray-400`, `bg-gray-900`). |

---

## 3. Exact Code & Behavior Differences

1. **Context & Routing (`App.jsx`, `BillingContext.js`, `BillingStates.jsx`)**
   - Cloud: `frontend/src/App.jsx` wraps `<Routes>` inside `<BillingProvider>` (`frontend/src/context/BillingStates.jsx`, lines 5–88). `identityKey = user ? \`${user._id || ""}:${user.organization?._id || ""}\` : null` triggers `resetBillingSession()` via `requestAnimationFrame` on account switch.
   - Desktop: `frontend/src/App.jsx` uses `<ThemeProvider><DeviceProvider><HashRouter><AuthState>` without `BillingProvider`. All POS state in `frontend/src/pages/Billing.jsx` resets whenever the user navigates away from `/billing`.

2. **Cart Data Model & Pricing (`Billing.jsx` & `pharmacyItemUtils.js`)**
   - Cloud: `computeCartItemMetrics(item)` computes `cf`, `packQty`, `looseQty`, `totalUnits = packQty * cf + looseQty`, `rate`, `mrp`, `gstPercent` (default `5`), `discPercent`, `billablePacks = packQty + looseQty / cf`, `taxableLine` (back-calculates when `rateIncludesGst` is true), `gstLine`, and `lineTotal`.
   - Desktop: `getItemPrice(item)` returns `item.price`; `subtotal` is `sum(price * quantity)`; `gst` is hardcoded `(taxableValue * 18) / 100`.
   - **Verified Backend Constraint (Agent 2):** Desktop `saleRepository.createSale` computes `total_amount = sum(price * qty * (1 - disc/100))` without GST and ignores top-level `discount`, `gst`, `taxableValue`, `totalAmount`, `doctorName`, `doctorMobile`, `customerAddress`, `extraCharges`, `rateIncludesGst`.

3. **Draft Storage (`utils/draftStorage.js`)**
   - Cloud `cleanupLegacySharedDrafts()` deletes `Mediblix_drafts` directly.
   - Desktop `cleanupLegacySharedDrafts()` **quarantines** non-empty legacy payloads into `LEGACY_QUARANTINE_DRAFT_KEY` (`mediblix_bill_drafts_legacy_unowned`) before removing `Mediblix_drafts`, never overwriting existing quarantine data. Keep Desktop's version!

4. **Search & Table (`BillingItemsTable.jsx`, `ProductSuggestionsPortal.jsx`)**
   - Cloud renders inline empty search rows anchored to `ProductSuggestionsPortal.jsx` (`createPortal(..., document.body)`, `z-[9999]`, `getBoundingClientRect()`, scroll/resize listeners).
   - Desktop uses a `showDirectAddRow` toggle and a non-portal dropdown.

5. **Validation & Sale Submission (`Billing.jsx`)**
   - Cloud validates `needsPhone`, `needsCustomerName`, `needsCart`, auto-creates customer if 10-digit phone + name exist, re-fetches live inventory via `fetchProducts()`, checks `liveProduct.quantity >= totalUnits`, and locks finalized cart via `if (invoiceGenerated) return;`.
   - Desktop simply checks `if (!customer || cart.length === 0) return;` without visual error state or fresh stock re-check.

6. **Returns & Refunds (`Billing.jsx`, `saleService.js`)**
   - Desktop `saleService.js` exports `modifyInvoice` and flexible `processReturn(saleId, payload, legacyQty)`. Preserve Desktop's `saleService.js` interface.

7. **Desktop-Only Features to Preserve**
   - `frontend/src/utils/draftStorage.js` (`LEGACY_QUARANTINE_DRAFT_KEY`).
   - `frontend/src/pages/Billing.jsx` (`<AIProviderBadge className="mt-2" />`).
   - `frontend/src/services/saleService.js` (`modifyInvoice` & flexible `processReturn`).
   - `frontend/src/App.jsx` (`HashRouter`, `ThemeProvider`, `/setup`, `/activate`).

---

## 4. Prioritized Implementation Specification

### P0 — Foundation (Low Risk, High Leverage)
1. **Port `pharmacyItemUtils.js`** (`frontend/src/utils/pharmacyItemUtils.js`): Pure helpers for pack/strip/loose breakdown and `selectNumericInput`.
2. **Port `BillingContext.js` & `BillingStates.jsx`** (`frontend/src/context/BillingContext.js`, `frontend/src/context/BillingStates.jsx`, wire in `App.jsx` inside `AuthState`): Persists session across route changes and resets cleanly on logout/account switch.

### P1 — Core POS Workflow & Table (Medium Risk, High Value)
3. **Port `ProductSuggestionsPortal.jsx`** (`frontend/src/components/Inventory/ProductSuggestionsPortal.jsx`): Portal autocomplete with dark-theme CSS tokens (`--bg-card`, `--accent-light`, `--border-soft`, `--bg-card-subtle`), `ArrowUp`/`ArrowDown`/`Enter`/`Escape`, out-of-stock pill.
4. **Port `BillingItemsTable.jsx`** (`frontend/src/components/Billing/BillingItemsTable.jsx`): Spreadsheet-style cart table with sticky dark-theme header, editable fields, stock breakdown, inline empty search rows, `Add Row`, and `focusRowTarget` auto-focus on `Qty`.
5. **Upgrade `Billing.jsx` header, search, validation, bottom summary bar**: Compact header with optional doctor/address fields (UI/draft-local; no backend schema change), HSN search, `validationErrors` + `missingHints` + live stock check + finalized-cart lock, full-width dark-theme bottom summary bar fixing the MedAgent floating chat button overlap.

### P2 — Print Polish & Accessibility (Low Risk)
6. **Add `@media print` invoice-only CSS** in `frontend/src/index.css`.
7. **Add ARIA labels & keyboard focus verification** across `Billing.jsx`, `BillingItemsTable.jsx`, and `ProductSuggestionsPortal.jsx`.
