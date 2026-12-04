/**
 * Test Suite: Local-First Inventory Short-Circuit for MedAgent
 *
 * Tests all 11 required scenarios:
 * 1. Emergency query.
 * 2. Medicine available in local stock.
 * 3. Medicine absent from local inventory.
 * 4. Rack/location lookup.
 * 5. Low-stock query.
 * 6. App-guidance query.
 * 7. Symptom-related question.
 * 8. Drug interaction question.
 * 9. Mixed medical + inventory question.
 * 10. Inventory question with internet disconnected.
 * 11. Clinical question with internet disconnected.
 *
 * Verifies that inventory-only questions make ZERO Cloud calls.
 */

import jwt from "jsonwebtoken";
import { initDatabase } from "../../database/db.js";
import repositories from "../../database/repositories/index.js";
import { handleChat } from "../controllers/medAgentController.js";
import cloudAIService from "../services/cloudAIService.js";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { getOrCreateJwtSecret } = require("../../database/paths.js");

// Initialize SQLite
initDatabase();
// Use user 8 (arjun@app.com) whose organization is 7 (which contains products dolo, etc.)
const user = repositories.userRepository.findById(8);
const token = jwt.sign({ id: user._id }, getOrCreateJwtSecret(), { expiresIn: "1h" });

// Mock Express req and res
function createMockReqRes(message) {
  const req = {
    headers: { authorization: `Bearer ${token}` },
    body: { message, conversationHistory: [] }
  };

  const headers = {};
  let statusCode = 200;
  let jsonBody = null;

  const res = {
    setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
    status: (code) => { statusCode = code; return res; },
    json: (data) => { jsonBody = data; return res; },
    _getHeaders: () => headers,
    _getStatus: () => statusCode,
    _getBody: () => jsonBody
  };

  return { req, res };
}

// Track calls to cloudAIService.sendHybridChat
let cloudCallCount = 0;
let lastCloudPayload = null;
const originalSendHybridChat = cloudAIService.sendHybridChat;

cloudAIService.sendHybridChat = async (params) => {
  cloudCallCount++;
  lastCloudPayload = params;
  return originalSendHybridChat(params);
};

let passed = 0;
let failed = 0;

function assert(condition, testName, details = "") {
  if (condition) {
    console.log(`  ✓ PASS: ${testName}`);
    passed++;
  } else {
    console.error(`  ✗ FAIL: ${testName} - ${details}`);
    failed++;
  }
}

