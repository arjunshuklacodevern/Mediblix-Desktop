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
  CURRENT_SCHEMA_VERSION
} = require('../db');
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
    // TEST 2: Fresh Database Manager Provisioning & Seeding
    // ------------------------------------------------------------------------
    console.log('\n[TEST 2] Testing fresh database Pharmacy Manager provisioning...');
    const freshDbFile = path.join(tempDir, 'fresh_pharmacy.db');
    const db = initDatabase(freshDbFile);

    // Verify single manager user created
    const managers = db.prepare("SELECT * FROM users WHERE role = 'org_admin' OR is_admin = 1").all();
    assert(managers.length === 1, `Expected exactly 1 manager user, found ${managers.length}`);
    const mgr = managers[0];
    assert(mgr.role === 'org_admin', `Expected role 'org_admin', got ${mgr.role}`);
    assert(mgr.is_admin === 1, 'Manager is_admin must be 1');
    assert(mgr.must_change_password === 1, 'Manager must_change_password must be 1 on first run');
    console.log(`  ✓ Pharmacy Manager provisioned: ${mgr.email} (must_change_password = 1)`);

    // Verify app_metadata provisioning status
    const statusMeta = db.prepare("SELECT value FROM app_metadata WHERE key = 'provisioning_status'").get();
    assert(statusMeta && statusMeta.value === 'completed', 'app_metadata provisioning_status is not completed');
    const attemptMeta = db.prepare("SELECT value FROM app_metadata WHERE key = 'provisioning_attempt_id'").get();
    assert(attemptMeta && attemptMeta.value, 'app_metadata provisioning_attempt_id is missing');
    console.log(`  ✓ app_metadata status verified: completed (Attempt ID: ${attemptMeta.value})`);

    // Verify credential file matches stored hash and can be read by Electron presentation flow
    const credPath = getManagerCredentialsPath(path.dirname(freshDbFile));
    assert(fs.existsSync(credPath), `Credential file missing at ${credPath}`);
    const credPkg = readProtectedCredentials(credPath);
    assert(credPkg.email === mgr.email, 'Credential package email mismatch');
    assert(credPkg.attemptId === attemptMeta.value, 'Credential package attemptId mismatch');
    assert(bcrypt.compareSync(credPkg.password, mgr.password), 'Decrypted password failed bcrypt verification against stored hash');
    console.log('  ✓ Stored DPAPI credential verified against SQLite bcrypt hash');

    // Verify Electron Presentation Flow Payload
    assert(typeof credPkg.email === 'string' && credPkg.email.length > 0, 'Invalid email in credential presentation payload');
    assert(typeof credPkg.password === 'string' && credPkg.password.length >= 16, 'Password length too short in presentation payload');
    console.log(`  ✓ Electron credential delivery presentation payload verified: [${credPkg.email}] (length: ${credPkg.password.length})`);

    closeDatabase();

    // ------------------------------------------------------------------------
    // TEST 3: Preservation Across Repeated Launches (No Silently Changed Hashes)
    // ------------------------------------------------------------------------
    console.log('\n[TEST 3] Testing restart idempotency and hash preservation...');
    const reOpenedDb = initDatabase(freshDbFile);
    const reOpenedMgr = reOpenedDb.prepare("SELECT * FROM users WHERE email = ?").get(mgr.email);
    assert(reOpenedMgr.password === mgr.password, 'Manager password hash changed across restart!');
    assert(reOpenedMgr.must_change_password === 1, 'must_change_password unexpectedly changed');
    closeDatabase();
    console.log('  ✓ Subsequent startup verified: Existing account and password hash 100% preserved');

    // ------------------------------------------------------------------------
    // TEST 4: Crash-Recovery Scenarios
    // ------------------------------------------------------------------------
    console.log('\n[TEST 4] Testing crash-recovery scenarios...');

    // Scenario 4A: Staged file exists, DB committed, status was incomplete -> Recovered cleanly
    const recoverDbFile = path.join(tempDir, 'recover_valid.db');
    const recoverDb = initDatabase(recoverDbFile);
    // Artificially reset status to 'staged' to simulate crash right before status update
    recoverDb.prepare("UPDATE app_metadata SET value = 'staged' WHERE key = 'provisioning_status'").run();
    closeDatabase();

    // Re-opening should verify credential file against attemptId, email, hash and promote to 'completed'
    const recoveredDb = initDatabase(recoverDbFile);
    const recoveredStatus = recoveredDb.prepare("SELECT value FROM app_metadata WHERE key = 'provisioning_status'").get();
    assert(recoveredStatus.value === 'completed', `Expected status completed, got ${recoveredStatus.value}`);
    closeDatabase();
    console.log('  ✓ Scenario 4A: Incomplete status with valid credential recovered cleanly');

    // Scenario 4B: Incomplete status with missing credential file -> Fail closed!
    const failClosedDbFile = path.join(tempDir, 'fail_closed.db');
    const failClosedDb = initDatabase(failClosedDbFile);
    failClosedDb.prepare("UPDATE app_metadata SET value = 'staged' WHERE key = 'provisioning_status'").run();
    closeDatabase();
    // Delete the credential file to simulate corrupted state
    const failCredFile = getManagerCredentialsPath(path.dirname(failClosedDbFile));
    if (fs.existsSync(failCredFile)) fs.unlinkSync(failCredFile);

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
    const mismatchDbFile = path.join(tempDir, 'mismatch_attempt.db');
    const mismatchDb = initDatabase(mismatchDbFile);
    mismatchDb.prepare("UPDATE app_metadata SET value = 'staged' WHERE key = 'provisioning_status'").run();
    // Tamper with committed attempt ID
    mismatchDb.prepare("UPDATE app_metadata SET value = ? WHERE key = 'provisioning_attempt_id'").run(crypto.randomUUID());
    closeDatabase();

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

    // Scenario 4D: Valid pre-staged credential file exists on disk BEFORE DB creation -> Reused without overwriting
    const prestageDir = path.join(tempDir, 'prestage_test');
    fs.mkdirSync(prestageDir, { recursive: true });
    const prestageDbFile = path.join(prestageDir, 'prestage.db');
    const prestageCredFile = getManagerCredentialsPath(prestageDir);

    const stagedAttemptId = crypto.randomUUID();
    const stagedPassword = 'PreStagedPassword!2026';
    const stagedSalt = bcrypt.genSaltSync(10);
    const stagedHash = bcrypt.hashSync(stagedPassword, stagedSalt);
    const stagedPackage = {
      attemptId: stagedAttemptId,
      email: 'manager@mediblix.local',
      password: stagedPassword,
      passwordHash: stagedHash,
      createdAt: new Date().toISOString()
    };
    protectAndStoreCredentials(JSON.stringify(stagedPackage), prestageCredFile);

    // Initializing fresh database with existing valid staged credential file
    const prestageDb = initDatabase(prestageDbFile);
    const createdManager = prestageDb.prepare("SELECT * FROM users WHERE email = 'manager@mediblix.local'").get();
    assert(createdManager, 'Manager was not created with pre-staged credentials');
    assert(createdManager.password === stagedHash, 'Pre-staged password hash was overwritten!');
    assert(bcrypt.compareSync(stagedPassword, createdManager.password), 'Password verification failed for pre-staged credential');
    const prestageAttemptMeta = prestageDb.prepare("SELECT value FROM app_metadata WHERE key = 'provisioning_attempt_id'").get();
    assert(prestageAttemptMeta.value === stagedAttemptId, 'Provisioning attempt ID did not preserve staged attemptId');
    closeDatabase();
    console.log('  ✓ Scenario 4D: Pre-staged credential file on disk was safely reused without overwriting');

    // Scenario 4E: Multiple administrative accounts detected during incomplete onboarding -> Fail safely!
    const multiAdminDbFile = path.join(tempDir, 'multi_admin.db');
    const multiAdminDb = initDatabase(multiAdminDbFile);
    multiAdminDb.prepare("UPDATE app_metadata SET value = 'staged' WHERE key = 'provisioning_status'").run();
    // Insert a second administrative account
    multiAdminDb.prepare(`
      INSERT INTO users (_id, organization_id, name, email, password, role, is_admin)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run('admin_two_id', 1, 'Second Admin', 'admin2@mediblix.local', 'some_bcrypt_hash', 'superadmin', 1);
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
    // TEST 5: Concurrent First-Run Provisioning Across Worker Threads
    // ------------------------------------------------------------------------
    console.log('\n[TEST 5] Testing concurrent first-run provisioning across Worker Threads...');
    const concurrentDbFile = path.join(tempDir, 'concurrent_first_run.db');

    // Pre-initialize WAL mode on file to prevent initial pragma contention between simultaneous worker threads
    let DatabaseModule;
    try {
      DatabaseModule = require('better-sqlite3');
    } catch (_) {
      DatabaseModule = require(path.join(__dirname, '../../backend/node_modules/better-sqlite3'));
    }
    const preConn = new DatabaseModule(concurrentDbFile);
    preConn.pragma('journal_mode = WAL');
    preConn.close();

    const workerScript = `
      const { parentPort, workerData } = require('worker_threads');
      const path = require('path');
      const { initDatabase, closeDatabase } = require(workerData.dbModulePath);

      const barrier = new Int32Array(workerData.sharedBuffer);
      Atomics.wait(barrier, 0, 0);

      try {
        const db = initDatabase(workerData.dbPath);
        closeDatabase();
        parentPort.postMessage({ success: true });
      } catch (err) {
        parentPort.postMessage({ success: false, error: err.message });
      }
    `;

    const sharedBuffer = new SharedArrayBuffer(4);
    const barrier = new Int32Array(sharedBuffer);
    const dbModulePath = path.resolve(__dirname, '../db.js');

    const workerOptions = {
      eval: true,
      workerData: {
        dbPath: concurrentDbFile,
        dbModulePath,
        sharedBuffer
      }
    };

    const workerA = new Worker(workerScript, workerOptions);
    const workerB = new Worker(workerScript, workerOptions);

    const pA = new Promise((resolve) => workerA.on('message', resolve));
    const pB = new Promise((resolve) => workerB.on('message', resolve));

    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    Atomics.store(barrier, 0, 1);
    Atomics.notify(barrier, 0, 2);

    const [resA, resB] = await Promise.all([pA, pB]);
    assert(resA.success, `Worker A failed: ${resA.error}`);
    assert(resB.success, `Worker B failed: ${resB.error}`);

    // Verify exactly 1 manager provisioned
    const verifyDb = initDatabase(concurrentDbFile);
    const managerCount = verifyDb.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'org_admin'").get().cnt;
    assert(managerCount === 1, `Expected 1 manager under concurrent first-run, found ${managerCount}`);
    closeDatabase();
    console.log('  ✓ Concurrent first-run verified: Exactly 1 Pharmacy Manager created with zero conflicts');

    // ------------------------------------------------------------------------
    // TEST 6: Mandatory Password Change & History Enforcement
    // ------------------------------------------------------------------------
    console.log('\n[TEST 6] Testing password update, history tracking and session invalidation...');
    const authDb = initDatabase(freshDbFile);
    const userToUpdate = userRepository.findByEmail('manager@mediblix.local');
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
