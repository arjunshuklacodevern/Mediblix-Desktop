import repositories from "../../database/repositories/index.js";
import { getTenantContext } from "../utils/tenantHelper.js";
import aiProvider from "../services/aiProvider.js";
import cloudAIService from "../services/cloudAIService.js";
import { isAIError, toAIError } from "../services/aiErrors.js";
import {
  validateAppGuidance,
  validateIntent,
  validateSymptomPayload,
} from "../services/extractionValidator.js";
import {
  SYSTEM_PROMPT,
  INTENT_CLASSIFIER_PROMPT,
  SYMPTOM_ANALYSIS_PROMPT,
  ALTERNATIVE_PROMPT,
  APP_GUIDE_KNOWLEDGE,
  GENERAL_CHAT_PROMPT,
} from "../utils/medAgentPrompts.js";

const { getDatabase, productRepository } = repositories;

const OFFLINE_NOTE =
  "Offline mode: this answer comes from a local model and is limited to medicines in your own inventory. A pharmacist must verify every suggestion.";

// ─────────────────────────────────────────────────
// Medical safety: deterministic red-flag gate
// Applied regardless of provider, before any medicine is suggested.
// ─────────────────────────────────────────────────
const EMERGENCY_PATTERNS = [
  /\bchest pain\b/i,
  /\bchest tight(ness)?\b/i,
  /\bheart attack\b/i,
  /\bcan'?t breathe\b/i,
  /\bdifficulty breathing\b/i,
  /\bshort(ness)? of breath\b/i,
  /\bbreathless\b/i,
  /\bunconscious\b/i,
  /\bfaint(ing|ed)?\b/i,
  /\bseizure\b/i,
  /\bconvuls/i,
  /\bstroke\b/i,
  /\bparalys/i,
  /\bsevere bleeding\b/i,
  /\bbleeding (heavily|a lot)\b/i,
  /\bsuicid/i,
  /\boverdose\b/i,
  /\bpoison(ing|ed)?\b/i,
  /\b(10[4-9]|1[1-9]\d)\s*(°\s*)?f\b/i,
  /\b(4[0-9])\s*(°\s*)?c\b/i,
];

function detectEmergency(message) {
  return EMERGENCY_PATTERNS.some((pattern) => pattern.test(String(message || "")));
}

const EMERGENCY_REPLY = {
  type: "medicine_suggestion",
  condition: "Requires professional medical assessment",
  severity: "severe",
  doctorConsultRequired: true,
  message:
    "⚠️ These symptoms may require urgent medical attention. Do not suggest medicines for this — advise the customer to consult a doctor or go to the nearest hospital immediately.",
  medicines: [],
  alternatives: [],
  generalAdvice:
    "MedAgent does not provide medicine advice for potentially serious symptoms. Please direct the customer to a qualified medical professional.",
  provider: "safety-gate",
  offline: false,
  emergency: true,
};

// ─────────────────────────────────────────────────
// Deterministic intent classification (works with no AI at all)
// ─────────────────────────────────────────────────
const SYMPTOM_WORDS =
  /\b(pain|ache|fever|cough|cold|headache|migraine|acidity|heartburn|gas|vomit|nausea|diarrh|constipat|rash|allerg|infection|symptom|sore throat|sneez|dizzy|weakness|fatigue|cramp|burn|injur|itch|swelling|dehydration)\b/i;
const ALTERNATIVE_WORDS =
  /\b(alternative|alternatives|substitute|instead of|in place of|replace|equivalent|same as)\b/i;
const GUIDANCE_WORDS =
  /\b(how (do|can|to)|where (is|do|can|find)|navigate|open|go to|which page|screen|tab|dashboard|inventory|billing|order|orders|customer|customers|supplier|suppliers|import|settings|calendar|bill|bills)\b/i;

// Clinical pharmacology, indications, safety, and drug interactions
// Any message matching these must NEVER be short-circuited as a simple inventory query.
const CLINICAL_PHARMACOLOGY_WORDS =
  /\b(dose|dosage|side effects?|contraindications?|interactions?|indications?|used for|uses of|prescribed for|cure|treat(ment|s)?|safe (for|during|with)|pregnant|pregnancy|breastfeed(ing)?|lactat(ion|ing)|child(ren)?|pediatric|baby|infant|take with|before food|after food|how many times|adverse|reaction|safety)\b/i;