async function runTests() {
  console.log("\n=======================================================");
  console.log("MEDAGENT LOCAL-FIRST ROUTING TEST SUITE");
  console.log("=======================================================\n");

  // 1. Emergency query
  {
    cloudCallCount = 0;
    const { req, res } = createMockReqRes("Patient has severe chest pain and difficulty breathing");
    await handleChat(req, res);
    const body = res._getBody();
    assert(
      body.emergency === true && body.doctorConsultRequired === true && cloudCallCount === 0,
      "TC-1: Emergency Query",
      `Expected emergency reply with 0 cloud calls, got emergency=${body.emergency}, cloudCalls=${cloudCallCount}`
    );
  }

  // 2. Medicine available in local stock
  {
    cloudCallCount = 0;
    const { req, res } = createMockReqRes("Do we have dolo in stock?");
    await handleChat(req, res);
    const body = res._getBody();
    const headers = res._getHeaders();
    assert(
      body.type === "medicine_suggestion" &&
      body.provider === "local-db" &&
      body.medicines?.some(m => m.genericName.toLowerCase().includes("dolo")) &&
      cloudCallCount === 0 &&
      headers["x-mediblix-ai-provider"] === "local-db",
      "TC-2: Medicine Available in Local Stock",
      `Expected local-db provider with 0 cloud calls, got provider=${body.provider}, cloudCalls=${cloudCallCount}`
    );
  }

  // 3. Medicine absent from local inventory
  {
    cloudCallCount = 0;
    const { req, res } = createMockReqRes("Do we have NonExistentDrugXYZ999 available?");
    await handleChat(req, res);
    const body = res._getBody();
    assert(
      body.type === "medicine_suggestion" &&
      body.provider === "local-db" &&
      body.message.includes("not found in your local pharmacy inventory") &&
      cloudCallCount === 0,
      "TC-3: Medicine Absent from Local Inventory",
      `Expected local 'not found' response with 0 cloud calls, got msg="${body.message}", cloudCalls=${cloudCallCount}`
    );
  }

  // 4. Rack / Location lookup
  {
    cloudCallCount = 0;
    const { req, res } = createMockReqRes("Where is dolo kept?");
    await handleChat(req, res);
    const body = res._getBody();
    assert(
      body.provider === "local-db" &&
      body.medicines?.length > 0 &&
      cloudCallCount === 0,
      "TC-4: Rack / Location Lookup",
      `Expected local-db provider with 0 cloud calls, got provider=${body.provider}, cloudCalls=${cloudCallCount}`
    );
  }

  // 5. Low-stock query
  {
    cloudCallCount = 0;
    const { req, res } = createMockReqRes("Show low stock items");
    await handleChat(req, res);
    const body = res._getBody();
    assert(
      body.provider === "local-db" &&
      body.condition === "Low Stock Inventory" &&
      cloudCallCount === 0,
      "TC-5: Low-stock Operational Query",
      `Expected local-db condition='Low Stock Inventory' with 0 cloud calls, got condition=${body.condition}, cloudCalls=${cloudCallCount}`
    );
  }

  // 6. App-guidance query
  {
    cloudCallCount = 0;
    const { req, res } = createMockReqRes("How to upload invoice?");
    await handleChat(req, res);
    const body = res._getBody();
    assert(
      body.type === "app_guidance" &&
      body.navigateTo === "/ai-import" &&
      body.provider === "local-db" &&
      cloudCallCount === 0,
      "TC-6: App-guidance Query",
      `Expected app_guidance to /ai-import with 0 cloud calls, got type=${body.type}, navigateTo=${body.navigateTo}, cloudCalls=${cloudCallCount}`
    );
  }

  // 7. Symptom-related question (Must pass to Cloud)
  {
    cloudCallCount = 0;
    const { req, res } = createMockReqRes("Customer has severe headache and high fever. What should I give?");
    await handleChat(req, res);
    assert(
      cloudCallCount === 1,
      "TC-7: Symptom-related Question",
      `Expected exactly 1 cloud call for symptom question, got ${cloudCallCount}`
    );
  }

  // 8. Drug interaction question (Must pass to Cloud)
  {
    cloudCallCount = 0;
    const { req, res } = createMockReqRes("Can a patient take Paracetamol and Ciprofloxacin together? Any drug interaction?");
    await handleChat(req, res);
    assert(
      cloudCallCount === 1,
      "TC-8: Drug Interaction Question",
      `Expected exactly 1 cloud call for drug interaction question, got ${cloudCallCount}`
    );
  }

  // 9. Mixed medical + inventory question (Must pass to Cloud with localContext)
  {
    cloudCallCount = 0;
    const { req, res } = createMockReqRes("Customer has cold and fever. Do we have dolo in stock?");
    await handleChat(req, res);
    assert(
      cloudCallCount === 1 &&
      lastCloudPayload &&
      lastCloudPayload.localContext?.queriedItems?.length > 0,
      "TC-9: Mixed Medical + Inventory Question",
      `Expected exactly 1 cloud call with populated localContext, got cloudCalls=${cloudCallCount}`
    );
  }

  // 10. Inventory question with internet disconnected (Simulate cloud failure)
  {
    cloudAIService.sendHybridChat = async () => {
      throw new Error("Simulated network down / offline");
    };

    cloudCallCount = 0;
    const { req, res } = createMockReqRes("Do we have dolo in stock?");
    await handleChat(req, res);
    const body = res._getBody();
    assert(
      body.provider === "local-db" &&
      cloudCallCount === 0,
      "TC-10: Inventory Question With Internet Disconnected",
      `Expected instant local-db response without touching cloud, got provider=${body.provider}`
    );
  }

  // 11. Clinical question with internet disconnected (Simulate cloud failure -> offline fallback)
  {
    let simulatedCloudCalled = 0;
    cloudAIService.sendHybridChat = async () => {
      simulatedCloudCalled++;
      return { success: false, isOffline: true, error: "NETWORK_ERROR" };
    };

    const { req, res } = createMockReqRes("Customer has skin rash and itching. What medicine to give?");
    await handleChat(req, res);
    const body = res._getBody();
    assert(
      simulatedCloudCalled === 1 &&
      body.provider === "local-db" &&
      body.offline === true,
      "TC-11: Clinical Question With Internet Disconnected",
      `Expected safe fallback to offline deterministic chat, got offline=${body.offline}, provider=${body.provider}`
    );
  }

  console.log("\n=======================================================");
  console.log(`TEST SUMMARY: ${passed} Passed, ${failed} Failed`);
  console.log("=======================================================\n");

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error("Test execution error:", err);
  process.exit(1);
});
