/**
 * Mediblix Desktop — First-Run Manager Setup & Compatibility Test Suite
 *
 * Verifies:
 *  1. Fresh DB leaves zero administrative Manager accounts and zero .bin credential files
 *  2. GET /api/users/setup-status reports { needsSetup: true } on fresh install
 *  3. POST /api/users/setup-manager validates name, email, password complexity, and confirmPassword
 *  4. Successful setup hashes password with bcrypt, creates single org_admin, marks provisioning completed
 *  5. Duplicate Manager creation (sequential and concurrent) is atomically blocked with HTTP 409
 *  6. Subsequent GET /api/users/setup-status reports { needsSetup: false }
 *  7. Subsequent offline login and local SQLite product operations work without cloud connectivity
 *  8. Existing database with an established Manager preserves the account and reports needsSetup=false
 */

import path from "path";
import fs from "fs";
import os from "os";
import http from "http";
import express from "express";
import cors from "cors";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "mediblix_setup_test_jwt_secret_2026_0123456789abc";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mediblix-setup-suite-"));
const freshDbPath = path.join(tempDir, "fresh_install.db");
process.env.MEDIBLIX_DB_PATH = freshDbPath;

const { initDatabase, closeDatabase, getDatabase, isFirstRunSetupRequired } = require("../../database/db.js");
const repositories = require("../../database/repositories/index.js");
const { userRepository, organizationRepository } = repositories;

initDatabase(freshDbPath);

import authRoutes from "../routes/authRoutes.js";
import productRoutes from "../routes/productRoutes.js";

const app = express();
app.use(cors());
app.use(express.json());
app.use("/api/users", authRoutes);
app.use("/api/products", productRoutes);
app.use((err, _req, res, _next) => {
  const statusCode = res.statusCode && res.statusCode !== 200 ? res.statusCode : 500;
  res.status(statusCode).json({ message: err.message || "Server error" });
});