// Specific operational inventory intents (must not match generic conversational words like "available" or "how many")
const INVENTORY_LOOKUP_PATTERNS = [
  /\b(stock|quantity|inventory|count|balance)\b.*\b(of|for|left|remaining|available)\b/i,
  /\b(do (we|you) have|is there|are there|have (we|you) got)\b/i,
  /\b(in stock|out of stock|zero stock|no stock|low stock|empty stock|reorder|shortage)\b/i,
  /\b(expir(ing|y|ed)?|shelf life|batch number|batch no|batch)\b/i,
  /\b(rack|shelf|shelf location|rack location|drawer|where is|where are|where kept|where.*kept)\b/i,
  /\b(price|mrp|cost|rate)\b.*\b(of|for)\b/i,
];

function classifyIntentOffline(message) {
  const text = String(message || "");
  if (ALTERNATIVE_WORDS.test(text)) return "alternative_request";
  if (SYMPTOM_WORDS.test(text)) return "symptom_query";
  if (GUIDANCE_WORDS.test(text)) return "app_guidance";
  return "general_chat";
}

/**
 * Determine if a message is strictly an inventory or app-guidance query.
 * Must NOT contain clinical symptoms, general medical queries, or drug interactions.
 */
function isInventoryOrGuidanceQuery(message) {
  const text = String(message || "").trim();
  if (!text) return false;

  // 1. If any clinical symptoms or pharmacological questions are detected, it is NOT inventory-only
  if (SYMPTOM_WORDS.test(text)) return false;
  if (CLINICAL_PHARMACOLOGY_WORDS.test(text)) return false;
  if (ALTERNATIVE_WORDS.test(text)) return false; // Alternatives require clinical equivalence/suitability

  // 2. Pure app navigation guidance query
  if (findOfflineGuide(text)) return true;

  // 3. Operational inventory status queries (low stock, expiring, out of stock)
  const isOperationalInventory =
    /\b(low stock|out of stock|expir(ing|y|ed)?|shelf life|reorder threshold)\b/i.test(text);
  if (isOperationalInventory) return true;

  // 4. Specific inventory inquiry patterns (e.g. "Do we have Dolo 650", "Where is Azithromycin kept", "Stock of Paracetamol")
  const matchesInventoryPattern = INVENTORY_LOOKUP_PATTERNS.some((pat) => pat.test(text));
  if (matchesInventoryPattern) return true;

  return false;
}

function extractMedicineNameOffline(message) {
  const text = String(message || "").replace(/\s+/g, " ").trim();
  const patterns = [
    /(?:alternative|substitute|instead of|in place of|replace|equivalent)\s*(?:for|of|to)?\s+(.+)/i,
    /(?:need|want|looking for|do (?:we|you) have|is there|give me)\s+(.+)/i,
    /(?:where is|where are|rack for|shelf for|location of)\s+(.+)/i,
    /find\s+(?:an?\s+)?alternative\s+for\s+(.+)/i,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match && match[1]) {
      return match[1]
        .replace(/\b(available|in stock|please|now|medicine|tablet|tablets|capsule|syrup|kept|located|stored)\b/gi, " ")
        .replace(/[?.!]+$/, "")
        .replace(/\s+/g, " ")
        .trim();
    }
  }

  return text.replace(/[?.!]+$/, "").trim();
}

