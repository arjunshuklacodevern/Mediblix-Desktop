/**
 * Mediblix Desktop — Invoice Parsing Resilience & Offline Fallback Test Suite
 *
 * Verifies:
 *  1. Gemini success (Tier 1 preferred, 200 JSON array + provider header)
 *  2. Retryable transient 503 recovery via bounded exponential backoff
 *  3. Retryable transient 429 recovery honoring Retry-After
 *  4. Gemini daily quota exhaustion (429) -> automatic offline digital PDF fallback (200)
 *  5. Gemini 503 / network offline failure -> automatic offline fallback (digital PDF & Windows OCR image)
 *  6. Offline extraction low-confidence / unreadable PDF -> HTTP 422 + manual correction metadata
 *  7. Non-retryable 401 auth fails immediately without retrying
 *  8. Concurrent duplicate parse-invoice deduplication (1 Gemini call)
 *  9. Malformed PDF, unsupported file, and offline audio rejection
 */

import path from "path";
import fs from "fs";
import os from "os";
import http from "http";
import { createRequire } from "module";
import PDFDocument from "pdfkit";

const require = createRequire(import.meta.url);

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "mediblix_invoice_resilience_secret_2026_0123456789";
process.env.ADMIN_PASSWORD = "InvoiceTestAdminPass2026";
process.env.MEDIBLIX_LOCAL_AI_BASE_URL = "http://127.0.0.1:59998";
process.env.MEDIBLIX_GEMINI_TIMEOUT_MS = "5000";
process.env.MEDIBLIX_GEMINI_RETRY_BASE_MS = "40";
process.env.MEDIBLIX_GEMINI_MAX_RETRY_DELAY_MS = "2500";
process.env.MEDIBLIX_GEMINI_MAX_RETRIES = "2";

const tmpDb = path.join(os.tmpdir(), `mediblix_invoice_res_${Date.now()}.db`);
process.env.MEDIBLIX_DB_PATH = tmpDb;

const { initDatabase, closeDatabase } = require("../../database/db.js");
initDatabase(tmpDb);

const repositories = require("../../database/repositories/index.js");
const { userRepository, organizationRepository } = repositories;

const { default: app } = await import("../index.js");
const aiProvider = (await import("../services/aiProvider.js")).default;
const documentProcessor = (await import("../services/documentProcessor.js")).default;
const offlineInvoiceParser = (await import("../services/offlineInvoiceParser.js")).default;
const { AI_ERROR, AIError } = await import("../services/aiErrors.js");

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.error(`  ✗ FAIL: ${label}`);
    failed++;
  }
}

function buildPdf(lines) {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ margin: 40 });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    lines.forEach((l) => doc.fontSize(12).text(l));
    doc.end();
  });
}

let server;
let token;

function api(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port: server.address().port,
        path: urlPath,
        method,
        agent: false,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch {
            json = raw;
          }
          resolve({ status: res.statusCode, headers: res.headers, json });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function withGeminiSequence(handler, { probeStatus = 200, probeThrows = false } = {}) {
  const realFetch = global.fetch;
  let postCalls = 0;
  const callTimes = [];

  global.fetch = async (url, options) => {
    const target = String(url);
    if (target.startsWith("https://generativelanguage.googleapis.com/")) {
      if (!options || options.method !== "POST") {
        if (probeThrows) {
          const err = new Error("getaddrinfo ENOTFOUND generativelanguage.googleapis.com");
          err.code = "ENOTFOUND";
          throw err;
        }
        return new Response("{}", { status: probeStatus, headers: { "Content-Type": "application/json" } });
      }
      postCalls += 1;
      callTimes.push(Date.now());
      const resSpec = await handler(postCalls, options);
      if (resSpec instanceof Error) throw resSpec;
      return new Response(JSON.stringify(resSpec.body), {
        status: resSpec.status,
        headers: {
          "Content-Type": "application/json",
          ...(resSpec.headers || {}),
        },
      });
    }
    return realFetch(url, options);
  };

  aiProvider.resetCaches();
  return {
    getPostCalls: () => postCalls,
    getCallTimes: () => callTimes,
    restore: () => {
      global.fetch = realFetch;
      aiProvider.resetCaches();
    },
  };
}

const okInvoiceBody = (items = [{ name: "Azithromycin 500mg", sku: "AZI-500", quantity: 10, price: 85, expiryDate: "2027-08-01" }]) => ({
  candidates: [{ content: { parts: [{ text: JSON.stringify(items) }] } }],
});

const dailyQuotaErrorBody = () => ({
  error: {
    code: 429,
    status: "RESOURCE_EXHAUSTED",
    message: "You exceeded your current quota, please check your plan and billing details.",
    details: [
      {
        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier", quotaValue: "20" }],
      },
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "25202s" },
    ],
  },
});

