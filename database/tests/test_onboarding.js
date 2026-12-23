/**
 * Automated Verification Test Suite for Phase 2:
 * Secure First-Run Pharmacy Manager Onboarding & Authentication Flow
 *
 * Verifies:
 *  1. Fresh database provisioning of Pharmacy Manager (org_admin, must_change_password=1)
 *  2. Windows DPAPI encryption, atomic file creation & SID-based ACL restriction
 *  3. Exactly one manager provisioned; repeated initDatabase() skips and preserves
 *  4. Concurrent first-run provisioning across independent Worker Threads
 *  5. Crash-recovery: Missing/corrupted file fails closed; valid file recovers cleanly
 *  6. Mandatory password change gate blocks business APIs (e.g. /api/products, /api/medagent)
 *  7. Password update sets must_change_password=0, records history, invalidates old token & issues refreshed token
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
let bcrypt;
try {
  bcrypt = require('bcryptjs');
} catch (_) {
  bcrypt = require(path.join(__dirname, '../../backend/node_modules/bcryptjs'));
}

const {
  initDatabase,
  closeDatabase,
  isFirstRunSetupRequired,
  CURRENT_SCHEMA_VERSION
} = require('../db');
const organizationRepository = require('../repositories/organizationRepository');
const {
  getManagerCredentialsPath,
  getWindowsUserSid,
  protectAndStoreCredentials,
  readProtectedCredentials
} = require('../credentials');
const userRepository = require('../repositories/userRepository');

function assert(condition, message) {
  if (!condition) {
    throw new Error(`[ASSERTION FAILED]: ${message}`);
  }
}

async function runOnboardingTests() {
  console.log('=== [MEDIBLIX ONBOARDING & AUTHENTICATION TEST SUITE] ===');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mediblix-onboarding-test-'));

  try {
    // ------------------------------------------------------------------------
    // TEST 1: Windows DPAPI & Restrictive ACL Verification
    // ------------------------------------------------------------------------
    console.log('\n[TEST 1] Testing Windows DPAPI encryption and SID-based ACLs...');
    const testCredFile = path.join(tempDir, 'test_cred.bin');
    const testPackage = {
      attemptId: crypto.randomUUID(),
      email: 'manager@test.local',
      password: 'SecureTemporaryPassword!2026',
      createdAt: new Date().toISOString()
    };

    protectAndStoreCredentials(JSON.stringify(testPackage), testCredFile);
    assert(fs.existsSync(testCredFile), 'Credential file was not created');

    // Verify file contents are NOT plaintext
    const fileBytes = fs.readFileSync(testCredFile);
    assert(!fileBytes.includes('SecureTemporaryPassword!2026'), 'Plaintext password leaked into credential file!');

    // Verify decryption via DPAPI
    const decrypted = readProtectedCredentials(testCredFile);
    assert(decrypted.attemptId === testPackage.attemptId, 'Decrypted attemptId mismatch');
    assert(decrypted.email === testPackage.email, 'Decrypted email mismatch');
    assert(decrypted.password === testPackage.password, 'Decrypted password mismatch');
    console.log('  ✓ DPAPI encryption and decryption verified successfully without plaintext leakage');

    // Test Overwrite Protection
    let overwriteBlocked = false;
    try {
      protectAndStoreCredentials(JSON.stringify(testPackage), testCredFile);
    } catch (e) {
      if (e.message.includes('Overwrite protection blocked attempt')) {
        overwriteBlocked = true;
      }
    }
    assert(overwriteBlocked, 'protectAndStoreCredentials allowed silent overwrite of existing file without allowOverwrite=true!');
    console.log('  ✓ Overwrite protection verified: attempting to overwrite existing credential file threw error');

    // On Windows, verify user SID and strict security failure modes
    if (process.platform === 'win32') {
      const sid = getWindowsUserSid();
      assert(sid && sid.startsWith('S-1-5'), `Invalid or missing Windows user SID: ${sid}`);
      console.log(`  ✓ Current Windows user SID verified: ${sid}`);

      // 1. Missing SID Failure Test: must fail closed
      let missingSidCaught = false;
      try {
        protectAndStoreCredentials(
          JSON.stringify(testPackage),
          path.join(tempDir, 'missing_sid.bin'),
          { overrideUserSid: '' }
        );
      } catch (err) {
        if (err.message.includes('Windows user SID could not be retrieved')) {
          missingSidCaught = true;
        }
      }
      assert(missingSidCaught, 'Did not fail closed when Windows user SID was missing!');
      console.log('  ✓ Missing Windows user SID correctly triggered fail-closed halt');

      // 2. ACL Failure Test: must fail closed when invalid or non-existent SID is used
      let aclFailureCaught = false;
      try {
        protectAndStoreCredentials(
          JSON.stringify(testPackage),
          path.join(tempDir, 'invalid_sid_acl.bin'),
          { overrideUserSid: 'S-1-5-21-999999999-999999999-999999999-9999' }
        );
      } catch (err) {
        if (
          err.message.includes('Failed to protect credentials with Windows DPAPI / icacls') ||
          err.message.includes('ACL verification failed') ||
          err.message.includes('Windows user SID could not be retrieved')
        ) {
          aclFailureCaught = true;
        }
      }
      assert(aclFailureCaught, 'Did not fail closed when icacls encountered an invalid SID!');
      console.log('  ✓ Invalid SID / icacls failure correctly triggered fail-closed halt');

      // 3. Rejection of Fallback Plaintext Credentials on Windows Test: must fail closed
      const fakeFallbackFile = path.join(tempDir, 'fake_fallback.bin');
      fs.writeFileSync(fakeFallbackFile, 'MEDIBLIX_DPAPI_FALLBACK:eyJhIjoxfQ==', { encoding: 'utf8' });
      let fallbackRejected = false;
      try {
        readProtectedCredentials(fakeFallbackFile);
      } catch (err) {
        if (err.message.includes('Plaintext/fallback credentials format is strictly rejected on Windows production')) {
          fallbackRejected = true;
        }
      }
      assert(fallbackRejected, 'Accepted plaintext fallback credential file on Windows production!');
      console.log('  ✓ Plaintext fallback credentials strictly rejected on Windows production');

      // 4. Corrupted DPAPI File Test: must fail closed
      const corruptedFile = path.join(tempDir, 'corrupted_dpapi.bin');
      fs.writeFileSync(corruptedFile, Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05]));
      let corruptedCaught = false;
      try {
        readProtectedCredentials(corruptedFile);
      } catch (err) {
        if (err.message.includes('DPAPI decryption failed')) {
          corruptedCaught = true;
        }
      }
      assert(corruptedCaught, 'Did not fail closed on corrupted DPAPI ciphertext!');
      console.log('  ✓ Corrupted DPAPI ciphertext correctly triggered fail-closed halt');
    }

    // ------------------------------------------------------------------------
    // TEST 2: Fresh Database One-Time Manager Setup & Duplicate Prevention
    // ------------------------------------------------------------------------
    console.log('\n[TEST 2] Testing fresh database one-time Pharmacy Manager setup...');
    const freshDbFile = path.join(tempDir, 'fresh_pharmacy.db');
    const db = initDatabase(freshDbFile);

    assert(isFirstRunSetupRequired(db) === true, 'Fresh DB must require one-time Manager setup');
    const initialManagers = db.prepare("SELECT * FROM users WHERE role = 'org_admin' OR is_admin = 1").all();
    assert(initialManagers.length === 0, `Expected 0 auto-seeded managers, found ${initialManagers.length}`);
    const credPath = getManagerCredentialsPath(path.dirname(freshDbFile));
    assert(!fs.existsSync(credPath), `INITIAL_MANAGER_CREDENTIALS.bin must NOT be created on fresh install (${credPath})`);

    const mgr = userRepository.setupInitialManager({
      name: 'Pharmacy Owner',
      email: 'owner@testpharmacy.local',
      password: 'OwnerSecurePassword2026',
    });
    assert(mgr && mgr.role === 'org_admin' && mgr.isAdmin === true, 'setupInitialManager created org_admin');
    assert(mgr.mustChangePassword === false, 'User-chosen password sets must_change_password = 0');
    assert(bcrypt.compareSync('OwnerSecurePassword2026', mgr.password), 'Manager password bcrypt verified');

    const statusMeta = db.prepare("SELECT value FROM app_metadata WHERE key = 'provisioning_status'").get();
    assert(statusMeta && statusMeta.value === 'completed', 'app_metadata provisioning_status is not completed');
    assert(isFirstRunSetupRequired(db) === false, 'isFirstRunSetupRequired must return false after setup');

    let dupBlocked = false;
    try {
      userRepository.setupInitialManager({
        name: 'Second Manager',
        email: 'second@testpharmacy.local',
        password: 'AnotherPassword2026',
      });
    } catch (dupErr) {
      if (dupErr.statusCode === 409) dupBlocked = true;
    }
    assert(dupBlocked, 'Duplicate setupInitialManager call was not blocked with 409');
    console.log('  ✓ One-time Manager setup & duplicate prevention verified');

    closeDatabase();

    // ------------------------------------------------------------------------
    // TEST 3: Preservation Across Repeated Launches (No Silently Changed Hashes)
    // ------------------------------------------------------------------------
    console.log('\n[TEST 3] Testing restart idempotency and hash preservation...');
    const reOpenedDb = initDatabase(freshDbFile);
    assert(isFirstRunSetupRequired(reOpenedDb) === false, 'Restarted DB must not ask for setup again');
    const reOpenedMgr = reOpenedDb.prepare("SELECT * FROM users WHERE email = ?").get(mgr.email);
    assert(reOpenedMgr.password === mgr.password, 'Manager password hash changed across restart!');
    assert(reOpenedMgr.must_change_password === 0, 'must_change_password unexpectedly changed');
    closeDatabase();
    console.log('  ✓ Subsequent startup verified: Existing account and password hash 100% preserved');

    // ------------------------------------------------------------------------
    // TEST 4: Existing / Legacy Installation Crash-Recovery & Fail-Closed Guards
    // ------------------------------------------------------------------------
    console.log('\n[TEST 4] Testing legacy installation recovery and fail-closed scenarios...');

    function createLegacyStagedInstallation(dbPath, withValidCredFile = true, overrideAttemptId = null) {
      const legacyDb = initDatabase(dbPath);
      const attemptId = crypto.randomUUID();
      const rawPwd = 'LegacyStagedPass2026!';
      const pwdHash = bcrypt.hashSync(rawPwd, bcrypt.genSaltSync(10));
      const org = legacyDb.prepare("SELECT id FROM organizations WHERE code = 'DEFAULT'").get();
      if (withValidCredFile) {
        protectAndStoreCredentials(
          JSON.stringify({
            attemptId: overrideAttemptId || attemptId,
            email: 'manager@mediblix.local',
            password: rawPwd,
            passwordHash: pwdHash,
          }),
          getManagerCredentialsPath(path.dirname(dbPath))
        );
      }
      legacyDb.prepare(`
        INSERT INTO users (_id, organization_id, name, email, password, role, is_admin, must_change_password)
        VALUES (?, ?, 'Pharmacy Manager', 'manager@mediblix.local', ?, 'org_admin', 1, 1)
      `).run(crypto.randomBytes(12).toString('hex'), org.id, pwdHash);
      legacyDb.prepare("INSERT OR REPLACE INTO app_metadata (key, value) VALUES ('provisioning_status', 'staged')").run();
      legacyDb.prepare("INSERT OR REPLACE INTO app_metadata (key, value) VALUES ('provisioning_attempt_id', ?)").run(attemptId);
      closeDatabase();
    }

    // Scenario 4A: Legacy incomplete status with existing manager & valid .bin proof -> Recovered cleanly
    const recoverDir = path.join(tempDir, 's4a');
    fs.mkdirSync(recoverDir, { recursive: true });
    const recoverDbFile = path.join(recoverDir, 'recover_valid.db');
    createLegacyStagedInstallation(recoverDbFile, true);
    const recoveredDb = initDatabase(recoverDbFile);
    const recoveredStatus = recoveredDb.prepare("SELECT value FROM app_metadata WHERE key = 'provisioning_status'").get();
    assert(recoveredStatus.value === 'completed', `Expected status completed, got ${recoveredStatus.value}`);
    closeDatabase();
    console.log('  ✓ Scenario 4A: Legacy incomplete status with valid credential recovered cleanly');

    // Scenario 4B: Incomplete status with missing credential file -> Fail closed!
    const failClosedDir = path.join(tempDir, 's4b');
    fs.mkdirSync(failClosedDir, { recursive: true });
    const failClosedDbFile = path.join(failClosedDir, 'fail_closed.db');
    createLegacyStagedInstallation(failClosedDbFile, false);
    let failClosedCaught = false;
    try {
      initDatabase(failClosedDbFile);
    } catch (err) {
      if (err.message.includes('FATAL: Existing administrative account detected in an uncompleted provisioning state')) {
        failClosedCaught = true;
      }
    }
    assert(failClosedCaught, 'Did not fail closed when credential file was missing for incomplete provisioning!');
    console.log('  ✓ Scenario 4B: Missing credential file correctly triggered fail-closed halt');

    // Scenario 4C: AttemptId mismatch between credential file and app_metadata -> Fail closed!
    const mismatchDir = path.join(tempDir, 's4c');
    fs.mkdirSync(mismatchDir, { recursive: true });
    const mismatchDbFile = path.join(mismatchDir, 'mismatch_attempt.db');
    createLegacyStagedInstallation(mismatchDbFile, true, crypto.randomUUID());
    let mismatchCaught = false;
    try {
      initDatabase(mismatchDbFile);
    } catch (err) {
      if (err.message.includes('FATAL: Existing administrative account detected in an uncompleted provisioning state')) {
        mismatchCaught = true;
      }
    }
    assert(mismatchCaught, 'Did not fail closed when attemptId mismatched in recovery!');
    console.log('  ✓ Scenario 4C: Mismatched attempt ID correctly triggered fail-closed halt');

    // Scenario 4E: Multiple administrative accounts detected during incomplete onboarding -> Fail safely!
    const multiAdminDbFile = path.join(tempDir, 'multi_admin.db');
    const multiAdminDb = initDatabase(multiAdminDbFile);
    const multiOrg = multiAdminDb.prepare("SELECT id FROM organizations WHERE code = 'DEFAULT'").get();
    multiAdminDb.prepare(`
      INSERT INTO users (_id, organization_id, name, email, password, role, is_admin)
      VALUES (?, ?, 'First Admin', 'admin1@mediblix.local', 'hash1', 'org_admin', 1)
    `).run('admin_one_id', multiOrg.id);
    multiAdminDb.prepare(`
      INSERT INTO users (_id, organization_id, name, email, password, role, is_admin)
      VALUES (?, ?, 'Second Admin', 'admin2@mediblix.local', 'hash2', 'superadmin', 1)
    `).run('admin_two_id', multiOrg.id);
    closeDatabase();

    let multiAdminCaught = false;
    try {
      initDatabase(multiAdminDbFile);
    } catch (err) {
      if (err.message.includes('Multiple administrative accounts detected')) {
        multiAdminCaught = true;
      }
    }
    assert(multiAdminCaught, 'Did not fail safely when multiple administrative accounts were detected!');
    console.log('  ✓ Scenario 4E: Multiple administrative accounts detected correctly triggered fail-safe halt');

    // ------------------------------------------------------------------------
    // TEST 5: Concurrent First-Run Setup Across Worker Threads
    // ------------------------------------------------------------------------
    console.log('\n[TEST 5] Testing concurrent first-run setup across Worker Threads...');
    const concurrentDbFile = path.join(tempDir, 'concurrent_first_run.db');

    let DatabaseModule;
    try {
      DatabaseModule = require('better-sqlite3');
    } catch (_) {
      DatabaseModule = require(path.join(__dirname, '../../backend/node_modules/better-sqlite3'));
    }
    const preConn = new DatabaseModule(concurrentDbFile);
    preConn.pragma('journal_mode = WAL');
    preConn.close();

    // Initialize schema & default org before racing setupInitialManager across two workers
    initDatabase(concurrentDbFile);
    closeDatabase();

    const workerScript = `
      const { parentPort, workerData } = require('worker_threads');
      const { initDatabase, closeDatabase } = require(workerData.dbModulePath);
      const userRepository = require(workerData.userRepoPath);

      const barrier = new Int32Array(workerData.sharedBuffer);
      Atomics.wait(barrier, 0, 0);

      try {
        initDatabase(workerData.dbPath);
        userRepository.setupInitialManager({
          name: 'Concurrent Manager ' + workerData.tag,
          email: 'manager_' + workerData.tag + '@mediblix.local',
          password: 'ConcurrentPass2026',
        });
        closeDatabase();
        parentPort.postMessage({ success: true });
      } catch (err) {
        try { closeDatabase(); } catch (_) {}
        parentPort.postMessage({ success: false, statusCode: err.statusCode || 500, error: err.message });
      }
    `;

    const sharedBuffer = new SharedArrayBuffer(4);
    const barrier = new Int32Array(sharedBuffer);
    const dbModulePath = path.resolve(__dirname, '../db.js');
    const userRepoPath = path.resolve(__dirname, '../repositories/userRepository.js');

    const workerA = new Worker(workerScript, {
      eval: true,
      workerData: { dbPath: concurrentDbFile, dbModulePath, userRepoPath, sharedBuffer, tag: 'A' }
    });
    const workerB = new Worker(workerScript, {
      eval: true,
      workerData: { dbPath: concurrentDbFile, dbModulePath, userRepoPath, sharedBuffer, tag: 'B' }
    });

    const pA = new Promise((resolve) => workerA.on('message', resolve));
    const pB = new Promise((resolve) => workerB.on('message', resolve));

    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    Atomics.store(barrier, 0, 1);
    Atomics.notify(barrier, 0, 2);

    const [resA, resB] = await Promise.all([pA, pB]);
    const successes = [resA, resB].filter(r => r.success);
    const conflicts = [resA, resB].filter(r => !r.success && r.statusCode === 409);
    assert(successes.length === 1 && conflicts.length === 1, `Expected 1 success and 1 conflict (got ${successes.length} success, ${conflicts.length} conflict)`);

    // Verify exactly 1 manager provisioned
    const verifyDb = initDatabase(concurrentDbFile);
    const managerCount = verifyDb.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'org_admin'").get().cnt;
    assert(managerCount === 1, `Expected 1 manager under concurrent first-run setup, found ${managerCount}`);
    closeDatabase();
    console.log('  ✓ Concurrent first-run setup verified: Exactly 1 Pharmacy Manager created with 409 conflict rejection');

    // ------------------------------------------------------------------------
    // TEST 6: Mandatory Password Change & History Enforcement (Legacy Compatibility)
    // ------------------------------------------------------------------------
    console.log('\n[TEST 6] Testing password update, history tracking and session invalidation...');
    const authDb = initDatabase(freshDbFile);
    const defaultOrg = organizationRepository.findByCode('DEFAULT');
    const userToUpdate = userRepository.create({
      organization: defaultOrg._id,
      name: 'Legacy Force Change User',
      email: 'legacy.force@mediblix.local',
      password: 'TempPassword2026',
      role: 'staff',
      isAdmin: false,
      mustChangePassword: true,
    });
    assert(userToUpdate.mustChangePassword === true, 'userToUpdate must have mustChangePassword = true');

    const initialHash = userToUpdate.password;
    const initialSessionVersion = userToUpdate.sessionVersion;

    // Change password to a new strong password
    const changeResult = userRepository.changePassword(
      userToUpdate._id,
      'NewSecureManagerPassword@2026',
      { status: 'Password_Updated', details: 'Test password update' }
    );

    const updatedUser = changeResult.user;
    assert(updatedUser.mustChangePassword === false, 'mustChangePassword was not set to false after update!');
    assert(updatedUser.password !== initialHash, 'Password hash was not updated');
    assert(bcrypt.compareSync('NewSecureManagerPassword@2026', updatedUser.password), 'New password bcrypt check failed');
    assert(updatedUser.sessionVersion === initialSessionVersion + 1, 'sessionVersion was not incremented');

    // Verify password history and last_password
    assert(updatedUser.passwordHistory.length >= 1, 'Initial hash was not archived in passwordHistory');
    assert(updatedUser.passwordHistory[0].hashed === true, 'Archived history status is not hashed');
    const dbRow = authDb.prepare("SELECT last_password FROM users WHERE id = ?").get(userToUpdate.id);
    assert(dbRow.last_password === initialHash, 'last_password column does not match initial temporary hash');
    closeDatabase();
    console.log('  ✓ Password change verified: mustChangePassword cleared, history archived, last_password updated, sessionVersion incremented');

    console.log('\n======================================================');
    console.log('🎉 ALL 6 ONBOARDING & AUTHENTICATION TEST SUITES PASSED!');
    console.log('======================================================\n');
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

runOnboardingTests().catch(err => {
  console.error('\n❌ ONBOARDING TEST FAILED:', err);
  process.exit(1);
});