// ─────────────────────────────────────────────────
// Built-in app guide (no AI required)
// ─────────────────────────────────────────────────
const APP_GUIDE_FALLBACKS = [
  {
    match: /\b(import|scan|ai import|invoice upload|upload invoice|import invoice)\b/i,
    message:
      "Use AI Import to read a supplier invoice and bulk-add products. Extracted rows are shown for review before anything is saved.",
    steps: [
      "Open AI Import from the sidebar",
      "Upload a PDF, JPG or PNG invoice (or record audio while online)",
      "Review and edit the extracted items",
      "Confirm the import to update stock",
    ],
    navigateTo: "/ai-import",
    pageTitle: "AI Import",
  },
  {
    match: /\b(bill|billing|sale|sell|customer bill|create a? bill)\b/i,
    message:
      "Billing is where you build a customer bill, add products to the cart and complete the sale.",
    steps: [
      "Open Billing and stay on the New Bill tab",
      "Search a product and add it to the cart",
      "Optionally enter the customer's mobile number",
      "Review totals, choose a payment method and complete the sale",
    ],
    navigateTo: "/billing",
    pageTitle: "Billing",
  },
  {
    match: /\b(add|new|create)\b.*\b(product|medicine|item)\b/i,
    message:
      "You can add a product from the Inventory page or with the Add New Product quick action on the Dashboard.",
    steps: [
      "Go to Inventory",
      "Choose Add Product",
      "Enter name, SKU, category, quantity and price",
      "Save the product",
    ],
    navigateTo: "/inventory",
    pageTitle: "Inventory",
  },
  {
    match: /\b(stock|inventory|low stock|expiry|expired)\b/i,
    message:
      "Inventory lists your full catalogue with stock status, and the Dashboard highlights low-stock items.",
    steps: [
      "Open Inventory to search or filter products",
      "Use the Dashboard low-stock alerts to prioritise restocking",
    ],
    navigateTo: "/inventory",
    pageTitle: "Inventory",
  },
  {
    match: /\b(purchase order|order|supplier order|restock)\b/i,
    message: "Purchase orders track supplier deliveries from Pending through to Delivered.",
    steps: [
      "Open Orders to see all purchase orders",
      "Create a purchase order with supplier and items",
      "Mark it In Transit, then Delivered to receive the stock",
    ],
    navigateTo: "/orders",
    pageTitle: "Orders",
  },
  {
    match: /\b(customer|patient|purchase history)\b/i,
    message: "The Customers page stores contact details and each customer's purchase history.",
    steps: ["Open Customers", "Search by name or mobile number", "Open a customer to view their history"],
    navigateTo: "/customers",
    pageTitle: "Customers",
  },
  {
    match: /\b(supplier|distributor|vendor)\b/i,
    message: "Suppliers keeps your distributor directory with contact details.",
    steps: ["Open Suppliers", "Add or edit a supplier", "Link the supplier when creating a purchase order"],
    navigateTo: "/suppliers",
    pageTitle: "Suppliers",
  },
  {
    match: /\b(setting|profile|account|password)\b/i,
    message: "Settings holds account and shop preferences.",
    steps: ["Open Settings", "Update your profile or shop details", "Save the changes"],
    navigateTo: "/settings",
    pageTitle: "Settings",
  },
];

function findOfflineGuide(message) {
  const text = String(message || "");
  const match = APP_GUIDE_FALLBACKS.find((entry) => entry.match.test(text));
  if (!match) return null;
  return {
    message: match.message,
    steps: match.steps,
    navigateTo: match.navigateTo,
    pageTitle: match.pageTitle,
  };
}

// ─────────────────────────────────────────────────
// Helper: Cross-reference medicines with inventory
// ─────────────────────────────────────────────────
const crossReferenceInventory = (medicines, orgId) => {
  const allProducts = productRepository.findAll(orgId);
  const now = new Date();

  return medicines.map((med) => {
    const searchTerms = [
      med.genericName?.toLowerCase(),
      ...(med.commonBrandNames || []).map((b) => b.toLowerCase()),
    ].filter(Boolean);

    let bestMatch = null;
    let bestScore = 0;

    for (const product of allProducts) {
      const productName = product.name.toLowerCase();
      for (const term of searchTerms) {
        if (productName === term) {
          bestMatch = product;
          bestScore = 100;
          break;
        }
        if (productName.includes(term) || term.includes(productName)) {
          const score =
            (Math.min(productName.length, term.length) /
              Math.max(productName.length, term.length)) *
            80;
          if (score > bestScore) {
            bestMatch = product;
            bestScore = score;
          }
        }
        const productWords = productName.split(/\s+/);
        const termWords = term.split(/\s+/);
        const overlap = productWords.filter((w) =>
          termWords.some((tw) => tw.includes(w) || w.includes(tw))
        );
        if (overlap.length > 0) {
          const score =
            (overlap.length / Math.max(productWords.length, termWords.length)) * 60;
          if (score > bestScore) {
            bestMatch = product;
            bestScore = score;
          }
        }
      }
      if (bestScore === 100) break;
    }

    if (bestMatch && bestScore >= 30) {
      const isExpired = bestMatch.expiryDate && new Date(bestMatch.expiryDate) < now;
      return {
        ...med,
        inventory: {
          available: !isExpired && bestMatch.status !== "Out of Stock",
          matchedProduct: bestMatch.name,
          productId: bestMatch._id,
          currentStock: bestMatch.quantity,
          stockStatus: isExpired ? "Expired" : bestMatch.status,
          pricePerUnit: bestMatch.price,
          expiryDate: bestMatch.expiryDate,
        },
      };
    }

    return {
      ...med,
      inventory: {
        available: false,
        matchedProduct: null,
        productId: null,
        currentStock: 0,
        stockStatus: "Not in Inventory",
        pricePerUnit: null,
        expiryDate: null,
      },
    };
  });
};