async function run() {
  console.log("==================================================================");
  console.log(" Mediblix Desktop — Invoice Parsing & Offline Fallback Test Suite ");
  console.log("==================================================================");

  const defaultOrg = organizationRepository.findByCode("DEFAULT");
  userRepository.create({
    name: "Invoice Tester",
    email: "invoice.tester@mediblix.local",
    password: "InvoiceTestPass2026!",
    role: "staff",
    organization: defaultOrg._id,
  });

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  const login = await api("POST", "/api/users/login", {
    email: "invoice.tester@mediblix.local",
    password: "InvoiceTestPass2026!",
  });
  token = login.json?.token;
  assert(login.status === 200 && Boolean(token), "Staff login succeeds");

  process.env.GEMINI_API_KEY = "AIzaTestResilienceKeyNotReal12345";
  const validPdf = await buildPdf([
    "MEDIBLIX PHARMA DISTRIBUTORS",
    "Invoice No: INV-2026-101  GSTIN: 27AAACC1234F1Z5",
    "1. Azithromycin 500mg | BAT-500 | HSN 3004 | Qty 10 | Rate 85.00 | Exp 2027-08-01",
    "2. Paracetamol 650mg | BAT-650 | Qty 20 | Price 32.00 | Exp 2028-02-28",
    "Grand Total: 1490.00",
  ]);
  const validPdfB64 = validPdf.toString("base64");

  const unreadablePdf = await buildPdf([
    "Thank you for your business!",
    "Authorized Signatory",
    "Terms and conditions apply.",
  ]);

  // 1. Successful Gemini parsing (Tier 1 preferred)
  console.log("\n[1] Gemini success (Tier 1 preferred)");
  {
    const stub = await withGeminiSequence(() => ({ status: 200, body: okInvoiceBody() }));
    try {
      const res = await api("POST", "/api/ai/parse-invoice", {
        fileData: validPdfB64,
        mimeType: "application/pdf",
      });
      assert(res.status === 200 && Array.isArray(res.json), "Returns 200 and JSON array");
      assert(res.json[0]?.name === "Azithromycin 500mg", "Extracted item preserved");
      assert(res.headers["x-mediblix-ai-provider"] === "gemini", "Provider header is gemini");
      assert(stub.getPostCalls() === 1, "Single Gemini call made on success");
    } finally {
      stub.restore();
    }
  }

  // 2. Retryable 503 recovers on 3rd attempt
  console.log("\n[2] Retryable 503 recovers with exponential backoff");
  {
    const stub = await withGeminiSequence((attempt) => {
      if (attempt < 3) {
        return { status: 503, body: { error: { code: 503, message: "Service temporarily overloaded" } } };
      }
      return { status: 200, body: okInvoiceBody() };
    });
    try {
      const res = await api("POST", "/api/ai/parse-invoice", {
        fileData: validPdfB64,
        mimeType: "application/pdf",
      });
      assert(res.status === 200 && res.headers["x-mediblix-ai-provider"] === "gemini", "Recovered via Gemini on retry");
      assert(stub.getPostCalls() === 3, `Made 3 attempts (actual: ${stub.getPostCalls()})`);
    } finally {
      stub.restore();
    }
  }

  // 3. Retryable 429 rate-limit respects Retry-After and recovers
  console.log("\n[3] Retryable 429 rate-limit honors Retry-After and recovers");
  {
    const stub = await withGeminiSequence((attempt) => {
      if (attempt === 1) {
        return {
          status: 429,
          headers: { "Retry-After": "1" },
          body: { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Rate limit exceeded (RPM)." } },
        };
      }
      return { status: 200, body: okInvoiceBody() };
    });
    try {
      const res = await api("POST", "/api/ai/parse-invoice", {
        fileData: validPdfB64,
        mimeType: "application/pdf",
      });
      const times = stub.getCallTimes();
      const gapMs = times.length >= 2 ? times[1] - times[0] : 0;
      assert(res.status === 200 && res.headers["x-mediblix-ai-provider"] === "gemini", "Recovered from transient 429");
      assert(stub.getPostCalls() === 2, `Made 2 attempts (actual: ${stub.getPostCalls()})`);
      assert(gapMs >= 900, `Respected Retry-After: 1s header (elapsed ${gapMs}ms)`);
    } finally {
      stub.restore();
    }
  }

  // 4. Gemini daily quota exhaustion (429) -> automatic offline digital PDF fallback
  console.log("\n[4] Gemini quota exhaustion (429) falls back to offline PDF parser");
  {
    const stub = await withGeminiSequence(() => ({ status: 429, body: dailyQuotaErrorBody() }));
    try {
      const res = await api("POST", "/api/ai/parse-invoice", {
        fileData: validPdfB64,
        mimeType: "application/pdf",
      });
      assert(stub.getPostCalls() === 1, `Daily quota exhaustion does not waste retries (calls: ${stub.getPostCalls()})`);
      assert(res.status === 200 && Array.isArray(res.json), `Returns 200 via offline fallback (actual: ${res.status})`);
      assert(res.headers["x-mediblix-ai-provider"] === "offline-pdf", `Provider header is offline-pdf (actual: ${res.headers["x-mediblix-ai-provider"]})`);
      assert(res.headers["x-mediblix-ai-fallback"] === "AI_GEMINI_QUOTA", `Fallback reason header is AI_GEMINI_QUOTA`);
      assert(res.json.length === 2, `Extracted 2 invoice items offline (actual: ${res.json.length})`);
      assert(res.json[0]?.sku === "BAT-500" && res.json[0]?.hsn === "3004" && res.json[0]?.quantity === 10 && res.json[0]?.price === 85, "Item 1 fields preserved");
      assert(res.json[1]?.sku === "BAT-650" && res.json[1]?.expiryDate === "2028-02-28", "Item 2 fields preserved");
    } finally {
      stub.restore();
    }
  }

  // 5. Gemini 503 & Network Failure -> automatic offline fallback (PDF + Windows OCR)
  console.log("\n[5] Gemini 503 & network offline fall back automatically (PDF + Windows OCR)");
  {
    const stub503 = await withGeminiSequence(() => ({
      status: 503,
      body: { error: { code: 503, message: "Backend unavailable" } },
    }));
    try {
      const res = await api("POST", "/api/ai/parse-invoice", {
        fileData: validPdfB64,
        mimeType: "application/pdf",
      });
      assert(res.status === 200 && res.headers["x-mediblix-ai-provider"] === "offline-pdf", "Persistent 503 falls back to offline PDF parser");
      assert(res.headers["x-mediblix-ai-fallback"] === "AI_GEMINI_UNAVAILABLE", "Fallback header records AI_GEMINI_UNAVAILABLE");
    } finally {
      stub503.restore();
    }

    const stubOffline = await withGeminiSequence(() => ({ status: 500, body: {} }), { probeThrows: true });
    try {
      const res = await api("POST", "/api/ai/parse-invoice", {
        fileData: validPdfB64,
        mimeType: "application/pdf",
      });
      assert(stubOffline.getPostCalls() === 0, "Network offline skips Gemini call cleanly");
      assert(res.status === 200 && res.headers["x-mediblix-ai-provider"] === "offline-pdf", "Network offline uses offline PDF parser");
      assert(res.headers["x-mediblix-ai-fallback"] === "AI_OFFLINE", "Fallback header records AI_OFFLINE");
    } finally {
      stubOffline.restore();
    }

    if (process.platform === "win32") {
      const pages = await documentProcessor.renderPdfPages(validPdf, { maxPages: 1 });
      const stubOcr = await withGeminiSequence(() => ({ status: 429, body: dailyQuotaErrorBody() }));
      try {
        const res = await api("POST", "/api/ai/parse-invoice", {
          fileData: pages[0].base64,
          mimeType: "image/png",
        });
        assert(res.status === 200 && Array.isArray(res.json), `PNG image fell back to Windows OCR (status: ${res.status})`);
        assert(res.headers["x-mediblix-ai-provider"] === "offline-ocr", `Provider header is offline-ocr (actual: ${res.headers["x-mediblix-ai-provider"]})`);
        assert(res.json.length >= 1 && res.json[0]?.quantity === 10, "Windows OCR extracted invoice item quantity and price");
      } finally {
        stubOcr.restore();
      }
    }
  }

  // 6. Unreadable / low-confidence invoice offline -> 422 + manual entry metadata
  console.log("\n[6] Low-confidence offline extraction triggers clear 422 + manual entry hint");
  {
    const stub = await withGeminiSequence(() => ({ status: 429, body: dailyQuotaErrorBody() }));
    try {
      const res = await api("POST", "/api/ai/parse-invoice", {
        fileData: unreadablePdf.toString("base64"),
        mimeType: "application/pdf",
      });
      assert(res.status === 422, `Low-confidence invoice returns HTTP 422 (actual: ${res.status})`);
      assert(res.json?.code === "AI_INVALID_OUTPUT", `Code is AI_INVALID_OUTPUT (actual: ${res.json?.code})`);
      assert(res.json?.details?.fallbackAttempted === true && res.json?.details?.canManualEdit === true, "Includes fallbackAttempted and canManualEdit metadata");
      assert(/manually/i.test(res.json?.message || ""), "Message guides user to enter items manually");
    } finally {
      stub.restore();
    }
  }

  // 7. Non-retryable 401 auth error surfaces explicitly without retrying
  console.log("\n[7] Non-retryable 401 auth error fails immediately");
  {
    const stubAuth = await withGeminiSequence(() => ({
      status: 401,
      body: { error: { code: 401, message: "API key not valid" } },
    }));
    try {
      const res = await api("POST", "/api/ai/parse-invoice", {
        fileData: validPdfB64,
        mimeType: "application/pdf",
      });
      assert(stubAuth.getPostCalls() === 1, `401 invalid API key is never retried (calls: ${stubAuth.getPostCalls()})`);
      assert(res.status === 503 && /API key/i.test(res.json?.message || ""), "Auth error message surfaced cleanly");
    } finally {
      stubAuth.restore();
    }
  }

  // 8. Concurrent duplicate invoice deduplication
  console.log("\n[8] Concurrent duplicate parse-invoice deduplication");
  {
    const stub = await withGeminiSequence(async () => {
      await new Promise((r) => setTimeout(r, 120));
      return { status: 200, body: okInvoiceBody() };
    });
    try {
      const [resA, resB] = await Promise.all([
        api("POST", "/api/ai/parse-invoice", { fileData: validPdfB64, mimeType: "application/pdf" }),
        api("POST", "/api/ai/parse-invoice", { fileData: validPdfB64, mimeType: "application/pdf" }),
      ]);
      assert(resA.status === 200 && resB.status === 200, "Both concurrent callers receive 200");
      assert(resA.json[0]?.name === "Azithromycin 500mg" && resB.json[0]?.name === "Azithromycin 500mg", "Both callers receive parsed items");
      assert(stub.getPostCalls() === 1, `Coalesced duplicate requests into 1 Gemini call (actual: ${stub.getPostCalls()})`);
    } finally {
      stub.restore();
    }
  }

  // 9. Malformed PDF, unsupported file, and offline audio handling
  console.log("\n[9] Malformed PDF, unsupported file & offline audio handling");
  {
    const stub = await withGeminiSequence(() => ({ status: 429, body: dailyQuotaErrorBody() }));
    try {
      const corruptPdfRes = await api("POST", "/api/ai/parse-invoice", {
        fileData: Buffer.from("NOT_A_REAL_PDF_FILE_CONTENT").toString("base64"),
        mimeType: "application/pdf",
      });
      assert(corruptPdfRes.status === 400 && corruptPdfRes.json?.code === "AI_INPUT_INVALID", "Malformed PDF returns 400 AI_INPUT_INVALID");

      const unsupportedRes = await api("POST", "/api/ai/parse-invoice", {
        fileData: Buffer.from("plain text invoice").toString("base64"),
        mimeType: "text/plain",
      });
      assert(unsupportedRes.status === 415 && unsupportedRes.json?.code === "AI_INPUT_UNSUPPORTED", "Unsupported file returns 415 AI_INPUT_UNSUPPORTED");
      assert(stub.getPostCalls() === 0, `Zero Gemini calls made for invalid inputs (calls: ${stub.getPostCalls()})`);

      const audioRes = await api("POST", "/api/ai/parse-invoice", {
        fileData: Buffer.from("fake-webm-audio").toString("base64"),
        mimeType: "audio/webm",
      });
      assert(audioRes.status === 503 && /audio/i.test(audioRes.json?.message || ""), "Offline audio fails cleanly with 503 message");
    } finally {
      stub.restore();
    }
  }

  // 10. OCR unavailable fallback on PDFs with and without extracted text
  console.log("\n[10] OCR unavailable fallback behavior on PDFs");
  {
    const failingOcrRunner = async () => {
      throw new AIError(AI_ERROR.LOCAL_UNAVAILABLE, "Offline OCR unavailable");
    };

    // 10a. Non-empty but insufficient extracted PDF text -> AI_INVALID_OUTPUT (422, canManualEdit)
    let insufficientErr = null;
    try {
      await offlineInvoiceParser.parseInvoiceOffline(
        [{ kind: "pdf", mimeType: "application/pdf", buffer: unreadablePdf }],
        { ocrRunner: failingOcrRunner }
      );
    } catch (err) {
      insufficientErr = err;
    }
    assert(
      insufficientErr?.code === AI_ERROR.INVALID_OUTPUT.code &&
        insufficientErr?.statusCode === 422 &&
        insufficientErr?.details?.canManualEdit === true,
      "OCR unavailable with non-empty insufficient PDF text returns AI_INVALID_OUTPUT (422) with canManualEdit"
    );

    // 10b. Empty extracted PDF text -> preserves AI_LOCAL_UNAVAILABLE
    const blankPdf = await buildPdf([]);
    let emptyErr = null;
    try {
      await offlineInvoiceParser.parseInvoiceOffline(
        [{ kind: "pdf", mimeType: "application/pdf", buffer: blankPdf }],
        { ocrRunner: failingOcrRunner }
      );
    } catch (err) {
      emptyErr = err;
    }
    assert(
      emptyErr?.code === AI_ERROR.LOCAL_UNAVAILABLE.code,
      "OCR unavailable with empty extracted PDF text preserves AI_LOCAL_UNAVAILABLE"
    );
  }
}

run()
  .catch((err) => {
    console.error("Unexpected suite error:", err);
    failed++;
  })
  .finally(async () => {
    try {
      server?.closeAllConnections?.();
      await new Promise((r) => (server ? server.close(r) : r()));
    } catch {}
    closeDatabase();
    for (const ext of ["", "-wal", "-shm"]) {
      try {
        fs.unlinkSync(tmpDb + ext);
      } catch {}
    }

    console.log("\n==================================================================");
    console.log(` Summary: ${passed} Passed, ${failed} Failed`);
    console.log("==================================================================");
    process.exit(failed > 0 ? 1 : 0);
  });
