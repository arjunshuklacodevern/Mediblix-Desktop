/**
 * Automated Verification of Middleware Password Gate & Change-Password Controller
 *
 * Verifies that when a user has mustChangePassword === true:
 * 1. Calls to operational business routes (/api/products, /api/medagent) are blocked with HTTP 403
 * 2. Calls to /api/users/change-initial-password, /api/users/logout, and /api/users/me are permitted
 * 3. changeInitialPassword strictly requires currentPassword (400 if missing, 401 if incorrect)
 * 4. changeInitialPassword strictly enforces password complexity (8+ chars, letters + numbers)
 * 5. After password change, business routes are unblocked and old tokens are invalidated
 */

import path from "path";
import fs from "fs";
import os from "os";
import jwt from "jsonwebtoken";
import { fileURLToPath } from "url";
import { createRequire } from "module";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const { initDatabase, closeDatabase } = require("../../database/db.js");
const userRepository = require("../../database/repositories/userRepository.js");
const organizationRepository = require("../../database/repositories/organizationRepository.js");

function assert(condition, message) {
  if (!condition) {
    throw new Error(`[ASSERTION FAILED]: ${message}`);
  }
}

async function runPasswordGateTest() {
  console.log("=== [PASSWORD GATE MIDDLEWARE & CONTROLLER VERIFICATION] ===");
  process.env.JWT_SECRET = "test-jwt-secret-for-password-gate-32charslong";
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mediblix-gate-test-"));
  const testDb = path.join(tempDir, "gate_test.db");

  try {
    initDatabase(testDb);
    const defaultOrg = organizationRepository.findByCode("DEFAULT");
    const initialTempPassword = "TempLegacyPassword2026";
    const manager = userRepository.create({
      organization: defaultOrg._id,
      name: "Pharmacy Manager",
      email: "manager@mediblix.local",
      password: initialTempPassword,
      role: "org_admin",
      isAdmin: true,
      mustChangePassword: true,
    });
    assert(manager && manager.mustChangePassword === true, "Manager must have mustChangePassword = true");

    const jwtSecret = process.env.JWT_SECRET;
    const token = jwt.sign(
      { id: manager._id, sessionVersion: manager.sessionVersion || 1 },
      jwtSecret,
      { expiresIn: "1d" }
    );

    const { protect } = await import("../utils/authMiddleware.js");
    const { changeInitialPassword } = await import("../controllers/authController.js");

    // ------------------------------------------------------------------------
    // TEST 1: Calling /api/products when mustChangePassword === true -> HTTP 403
    // ------------------------------------------------------------------------
    let productsStatusCode = null;
    let productsPayload = null;
    const reqProducts = {
      headers: { authorization: `Bearer ${token}` },
      baseUrl: "/api/products",
      path: "/",
      originalUrl: "/api/products/",
    };
    const resProducts = {
      status(code) {
        productsStatusCode = code;
        return this;
      },
      json(payload) {
        productsPayload = payload;
      },
    };

    await protect(reqProducts, resProducts, () => {});
    assert(productsStatusCode === 403, `Expected HTTP 403 for /api/products, got ${productsStatusCode}`);
    assert(productsPayload && productsPayload.mustChangePassword === true, "Missing mustChangePassword in 403 response");
    console.log(`  ✓ Business API (/api/products) blocked with HTTP ${productsStatusCode}: "${productsPayload.message}"`);

    // ------------------------------------------------------------------------
    // TEST 2: Calling /api/medagent when mustChangePassword === true -> HTTP 403
    // ------------------------------------------------------------------------
    let aiStatusCode = null;
    let aiPayload = null;
    const reqMedAgent = {
      headers: { authorization: `Bearer ${token}` },
      baseUrl: "/api/medagent",
      path: "/chat",
      originalUrl: "/api/medagent/chat",
    };
    const resMedAgent = {
      status(code) {
        aiStatusCode = code;
        return this;
      },
      json(payload) {
        aiPayload = payload;
      },
    };

    await protect(reqMedAgent, resMedAgent, () => {});
    assert(aiStatusCode === 403, `Expected HTTP 403 for /api/medagent, got ${aiStatusCode}`);
    console.log(`  ✓ MedAgent API (/api/medagent) blocked with HTTP ${aiStatusCode}: "${aiPayload.message}"`);

    // ------------------------------------------------------------------------
    // TEST 3: Calling /api/users routes with strict HTTP methods
    // ------------------------------------------------------------------------
    // 3A: POST /api/users/change-initial-password -> Permitted
    let changePwdPassed = false;
    const reqChangePwd = {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      baseUrl: "/api/users",
      path: "/change-initial-password",
      originalUrl: "/api/users/change-initial-password",
    };
    await protect(reqChangePwd, {}, () => { changePwdPassed = true; });
    assert(changePwdPassed, "POST /api/users/change-initial-password was blocked by protect middleware!");
    console.log("  ✓ POST /api/users/change-initial-password permitted through protect middleware");

    // 3B: GET /api/users/change-initial-password -> BLOCKED (403)
    let getChangePwdBlocked = false;
    await protect(
      { method: "GET", headers: { authorization: `Bearer ${token}` }, baseUrl: "/api/users", path: "/change-initial-password", originalUrl: "/api/users/change-initial-password" },
      { status(code) { if (code === 403) getChangePwdBlocked = true; return this; }, json() {} },
      () => {}
    );
    assert(getChangePwdBlocked, "GET /api/users/change-initial-password was not blocked with 403!");
    console.log("  ✓ GET /api/users/change-initial-password rejected with HTTP 403 (invalid method)");

    // 3C: POST /api/users/logout -> Permitted
    let logoutPassed = false;
    const reqLogout = {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      baseUrl: "/api/users",
      path: "/logout",
      originalUrl: "/api/users/logout",
    };
    await protect(reqLogout, {}, () => { logoutPassed = true; });
    assert(logoutPassed, "POST /api/users/logout was blocked by protect middleware!");
    console.log("  ✓ POST /api/users/logout permitted through protect middleware");

    // 3D: GET /api/users/logout -> BLOCKED (403)
    let getLogoutBlocked = false;
    await protect(
      { method: "GET", headers: { authorization: `Bearer ${token}` }, baseUrl: "/api/users", path: "/logout", originalUrl: "/api/users/logout" },
      { status(code) { if (code === 403) getLogoutBlocked = true; return this; }, json() {} },
      () => {}
    );
    assert(getLogoutBlocked, "GET /api/users/logout was not blocked with 403!");
    console.log("  ✓ GET /api/users/logout rejected with HTTP 403 (invalid method)");

    // 3E: GET /api/users/me -> Permitted
    let mePassed = false;
    const reqMe = {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      baseUrl: "/api/users",
      path: "/me",
      originalUrl: "/api/users/me",
    };
    await protect(reqMe, {}, () => { mePassed = true; });
    assert(mePassed, "GET /api/users/me was blocked by protect middleware!");
    console.log("  ✓ GET /api/users/me permitted through protect middleware");

    // 3F: POST /api/users/me -> BLOCKED (403)
    let postMeBlocked = false;
    await protect(
      { method: "POST", headers: { authorization: `Bearer ${token}` }, baseUrl: "/api/users", path: "/me", originalUrl: "/api/users/me" },
      { status(code) { if (code === 403) postMeBlocked = true; return this; }, json() {} },
      () => {}
    );
    assert(postMeBlocked, "POST /api/users/me was not blocked with 403!");
    console.log("  ✓ POST /api/users/me rejected with HTTP 403 (invalid method)");

    // 3G: Generic paths outside /api/users (e.g. GET /api/products/me, POST /api/products/logout) -> BLOCKED (403)
    let genericMeBlocked = false;
    await protect(
      { method: "GET", headers: { authorization: `Bearer ${token}` }, baseUrl: "/api/products", path: "/me", originalUrl: "/api/products/me" },
      { status(code) { if (code === 403) genericMeBlocked = true; return this; }, json() {} },
      () => {}
    );
    assert(genericMeBlocked, "GET /api/products/me was not blocked with 403!");
    console.log("  ✓ Generic path GET /api/products/me rejected with HTTP 403");

    // ------------------------------------------------------------------------
    // TEST 4: changeInitialPassword Controller - Validation Tests
    // ------------------------------------------------------------------------
    // 4A: Missing currentPassword -> 400
    let missingCurrentCode = null;
    let missingCurrentMsg = null;
    await changeInitialPassword(
      { user: { _id: manager._id }, body: { newPassword: "StrongPassword123" } },
      {
        status(code) { missingCurrentCode = code; return this; },
        json(p) { missingCurrentMsg = p.message; }
      }
    );
    assert(missingCurrentCode === 400, `Expected 400 for missing currentPassword, got ${missingCurrentCode}`);
    console.log(`  ✓ Missing currentPassword rejected with HTTP ${missingCurrentCode}: "${missingCurrentMsg}"`);

    // 4B: Password complexity enforcement (numbers only, no letters) -> 400
    let noLettersCode = null;
    let noLettersMsg = null;
    await changeInitialPassword(
      { user: { _id: manager._id }, body: { currentPassword: initialTempPassword, newPassword: "1234567890" } },
      {
        status(code) { noLettersCode = code; return this; },
        json(p) { noLettersMsg = p.message; }
      }
    );
    assert(noLettersCode === 400, `Expected 400 for numbers-only password, got ${noLettersCode}`);
    console.log(`  ✓ Password without letters rejected with HTTP ${noLettersCode}: "${noLettersMsg}"`);

    // 4C: Password complexity enforcement (letters only, no numbers) -> 400
    let noNumbersCode = null;
    let noNumbersMsg = null;
    await changeInitialPassword(
      { user: { _id: manager._id }, body: { currentPassword: initialTempPassword, newPassword: "abcdefghijk" } },
      {
        status(code) { noNumbersCode = code; return this; },
        json(p) { noNumbersMsg = p.message; }
      }
    );
    assert(noNumbersCode === 400, `Expected 400 for letters-only password, got ${noNumbersCode}`);
    console.log(`  ✓ Password without numbers rejected with HTTP ${noNumbersCode}: "${noNumbersMsg}"`);

    // 4D: Incorrect currentPassword -> 401
    let wrongCurrentCode = null;
    let wrongCurrentMsg = null;
    await changeInitialPassword(
      { user: { _id: manager._id }, body: { currentPassword: "WrongPassword999", newPassword: "ValidNewPass123" } },
      {
        status(code) { wrongCurrentCode = code; return this; },
        json(p) { wrongCurrentMsg = p.message; }
      }
    );
    assert(wrongCurrentCode === 401, `Expected 401 for incorrect currentPassword, got ${wrongCurrentCode}`);
    console.log(`  ✓ Incorrect currentPassword rejected with HTTP ${wrongCurrentCode}: "${wrongCurrentMsg}"`);

    // ------------------------------------------------------------------------
    // TEST 5: Successful Password Change & Business API Access
    // ------------------------------------------------------------------------
    let successResponse = null;
    const reqSuccess = {
      user: { _id: manager._id },
      headers: { "user-agent": "Mediblix Desktop Gate Test" },
      body: { currentPassword: initialTempPassword, newPassword: "NewPharmacyManagerPass@2026" },
      socket: { remoteAddress: "127.0.0.1" },
    };
    const resSuccess = {
      status(code) { return this; },
      json(payload) { successResponse = payload; },
    };

    await changeInitialPassword(reqSuccess, resSuccess);
    assert(successResponse && successResponse.token, "Password change did not return token");
    assert(successResponse.mustChangePassword === false, "mustChangePassword not false in response");
    console.log(`  ✓ Password change succeeded: "${successResponse.message}" (new JWT issued)`);

    // Verify database state
    const refreshedUser = userRepository.findById(manager._id);
    assert(refreshedUser.mustChangePassword === false, "mustChangePassword still true in database");
    assert(refreshedUser.sessionVersion === (manager.sessionVersion || 1) + 1, "sessionVersion not incremented");

    // Verify /api/products is now UNBLOCKED with the new token
    let productsAllowed = false;
    const reqProductsAfter = {
      headers: { authorization: `Bearer ${successResponse.token}` },
      baseUrl: "/api/products",
      path: "/",
      originalUrl: "/api/products/",
    };
    await protect(reqProductsAfter, {}, () => { productsAllowed = true; });
    assert(productsAllowed, "Business API /api/products remained blocked after password change!");
    console.log("  ✓ Business API (/api/products) successfully permitted with updated token");

    // ------------------------------------------------------------------------
    // TEST 6: Old JWT Token Revocation
    // ------------------------------------------------------------------------
    let oldTokenRejected = false;
    const reqOldToken = {
      headers: { authorization: `Bearer ${token}` },
      baseUrl: "/api/products",
      path: "/",
      originalUrl: "/api/products/",
    };
    const resOldToken = {
      status(code) {
        if (code === 401) oldTokenRejected = true;
        return this;
      },
      json() {},
    };
    try {
      await protect(reqOldToken, resOldToken, () => {});
    } catch (e) {
      if (e.message.includes("Session revoked")) {
        oldTokenRejected = true;
      }
    }
    assert(oldTokenRejected, "Old token was NOT rejected after sessionVersion increment!");
    console.log("  ✓ Old JWT token invalidated upon password change (sessionVersion increment)");

    console.log("\n=======================================================");
    console.log("🎉 ALL PASSWORD GATE & CONTROLLER TESTS PASSED!");
    console.log("=======================================================\n");
    closeDatabase();
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

runPasswordGateTest().catch((err) => {
  console.error("\n❌ PASSWORD GATE TEST FAILED:", err);
  process.exit(1);
});