// ─────────────────────────────────────────────────
// Helper: Query Alternatives from SQLite
// ─────────────────────────────────────────────────
const findAlternativesInSqlite = (category, medicineNameToExclude, orgId, limit = 5) => {
  const db = getDatabase();
  const orgInternalId = repositories.organizationRepository.findById(orgId)?.id;
  if (!orgInternalId) return [];

  const now = new Date().toISOString();
  let query = `
    SELECT * FROM products
    WHERE organization_id = ?
      AND status != 'Out of Stock'
      AND (expiry_date IS NULL OR expiry_date > ?)
  `;
  const params = [orgInternalId, now];

  if (category && category !== "General") {
    query += " AND category LIKE ?";
    params.push(`%${category}%`);
  }

  if (medicineNameToExclude) {
    query += " AND LOWER(name) NOT LIKE ?";
    params.push(`%${medicineNameToExclude.toLowerCase()}%`);
  }

  query += ` ORDER BY quantity DESC LIMIT ${limit}`;

  const rows = db.prepare(query).all(...params);
  return rows.map((r) => productRepository.findById(r.id));
};

function sendChatError(res, error) {
  const aiError = isAIError(error) ? error : toAIError(error);
  const statusCode =
    Number.isInteger(aiError.statusCode) && aiError.statusCode >= 400 && aiError.statusCode < 600
      ? aiError.statusCode
      : 503;

  res.status(statusCode).json({
    type: "error",
    code: aiError.code,
    message: aiError.message,
    provider: aiError.provider,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Local Context Builder (Desktop SQLite Snapshot — Strictly ZERO PII)
// ─────────────────────────────────────────────────────────────────────────────
function buildLocalContext(message, orgId) {
  const db = getDatabase();
  const orgInternalId = repositories.organizationRepository.findById(orgId)?.id;
  const cleanMsg = String(message || "").toLowerCase().trim();

  const queriedItems = [];
  const seenIds = new Set();

  function addItem(p) {
    if (!p || seenIds.has(p._id)) return;
    seenIds.add(p._id);
    queriedItems.push({
      _id: p._id,
      name: p.name,
      sku: p.sku,
      category: p.category,
      quantity: p.quantity,
      status: p.status,
      price: p.price,
      mrp: p.mrp,
      expiryDate: p.expiryDate,
      batchNumber: p.batchNumber || p.sku,
      rackLocation: p.rackLocation || "Main Shelf",
    });
  }

  // 1. Keyword & Token search for specific products / categories
  const filler = new Set([
    "the", "and", "for", "with", "have", "you", "need", "want", "what", "where",
    "give", "from", "some", "any", "tablet", "tablets", "medicine", "medicines",
    "please", "there", "about", "which", "available", "stock", "check"
  ]);
  const tokens = cleanMsg
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !filler.has(w));

  for (const token of tokens.slice(0, 5)) {
    const hits = productRepository.search(token, orgId);
    for (const hit of hits) {
      addItem(hit);
      if (queriedItems.length >= 15) break;
    }
    if (queriedItems.length >= 15) break;
  }

  // 2. Extracted medicine name search if no token hits
  if (queriedItems.length === 0) {
    const extractedName = extractMedicineNameOffline(cleanMsg);
    if (extractedName && extractedName.length >= 3) {
      const hits = productRepository.search(extractedName, orgId);
      for (const hit of hits) {
        addItem(hit);
        if (queriedItems.length >= 15) break;
      }
    }
  }

  // 3. Operational inventory category queries (only if no specific product was matched)
  if (queriedItems.length === 0 && orgInternalId) {
    const isExpiringQuery = /\b(expir(ing|y|ed)?|shelf life)\b/i.test(cleanMsg);
    const isOutOfStockQuery = /\b(out of stock|zero stock|unavailable|no stock|empty stock)\b/i.test(cleanMsg);
    const isLowStockQuery = /\b(low stock|low inventory|running low|reorder|shortage)\b/i.test(cleanMsg);
    const isAvailableQuery = /\b(all products|current inventory|what products|which products|list products|show products)\b/i.test(cleanMsg) ||
      (/\b(available|in stock)\b/i.test(cleanMsg) && !extractMedicineNameOffline(cleanMsg));

    if (isExpiringQuery) {
      const rows = db.prepare(`
        SELECT * FROM products
        WHERE organization_id = ? AND expiry_date IS NOT NULL
        ORDER BY expiry_date ASC LIMIT 15
      `).all(orgInternalId);
      for (const row of rows) {
        addItem(productRepository.findById(row.id));
      }
    } else if (isOutOfStockQuery) {
      const rows = db.prepare(`
        SELECT * FROM products
        WHERE organization_id = ? AND (quantity = 0 OR status = 'Out of Stock')
        ORDER BY name ASC LIMIT 15
      `).all(orgInternalId);
      for (const row of rows) {
        addItem(productRepository.findById(row.id));
      }
    } else if (isLowStockQuery) {
      const rows = db.prepare(`
        SELECT * FROM products
        WHERE organization_id = ? AND (status = 'Low Stock' OR (quantity > 0 AND quantity <= min_stock))
        ORDER BY quantity ASC LIMIT 15
      `).all(orgInternalId);
      for (const row of rows) {
        addItem(productRepository.findById(row.id));
      }
    } else if (isAvailableQuery) {
      const rows = db.prepare(`
        SELECT * FROM products
        WHERE organization_id = ? AND quantity > 0 AND status != 'Out of Stock'
        ORDER BY name ASC LIMIT 15
      `).all(orgInternalId);
      for (const row of rows) {
        addItem(productRepository.findById(row.id));
      }
    }
  }

  // Get in-stock category candidates (for alternatives)
  const categoryCandidates = [];
  const candidateCategories = [...new Set(queriedItems.map((i) => i.category).filter(Boolean))];

  for (const cat of candidateCategories.slice(0, 3)) {
    const alts = findAlternativesInSqlite(cat, null, orgId, 5);
    for (const alt of alts) {
      if (!seenIds.has(alt._id)) {
        seenIds.add(alt._id);
        categoryCandidates.push({
          _id: alt._id,
          name: alt.name,
          sku: alt.sku,
          category: alt.category,
          quantity: alt.quantity,
          status: alt.status,
          price: alt.price,
          mrp: alt.mrp,
          expiryDate: alt.expiryDate,
          batchNumber: alt.batchNumber || alt.sku,
          rackLocation: alt.rackLocation || "Shelf",
        });
        if (categoryCandidates.length >= 15) break;
      }
    }
  }

  // Pharmacy overview metrics
  let totalActiveProducts = 0;
  let lowStockCount = 0;
  try {
    const countRow = db
      .prepare("SELECT COUNT(*) as total FROM products WHERE organization_id = ?")
      .get(orgInternalId);
    totalActiveProducts = countRow?.total || 0;
    const lowStockRow = db
      .prepare(
        "SELECT COUNT(*) as low FROM products WHERE organization_id = ? AND status = 'Low Stock'"
      )
      .get(orgInternalId);
    lowStockCount = lowStockRow?.low || 0;
  } catch (_) {}

  return {
    queriedItems,
    categoryCandidates,
    pharmacySummary: {
      totalActiveProducts,
      lowStockCount,
      snapshotTimestamp: new Date().toISOString(),
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic Offline Handler (Strictly NO Local LLM — Zero Model Invocations)
// ─────────────────────────────────────────────────────────────────────────────
function handleOfflineDeterministicChat({ message, orgId, localContext }) {
  const cleanMessage = String(message || "").trim();

  // 1. If local inventory matched items exist, format factual SQLite inventory records
  if (localContext && localContext.queriedItems && localContext.queriedItems.length > 0) {
    const items = localContext.queriedItems;
    const now = new Date();

    const medicines = items.map((item) => {
      let isExpired = false;
      let isInvalidExpiry = false;

      if (item.expiryDate) {
        const parsedExpiry = new Date(item.expiryDate);
        if (isNaN(parsedExpiry.getTime())) {
          isInvalidExpiry = true;
          isExpired = true; // Safety: Never treat an invalid expiry date as confirmed unexpired stock
        } else if (parsedExpiry < now) {
          isExpired = true;
        }
      }

      let stockStatus = item.status;
      if (isInvalidExpiry) {
        stockStatus = "Invalid Expiry Date";
      } else if (isExpired) {
        stockStatus = "Expired";
      } else if (item.quantity === 0 || item.status === "Out of Stock") {
        stockStatus = "Out of Stock";
      }

      const isAvailable =
        !isExpired &&
        !isInvalidExpiry &&
        item.quantity > 0 &&
        item.status !== "Out of Stock";

      let precaution = "Verify patient history and expiry prior to dispensing";
      if (isInvalidExpiry) {
        precaution =
          "⚠️ DO NOT DISPENSE: Invalid expiry date in inventory records. Verify physical packaging before dispensing.";
      } else if (isExpired) {
        precaution = "⚠️ DO NOT DISPENSE: Product has expired.";
      }

      return {
        genericName: item.name,
        commonBrandNames: [item.name],
        category: item.category || "General",
        dosageGuideline: "Consult physician or product packaging for dosage",
        precaution,
        inventory: {
          available: isAvailable,
          matchedProduct: item.name,
          productId: item._id,
          currentStock: item.quantity,
          stockStatus,
          pricePerUnit: item.price,
          rackLocation: item.rackLocation || "Main Shelf",
          batchNumber: item.batchNumber || item.sku,
          expiryDate: item.expiryDate,
        },
      };
    });

    const inStock = medicines.filter((m) => m.inventory.available);
    const expired = medicines.filter(
      (m) =>
        m.inventory.stockStatus === "Expired" ||
        m.inventory.stockStatus === "Invalid Expiry Date"
    );
    const outOfStock = medicines.filter(
      (m) =>
        !m.inventory.available && m.inventory.stockStatus === "Out of Stock"
    );

    const alternatives = (localContext.categoryCandidates || []).slice(0, 3).map((a) => {
      let isAltExpired = false;
      let isAltInvalid = false;
      if (a.expiryDate) {
        const parsed = new Date(a.expiryDate);
        if (isNaN(parsed.getTime())) {
          isAltInvalid = true;
          isAltExpired = true;
        } else if (parsed < now) {
          isAltExpired = true;
        }
      }
      let altStockStatus = a.status;
      if (isAltInvalid) altStockStatus = "Invalid Expiry Date";
      else if (isAltExpired) altStockStatus = "Expired";
      else if (a.quantity === 0 || a.status === "Out of Stock") altStockStatus = "Out of Stock";

      return {
        productId: a._id,
        name: a.name,
        category: a.category,
        currentStock: a.quantity,
        stockStatus: altStockStatus,
        price: a.price,
        rackLocation: a.rackLocation || "Shelf",
        batchNumber: a.batchNumber || a.sku,
        expiryDate: a.expiryDate,
      };
    });

    let condition = "Local Inventory Record";
    let statusSummary;

    if (/\b(expir(ing|y|ed)?|shelf life)\b/i.test(cleanMessage)) {
      condition = "Inventory Expiry Status";
      statusSummary = expired.length > 0
        ? `Expiry Alert: Found ${expired.length} expired or expiring item(s) in local records:`
        : `Expiry Report: Found ${inStock.length} item(s) with recorded expiry dates (none expired):`;
    } else if (/\b(out of stock|zero stock|unavailable|no stock)\b/i.test(cleanMessage)) {
      condition = "Out of Stock Inventory";
      statusSummary = outOfStock.length > 0
        ? `Out of Stock Report: ${outOfStock.length} item(s) are currently depleted in local inventory:`
        : `Stock Status: All matching items are currently in stock.`;
    } else if (/\b(low stock|low inventory|running low|reorder|shortage)\b/i.test(cleanMessage)) {
      condition = "Low Stock Inventory";
      statusSummary = `Low Stock Alert: Found ${items.length} item(s) at or below reorder threshold:`;
    } else if (/\b(available|in stock|all products|current inventory)\b/i.test(cleanMessage)) {
      condition = "Available Inventory";
      statusSummary = `Available Inventory: Found ${inStock.length} item(s) in local stock valid to dispense:`;
    } else if (inStock.length > 0) {
      const excluded = [];
      if (expired.length > 0) excluded.push(`${expired.length} expired batch excluded`);
      if (outOfStock.length > 0) excluded.push(`${outOfStock.length} out of stock excluded`);
      const suffix = excluded.length > 0 ? ` (${excluded.join(", ")})` : "";
      statusSummary = `Found ${inStock.length} matching item(s) in local pharmacy stock${suffix}:`;
    } else if (expired.length > 0 && outOfStock.length === 0) {
      statusSummary = `All ${expired.length} matching item(s) in local inventory cannot be dispensed due to expiry:`;
    } else if (outOfStock.length > 0 && expired.length === 0) {
      statusSummary = `All ${outOfStock.length} matching item(s) are currently Out of Stock in local inventory:`;
    } else {
      statusSummary = `No matching items available in local inventory (${expired.length} expired, ${outOfStock.length} out of stock):`;
    }

    return {
      type: "medicine_suggestion",
      condition,
      severity: "mild",
      doctorConsultRequired: false,
      message: `[Offline Mode] ${statusSummary}`,
      medicines,
      alternatives,
      generalAdvice:
        "Offline Notice: Displaying live records directly from your local pharmacy SQLite database. AI symptom analysis and conversational recommendations require an active internet connection to connect with Mediblix Cloud.",
      provider: "local-db",
      offline: true,
      timestamp: new Date().toISOString(),
    };
  }

  // 2. Check for App Guidance navigation matches
  const guide = findOfflineGuide(cleanMessage);
  if (guide) {
    return {
      type: "app_guidance",
      message: `[Offline Mode] ${guide.message}`,
      steps: guide.steps,
      navigateTo: guide.navigateTo,
      pageTitle: guide.pageTitle,
      provider: "local-db",
      offline: true,
      timestamp: new Date().toISOString(),
    };
  }

  // 3. For any other query (e.g. general chat or symptom queries without local inventory match):
  // Honest explanation that internet connection is required for AI processing.
  return {
    type: "general",
    message:
      "MedAgent is currently offline (no internet connection). You can search your local database for medicine stock, batch numbers, expiry dates, or shelf locations by typing a medicine name (e.g. \"Dolo 650\"). Clinical symptom analysis, dosage recommendations, and conversational AI require an active internet connection to connect with Mediblix Cloud.",
    provider: "local-db",
    offline: true,
    timestamp: new Date().toISOString(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/medagent/chat — Main chat endpoint
// ─────────────────────────────────────────────────────────────────────────────
const handleChat = async (req, res) => {
  const { message, conversationHistory = [] } = req.body;

  if (!message || typeof message !== "string" || !message.trim()) {
    return res.status(400).json({ message: "Message is required" });
  }

  try {
    const orgId = await getTenantContext(req);

    // 1. Clinical Emergency Safety Gate (Zero latency, evaluated locally)
    if (detectEmergency(message)) {
      return res.json(EMERGENCY_REPLY);
    }

    // 2. Build Authoritative Local SQLite Inventory Snapshot (Strictly ZERO PII)
    const localContext = buildLocalContext(message, orgId);

    // 3. Local-First Inventory & App Guidance Short-Circuit (Instant SQLite, Zero Cloud/Gemini Calls)
    if (isInventoryOrGuidanceQuery(message)) {
      // 3a. Inventory lookup with matched items in local SQLite (Priority 1)
      if (localContext && localContext.queriedItems && localContext.queriedItems.length > 0) {
        res.setHeader("X-Mediblix-AI-Provider", "local-db");
        res.setHeader("X-Mediblix-AI-Model", "none");
        res.setHeader("X-Mediblix-AI-Fallback", "none");
        const localAnswer = handleOfflineDeterministicChat({
          message,
          orgId,
          localContext,
        });
        // Provide clean prompt header without offline banner
        const cleanMessage = (localAnswer.message || "").replace(/^\[Offline Mode\]\s*/i, "");
        return res.json({
          ...localAnswer,
          message: cleanMessage,
          provider: "local-db",
          offline: false,
          generalAdvice:
            "Authoritative live inventory record from local SQLite database. Dispensing pharmacist must verify physical stock, batch, and expiry.",
        });
      }

      // 3b. App Guidance (Navigation & How-To) - only if no specific product was matched
      const guide = findOfflineGuide(message);
      if (guide) {
        res.setHeader("X-Mediblix-AI-Provider", "local-db");
        res.setHeader("X-Mediblix-AI-Model", "none");
        res.setHeader("X-Mediblix-AI-Fallback", "none");
        return res.json({
          type: "app_guidance",
          message: guide.message,
          steps: guide.steps,
          navigateTo: guide.navigateTo,
          pageTitle: guide.pageTitle,
          provider: "local-db",
          offline: false,
          timestamp: new Date().toISOString(),
        });
      }

      // 3c. Reliable Inventory lookup where medicine was NOT found in local inventory
      const extractedMed = extractMedicineNameOffline(message);
      if (extractedMed && extractedMed.length >= 2) {
        res.setHeader("X-Mediblix-AI-Provider", "local-db");
        res.setHeader("X-Mediblix-AI-Model", "none");
        res.setHeader("X-Mediblix-AI-Fallback", "none");
        return res.json({
          type: "medicine_suggestion",
          condition: "Product Search",
          severity: "mild",
          doctorConsultRequired: false,
          message: `Product Not Found: "${extractedMed}" was not found in your local pharmacy inventory records.`,
          medicines: [
            {
              genericName: extractedMed,
              commonBrandNames: [extractedMed],
              category: "Uncategorized",
              dosageGuideline: "Verify packaging or medical prescription",
              precaution: "Not available in local stock",
              inventory: {
                available: false,
                matchedProduct: null,
                productId: null,
                currentStock: 0,
                stockStatus: "Not in Inventory",
                pricePerUnit: null,
                expiryDate: null,
              },
            },
          ],
          alternatives: [],
          generalAdvice:
            "The requested item is not listed in your pharmacy inventory. Check your Inventory page to add new products or create a purchase order to restock.",
          provider: "local-db",
          offline: false,
          timestamp: new Date().toISOString(),
        });
      }
    }

    // 4. Attempt Cloud Hybrid AI Request via HTTPS to AWS Backend (for Symptoms, Pharmacology, Drug Interactions, General Chat)
    const cloudResult = await cloudAIService.sendHybridChat({
      message,
      conversationHistory: Array.isArray(conversationHistory)
        ? conversationHistory.slice(-5)
        : [],
      localContext,
    });

    if (cloudResult.success && cloudResult.data) {
      res.setHeader("X-Mediblix-AI-Provider", "cloud-gemini");
      res.setHeader("X-Mediblix-AI-Model", "gemini-2.5-flash");
      res.setHeader("X-Mediblix-AI-Fallback", "none");
      return res.json(cloudResult.data);
    }

    // Handle Cloud Rate Limit
    if (cloudResult.rateLimited) {
      res.setHeader("Retry-After", cloudResult.retryAfterSeconds || 60);
      return res.status(429).json({
        type: "error",
        message: `Too many AI requests. Please wait ${cloudResult.retryAfterSeconds || 60} seconds before submitting another question.`,
        retryAfterSeconds: cloudResult.retryAfterSeconds || 60,
        provider: "cloud-gemini",
      });
    }

    // 4. Offline Fallback (Deterministic SQLite only — Strictly NO LOCAL AI MODEL)
    console.log(
      `[MedAgent] Cloud AI unavailable (${cloudResult.error || "offline"}), engaging deterministic SQLite offline mode`
    );
    res.setHeader("X-Mediblix-AI-Provider", "local-db");
    res.setHeader("X-Mediblix-AI-Model", "none");
    res.setHeader("X-Mediblix-AI-Fallback", "deterministic-sqlite");

    const offlineResponse = handleOfflineDeterministicChat({
      message,
      orgId,
      localContext,
    });
    return res.json(offlineResponse);
  } catch (error) {
    console.error("[MedAgent Error]", error.message || error);
    res.status(500).json({
      type: "error",
      message:
        "An unexpected error occurred while processing your request. Please try again or check the inventory page.",
    });
  }
};

// ─────────────────────────────────────────────────
// POST /api/medagent/alternatives — Direct alternatives lookup (SQLite only)
// ─────────────────────────────────────────────────
const getAlternatives = async (req, res) => {
  const { medicineName, category } = req.body;

  if (!medicineName) {
    return res.status(400).json({ message: "Medicine name is required" });
  }

  try {
    const orgId = await getTenantContext(req);
    const searchCategory = category || "General";
    const alts = findAlternativesInSqlite(searchCategory, medicineName, orgId, 5);

    return res.json({
      originalMedicine: medicineName,
      alternatives: alts.map((a) => ({
        productId: a._id,
        name: a.name,
        category: a.category,
        currentStock: a.quantity,
        stockStatus: a.status,
        price: a.price,
        expiryDate: a.expiryDate,
      })),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// ─────────────────────────────────────────────────
// GET /api/medagent/categories — List inventory categories (SQLite only)
// ─────────────────────────────────────────────────
const getCategories = async (req, res) => {
  try {
    const orgId = await getTenantContext(req);
    const orgInternalId = repositories.organizationRepository.findById(orgId)?.id;
    const db = getDatabase();

    const rows = db
      .prepare(
        "SELECT DISTINCT category FROM products WHERE organization_id = ? AND category IS NOT NULL ORDER BY category ASC"
      )
      .all(orgInternalId);

    res.json({ categories: rows.map((r) => r.category) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export { handleChat, getAlternatives, getCategories };