function request(port, method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: urlPath,
        method,
        agent: false,
        headers: {
          "Content-Type": "application/json",
          ...(payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => (raw += chunk));
        res.on("end", () => {
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {
            json = raw;
          }
          resolve({ status: res.statusCode, json });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.error(`  ✗ FAIL: ${label}`);
    failed++;
  }
}

async function runTests() {
  console.log("=================================================");
  console.log(" First-Run Manager Setup & Offline Auth Tests    ");
  console.log("=================================================");

  let server = null;

  try {
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    // ── 1. Fresh DB state ────────────────────────────────────────────────
    console.log("\n[Group 1: Fresh DB has no auto-created Manager or .bin credentials]");
    const db = getDatabase();
    const adminCount = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role IN ('org_admin', 'superadmin') OR is_admin = 1").get().cnt;
    assert(adminCount === 0, "fresh DB contains 0 admin/manager rows");
    assert(isFirstRunSetupRequired(db) === true, "isFirstRunSetupRequired() returns true");
    assert(
      !fs.existsSync(path.join(tempDir, "INITIAL_MANAGER_CREDENTIALS.bin")),
      "no INITIAL_MANAGER_CREDENTIALS.bin file generated on fresh install"
    );

    const statusBefore = await request(port, "GET", "/api/users/setup-status");
    assert(statusBefore.status === 200 && statusBefore.json?.needsSetup === true, "GET /api/users/setup-status returns needsSetup=true");

    // ── 2. Validation checks ─────────────────────────────────────────────
    console.log("\n[Group 2: Input validation on /api/users/setup-manager]");
    const badName = await request(port, "POST", "/api/users/setup-manager", {
      name: "A",
      email: "owner@pharmacy.com",
      password: "Password123",
      confirmPassword: "Password123",
    });
    assert(badName.status === 400, "rejects short manager name with 400");

    const badEmail = await request(port, "POST", "/api/users/setup-manager", {
      name: "Dr. Meera",
      email: "not-an-email",
      password: "Password123",
      confirmPassword: "Password123",
    });
    assert(badEmail.status === 400, "rejects invalid email with 400");

    const weakPwd = await request(port, "POST", "/api/users/setup-manager", {
      name: "Dr. Meera",
      email: "owner@pharmacy.com",
      password: "onlyletters",
      confirmPassword: "onlyletters",
    });
    assert(weakPwd.status === 400, "rejects password without numbers with 400");

    const mismatch = await request(port, "POST", "/api/users/setup-manager", {
      name: "Dr. Meera",
      email: "owner@pharmacy.com",
      password: "Password123",
      confirmPassword: "Password124",
    });
    assert(mismatch.status === 400, "rejects mismatched confirmPassword with 400");

    // ── 3. Successful Manager creation ───────────────────────────────────
    console.log("\n[Group 3: First-time Manager Setup & bcrypt hashing]");
    const setupRes = await request(port, "POST", "/api/users/setup-manager", {
      name: "Dr. Meera Patel",
      email: "Meera@Pharmacy.com",
      password: "SecurePass2026",
      confirmPassword: "SecurePass2026",
    });
    assert(setupRes.status === 201, `POST /api/users/setup-manager returns 201 (got ${setupRes.status})`);
    assert(setupRes.json?.role === "org_admin", "created user role is org_admin");
    assert(setupRes.json?.email === "meera@pharmacy.com", "email normalized to lowercase");
    assert(setupRes.json?.mustChangePassword === false, "mustChangePassword is false after user-chosen setup");
    assert(typeof setupRes.json?.token === "string" && setupRes.json.token.length > 20, "returns JWT token");
    assert(!JSON.stringify(setupRes.json).includes("SecurePass2026"), "response never echoes plaintext password");

    const storedUser = userRepository.findByEmail("meera@pharmacy.com");
    assert(storedUser && storedUser.password.startsWith("$2"), "stored SQLite password is a bcrypt hash");
    assert(storedUser.password !== "SecurePass2026", "stored SQLite password is not plaintext");
    assert(userRepository.matchPassword("SecurePass2026", storedUser.password), "bcrypt hash verifies chosen password");

    const statusAfter = await request(port, "GET", "/api/users/setup-status");
    assert(statusAfter.status === 200 && statusAfter.json?.needsSetup === false, "subsequent setup-status returns needsSetup=false");

    // ── 4. Duplicate prevention (sequential & concurrent) ────────────────
    console.log("\n[Group 4: Duplicate Manager creation prevention]");
    const dupRes = await request(port, "POST", "/api/users/setup-manager", {
      name: "Rogue Admin",
      email: "rogue@pharmacy.com",
      password: "Password123",
      confirmPassword: "Password123",
    });
    assert(dupRes.status === 409, `sequential duplicate setup rejected with 409 (got ${dupRes.status})`);

    // Concurrent race test on a separate fresh DB
    closeDatabase();
    const raceDbPath = path.join(tempDir, "race_setup.db");
    process.env.MEDIBLIX_DB_PATH = raceDbPath;
    initDatabase(raceDbPath);

    const [raceA, raceB] = await Promise.all([
      request(port, "POST", "/api/users/setup-manager", {
        name: "Owner A",
        email: "ownera@pharmacy.com",
        password: "RacePass2026",
        confirmPassword: "RacePass2026",
      }),
      request(port, "POST", "/api/users/setup-manager", {
        name: "Owner B",
        email: "ownerb@pharmacy.com",
        password: "RacePass2026",
        confirmPassword: "RacePass2026",
      }),
    ]);
    const statuses = [raceA.status, raceB.status].sort();
    assert(statuses[0] === 201 && statuses[1] === 409, `concurrent setup produces [201, 409] (got [${statuses.join(", ")}])`);
    const raceAdmins = getDatabase().prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'org_admin'").get().cnt;
    assert(raceAdmins === 1, `concurrent setup created strictly 1 Manager (found ${raceAdmins})`);

    // ── 5. Offline Login & SQLite Operations ─────────────────────────────
    console.log("\n[Group 5: Subsequent offline login and local SQLite operations]");
    closeDatabase();
    process.env.MEDIBLIX_DB_PATH = freshDbPath;
    initDatabase(freshDbPath);

    // Cleanly log out the setup session first (simulating normal logout / new device session)
    const logoutRes = await request(port, "POST", "/api/users/logout", {}, {
      Authorization: `Bearer ${setupRes.json.token}`,
      "x-device-session": setupRes.json.sessionKey,
    });
    assert(logoutRes.status === 200, `logout succeeds (${logoutRes.status})`);

    const wrongLogin = await request(port, "POST", "/api/users/login", {
      email: "meera@pharmacy.com",
      password: "WrongPassword1",
    });
    assert(wrongLogin.status === 401, "login rejects wrong password with 401");

    const loginRes = await request(port, "POST", "/api/users/login", {
      email: "meera@pharmacy.com",
      password: "SecurePass2026",
    });
    assert(loginRes.status === 200 && Boolean(loginRes.json?.token), `login succeeds offline against SQLite (${loginRes.status})`);

    const createProd = await request(
      port,
      "POST",
      "/api/products",
      {
        name: "Azithral 500",
        sku: "AZI-500-SETUP",
        category: "Antibiotic",
        quantity: 25,
        price: 120,
      },
      {
        Authorization: `Bearer ${loginRes.json.token}`,
        "x-device-session": loginRes.json.sessionKey,
      }
    );
    assert(createProd.status === 201 || createProd.status === 200, `local SQLite product write succeeded (${createProd.status})`);

    // ── 6. Existing database compatibility ───────────────────────────────
    console.log("\n[Group 6: Existing database and existing Manager preserved]");
    closeDatabase();
    const legacyDbPath = path.join(tempDir, "legacy_existing.db");
    process.env.MEDIBLIX_DB_PATH = legacyDbPath;
    const legacyDb = initDatabase(legacyDbPath);
    const defaultOrg = organizationRepository.findByCode("DEFAULT");
    const legacyMgr = userRepository.create({
      organization: defaultOrg._id,
      name: "Legacy Manager",
      email: "legacy.manager@mediblix.local",
      password: "LegacyPassword2026",
      role: "org_admin",
      isAdmin: true,
      mustChangePassword: true,
    });
    legacyDb.prepare("INSERT OR REPLACE INTO app_metadata (key, value) VALUES ('provisioning_status', 'completed')").run();
    closeDatabase();

    // Restart existing DB
    initDatabase(legacyDbPath);
    assert(isFirstRunSetupRequired() === false, "existing DB reports needsSetup=false after restart");
    const preserved = userRepository.findByEmail("legacy.manager@mediblix.local");
    assert(preserved && preserved.password === legacyMgr.password, "existing Manager password hash preserved unchanged");
    assert(preserved.mustChangePassword === true, "existing mustChangePassword flag preserved");

    const legacyStatus = await request(port, "GET", "/api/users/setup-status");
    assert(legacyStatus.json?.needsSetup === false, "GET /api/users/setup-status returns false for existing DB");
  } catch (err) {
    console.error("Unexpected test error:", err);
    failed++;
  } finally {
    if (server) {
      try {
        server.closeAllConnections?.();
      } catch {}
      await new Promise((resolve) => server.close(resolve));
    }
    closeDatabase();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }

  console.log("\n=================================================");
  console.log(` Summary: ${passed} Passed, ${failed} Failed`);
  console.log("=================================================");
  process.exit(failed > 0 ? 1 : 0);
}

runTests();
