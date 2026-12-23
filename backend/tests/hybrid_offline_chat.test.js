process.env.MEDIBLIX_DB_PATH = ":memory:";
process.env.JWT_SECRET = "mediblix_desktop_test_secret_32_characters_long_key";

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import repositories from "../../database/repositories/index.js";
import { handleChat } from "../controllers/medAgentController.js";
import cloudAIService from "../services/cloudAIService.js";

const { getDatabase, productRepository, organizationRepository } = repositories;

describe("Mediblix Desktop: Hybrid AI Chat & Deterministic Offline Test Suite", () => {
  let db;
  let testOrgId;

  beforeEach(() => {
    db = getDatabase();

    // Ensure default test organization exists in SQLite
    let org = organizationRepository.findByCode("DEFAULT");
    if (!org) {
      org = organizationRepository.create({
        name: "Test Pharmacy",
        code: "DEFAULT",
        contactPerson: "Pharmacist",
        contactEmail: "pharmacy@test.local",
        status: "Active",
      });
    }
    testOrgId = org._id || org.id;

    // Seed test products with batch numbers and physical rack locations
    const existingDolo = productRepository.findBySku("BAT-DOLO-01", testOrgId);
    if (!existingDolo) {
      productRepository.create({
        organizationId: testOrgId,
        name: "Dolo 650",
        sku: "BAT-DOLO-01",
        category: "Analgesics",
        quantity: 50,
        price: 32.0,
        mrp: 35.0,
        status: "In Stock",
        batchNumber: "BAT-DOLO-01",
        rackLocation: "Shelf A-1",
        expiryDate: "2027-12-31",
      });
    }

    const existingCrocin = productRepository.findBySku("BAT-CROC-02", testOrgId);
    if (!existingCrocin) {
      productRepository.create({
        organizationId: testOrgId,
        name: "Crocin 650",
        sku: "BAT-CROC-02",
        category: "Analgesics",
        quantity: 25,
        price: 30.0,
        mrp: 33.0,
        status: "In Stock",
        batchNumber: "BAT-CROC-02",
        rackLocation: "Shelf A-2",
        expiryDate: "2027-06-30",
      });
    }
  });

  it("1. Emergency Gate: Returns immediate emergency reply for red-flag symptoms", async () => {
    const req = {
      body: { message: "Patient has severe chest pain and breathlessness" },
      headers: {},
      user: { organization: testOrgId },
    };

    let result = null;
    const res = {
      json: (data) => {
        result = data;
        return res;
      },
      setHeader: () => {},
      status: () => res,
    };

    await handleChat(req, res);

    assert.ok(result);
    assert.equal(result.emergency, true);
    assert.equal(result.doctorConsultRequired, true);
    assert.equal(result.provider, "safety-gate");
    assert.equal(result.medicines.length, 0);
  });

  it("2. Online Mode: Routes to Cloud Hybrid AI when cloud service returns success", async () => {
    // Mock cloudAIService.sendHybridChat to return mock cloud Gemini response
    const originalSend = cloudAIService.sendHybridChat;
    cloudAIService.sendHybridChat = async ({ message, localContext }) => {
      // Verify localContext contains live stock from SQLite and zero PII
      assert.ok(localContext);
      assert.ok(Array.isArray(localContext.queriedItems));
      assert.ok(!localContext.customerName);
      assert.ok(!localContext.customerMobile);

      return {
        success: true,
        data: {
          type: "medicine_suggestion",
          condition: "Fever",
          severity: "mild",
          doctorConsultRequired: false,
          message: "Recommended OTC medicine from cloud analysis:",
          medicines: [
            {
              genericName: "Paracetamol 650mg",
              inventory: {
                available: true,
                matchedProduct: "Dolo 650",
                currentStock: 50,
                rackLocation: "Shelf A-1",
              },
            },
          ],
          provider: "cloud-gemini",
          model: "gemini-2.5-flash",
          offline: false,
        },
      };
    };

    const headers = {};
    let result = null;
    const req = {
      body: { message: "What do you suggest for mild fever? Do we have Dolo 650?" },
      headers: {},
      user: { organization: testOrgId },
    };
    const res = {
      setHeader: (k, v) => {
        headers[k] = v;
      },
      json: (data) => {
        result = data;
        return res;
      },
      status: () => res,
    };

    try {
      await handleChat(req, res);
      assert.ok(result);
      assert.equal(result.provider, "cloud-gemini");
      assert.equal(result.offline, false);
      assert.equal(headers["X-Mediblix-AI-Provider"], "cloud-gemini");
      assert.equal(headers["X-Mediblix-AI-Model"], "gemini-2.5-flash");
    } finally {
      cloudAIService.sendHybridChat = originalSend;
    }
  });

  it("3. Offline Mode: Queries SQLite deterministically for medicine stock without local LLM", async () => {
    // Mock cloudAIService to simulate offline/network failure
    const originalSend = cloudAIService.sendHybridChat;
    cloudAIService.sendHybridChat = async () => {
      return { success: false, isOffline: true, error: "NETWORK_UNREACHABLE" };
    };

    const headers = {};
    let result = null;
    const req = {
      body: { message: "Do we have Dolo 650 in stock?" },
      headers: {},
      user: { organization: testOrgId },
    };
    const res = {
      setHeader: (k, v) => {
        headers[k] = v;
      },
      json: (data) => {
        result = data;
        return res;
      },
      status: () => res,
    };

    try {
      await handleChat(req, res);
      assert.ok(result);
      assert.equal(result.offline, false);
      assert.equal(result.provider, "local-db");
      assert.equal(headers["X-Mediblix-AI-Provider"], "local-db");
      assert.equal(headers["X-Mediblix-AI-Model"], "none");
      assert.equal(headers["X-Mediblix-AI-Fallback"], "none");

      // Verify that real SQLite stock data is returned
      assert.ok(result.medicines && result.medicines.length > 0);
      const doloMatch = result.medicines.find((m) => m.genericName.toLowerCase().includes("dolo"));
      assert.ok(doloMatch);
      assert.equal(doloMatch.inventory.available, true);
      assert.equal(doloMatch.inventory.currentStock, 50);
      assert.equal(doloMatch.inventory.rackLocation, "Shelf A-1");
      assert.equal(doloMatch.inventory.batchNumber, "BAT-DOLO-01");
    } finally {
      cloudAIService.sendHybridChat = originalSend;
    }
  });

  it("4. Offline Mode: Returns deterministic App Guidance without local LLM", async () => {
    const originalSend = cloudAIService.sendHybridChat;
    cloudAIService.sendHybridChat = async () => {
      return { success: false, isOffline: true, error: "CLOUD_TIMEOUT" };
    };

    let result = null;
    const req = {
      body: { message: "How do I create a new customer bill?" },
      headers: {},
      user: { organization: testOrgId },
    };
    const res = {
      setHeader: () => {},
      json: (data) => {
        result = data;
        return res;
      },
      status: () => res,
    };

    try {
      await handleChat(req, res);
      assert.ok(result);
      assert.equal(result.type, "app_guidance");
      assert.equal(result.navigateTo, "/billing");
      assert.equal(result.provider, "local-db");
      assert.equal(result.offline, false);
      assert.ok(typeof result.message === "string" && result.message.length > 0);
      assert.ok(Array.isArray(result.steps) && result.steps.length > 0);
    } finally {
      cloudAIService.sendHybridChat = originalSend;
    }
  });

  it("5. Offline Mode: Honestly explains that internet connection is required for conversational AI", async () => {
    const originalSend = cloudAIService.sendHybridChat;
    cloudAIService.sendHybridChat = async () => {
      return { success: false, isOffline: true, error: "NETWORK_ERROR" };
    };

    let result = null;
    const req = {
      body: { message: "Hello! Can you write an essay about pharmacology?" },
      headers: {},
      user: { organization: testOrgId },
    };
    const res = {
      setHeader: () => {},
      json: (data) => {
        result = data;
        return res;
      },
      status: () => res,
    };

    try {
      await handleChat(req, res);
      assert.ok(result);
      assert.equal(result.type, "general");
      assert.equal(result.provider, "local-db");
      assert.equal(result.offline, true);
      assert.match(result.message, /internet connection/i);
    } finally {
      cloudAIService.sendHybridChat = originalSend;
    }
  });

  it("6. LocalContext: Verifies NO customer PII is extracted from SQLite", async () => {
    const originalSend = cloudAIService.sendHybridChat;
    let interceptedContext = null;

    cloudAIService.sendHybridChat = async ({ localContext }) => {
      interceptedContext = localContext;
      return { success: true, data: { type: "general", message: "OK", provider: "cloud-gemini" } };
    };

    const req = {
      body: { message: "What is the dosage of Dolo 650 for mild fever?" },
      headers: {},
      user: { organization: testOrgId },
    };
    const res = {
      setHeader: () => {},
      json: () => res,
      status: () => res,
    };

    try {
      await handleChat(req, res);
      assert.ok(interceptedContext);
      assert.ok(interceptedContext.queriedItems.length > 0);

      // Verify no customer fields exist in queried items
      for (const item of interceptedContext.queriedItems) {
        assert.equal(item.customer, undefined);
        assert.equal(item.customerName, undefined);
        assert.equal(item.customerMobile, undefined);
        assert.equal(item.patientName, undefined);
      }
    } finally {
      cloudAIService.sendHybridChat = originalSend;
    }
  });
});
