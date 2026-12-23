/**
 * Automated Verification Test Suite for Mediblix SQLite Runtime
 *
 * Verifies:
 *  1. Initialization & PRAGMA configuration (foreign_keys, WAL, busy_timeout)
 *  2. Schema migrations tracking
 *  3. Baseline seeding (Organization, Superadmin, Suppliers, Purchase Orders)
 *  4. Foreign key constraint enforcement
 *  5. Data persistence across database close and re-open (survives restart)
 *  6. ACID transaction atomicity & rollback on failure (Stock & Billing)
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
let bcrypt;
try {
  bcrypt = require('bcryptjs');
} catch (e) {
  bcrypt = require(path.join(__dirname, '../../backend/node_modules/bcryptjs'));
}

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Admin@Mediblix2026';

const {
  initDatabase,
  closeDatabase,
  runInTransaction,
  generateId,
  applyMigrations,
  isFirstRunSetupRequired,
  CURRENT_SCHEMA_VERSION
} = require('../db');

function assert(condition, message) {
  if (!condition) {
    throw new Error(`[ASSERTION FAILED]: ${message}`);
  }
}

async function runTests() {
  console.log('=== [MEDIBLIX SQLITE TEST SUITE] ===');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mediblix-sqlite-test-'));
  const testDbFile = path.join(tempDir, 'test_mediblix.db');

  try {
    // ------------------------------------------------------------------------
    // TEST 1: Database Initialization & PRAGMAs
    // ------------------------------------------------------------------------
    console.log('\n[TEST 1] Initializing database at:', testDbFile);
    let db = initDatabase(testDbFile);

    const fk = db.pragma('foreign_keys', { simple: true });
    assert(fk === 1, `Expected foreign_keys = 1, got ${fk}`);
    console.log('  ✓ PRAGMA foreign_keys = ON (verified)');

    const jm = db.pragma('journal_mode', { simple: true });
    assert(jm.toLowerCase() === 'wal', `Expected journal_mode = wal, got ${jm}`);
    console.log('  ✓ PRAGMA journal_mode = WAL (verified)');

    const bt = db.pragma('busy_timeout', { simple: true });
    assert(bt === 5000, `Expected busy_timeout = 5000, got ${bt}`);
    console.log('  ✓ PRAGMA busy_timeout = 5000 (verified)');

    // ------------------------------------------------------------------------
    // TEST 2: Schema Migrations
    // ------------------------------------------------------------------------
    console.log('\n[TEST 2] Verifying schema migrations...');
    const appliedV1 = db.prepare('SELECT * FROM schema_migrations WHERE version = 1').get();
    assert(appliedV1 && appliedV1.name === '001_initial_schema', 'Migration 001_initial_schema not recorded in schema_migrations');
    console.log(`  ✓ Migration v1 recorded: ${appliedV1.name}`);
    const appliedV2 = db.prepare('SELECT * FROM schema_migrations WHERE version = 2').get();
    assert(appliedV2 && appliedV2.name === '002_bidirectional_sync_tracking', 'Migration 002_bidirectional_sync_tracking not recorded');
    console.log(`  ✓ Migration v2 recorded: ${appliedV2.name}`);
    const appliedV4 = db.prepare('SELECT * FROM schema_migrations WHERE version = 4').get();
    assert(appliedV4 && appliedV4.name === '004_desktop_metadata_and_manager_onboarding', 'Migration 004 not recorded');
    console.log(`  ✓ Migration v4 recorded: ${appliedV4.name}`);
    const appliedCurrent = db.prepare('SELECT * FROM schema_migrations WHERE version = ?').get(CURRENT_SCHEMA_VERSION);
    assert(appliedCurrent, `Migration v${CURRENT_SCHEMA_VERSION} not recorded`);
    assert(CURRENT_SCHEMA_VERSION === 5, `Expected CURRENT_SCHEMA_VERSION = 5, got ${CURRENT_SCHEMA_VERSION}`);
    console.log(`  ✓ Migration v${CURRENT_SCHEMA_VERSION} recorded: ${appliedCurrent.name}`);

    // Verify Migration 005 GST persistence columns
    const saleCols = db.prepare("PRAGMA table_info(sales)").all().map(c => c.name);
    for (const col of ['subtotal_amount', 'discount_amount', 'gst_amount', 'cgst_amount', 'sgst_amount', 'igst_amount', 'extra_charges', 'rate_includes_gst', 'tax_type', 'tax_available']) {
      assert(saleCols.includes(col), `Missing sales.${col} from Migration 005`);
    }
    const saleItemCols = db.prepare("PRAGMA table_info(sale_items)").all().map(c => c.name);
    for (const col of ['gst_percent', 'taxable_amount', 'gst_amount', 'cgst_amount', 'sgst_amount', 'igst_amount', 'line_total', 'rate_includes_gst']) {
      assert(saleItemCols.includes(col), `Missing sale_items.${col} from Migration 005`);
    }
    const productCols = db.prepare("PRAGMA table_info(products)").all().map(c => c.name);
    assert(productCols.includes('gst_percent'), 'Missing products.gst_percent from Migration 005');
    const returnCols = db.prepare("PRAGMA table_info(sale_returns)").all().map(c => c.name);
    assert(returnCols.includes('refund_gst_amount') && returnCols.includes('refund_taxable_amount'), 'Missing sale_returns refund tax columns from Migration 005');
    console.log('  ✓ Migration v5 GST persistence columns verified');

    // Verify app_metadata table
    const appMetadataTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='app_metadata'").get();
    assert(appMetadataTable, 'app_metadata table was not created by Migration 004');
    console.log('  ✓ app_metadata table verified in sqlite_master');

    // Verify users.must_change_password column
    const userColumns = db.prepare("PRAGMA table_info(users)").all();
    const hasMustChangePwd = userColumns.some(col => col.name === 'must_change_password');
    assert(hasMustChangePwd, 'must_change_password column was not added to users table');
    console.log('  ✓ users.must_change_password column verified');

    // ------------------------------------------------------------------------
    // TEST 3: Baseline Seeding
    // ------------------------------------------------------------------------
    console.log('\n[TEST 3] Verifying seeded records...');
    const defaultOrg = db.prepare('SELECT * FROM organizations WHERE code = ?').get('DEFAULT');
    assert(defaultOrg, 'Default organization was not seeded');
    assert(defaultOrg._id && defaultOrg._id.length === 24, 'Organization _id must be 24-character hexadecimal ObjectId');
    console.log(`  ✓ Default Organization verified: "${defaultOrg.name}" (_id: ${defaultOrg._id})`);

    const adminCount = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role IN ('org_admin', 'superadmin') OR is_admin = 1").get().cnt;
    assert(adminCount === 0, `Fresh DB must defer Manager creation until one-time setup, found ${adminCount}`);
    assert(isFirstRunSetupRequired(db) === true, 'isFirstRunSetupRequired(db) must return true on fresh DB');
    console.log('  ✓ Fresh database defers Manager setup cleanly (0 auto-seeded admins, pending_setup)');

    const suppliers = db.prepare('SELECT * FROM suppliers WHERE organization_id = ?').all(defaultOrg.id);
    assert(suppliers.length === 3, `Expected 3 suppliers, got ${suppliers.length}`);
    console.log(`  ✓ Seeded suppliers count: ${suppliers.length}`);

    const pos = db.prepare('SELECT * FROM purchase_orders WHERE organization_id = ?').all(defaultOrg.id);
    assert(pos.length >= 1, 'Expected at least 1 purchase order');
    const poItems = db.prepare('SELECT * FROM purchase_order_items WHERE purchase_order_id = ?').all(pos[0].id);
    assert(poItems.length === 2, `Expected 2 PO items, got ${poItems.length}`);
    console.log(`  ✓ Purchase orders verified with ${poItems.length} items`);

    // ------------------------------------------------------------------------
    // TEST 4: Foreign Key Constraint Enforcement
    // ------------------------------------------------------------------------
    console.log('\n[TEST 4] Testing foreign key enforcement...');
    let fkBlocked = false;
    try {
      db.prepare(`
        INSERT INTO products (_id, organization_id, name, sku, category, quantity, price)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(generateId(), 999999, 'Ghost Medicine', 'GH-001', 'Tablet', 10, 50);
    } catch (err) {
      if (err.message.includes('FOREIGN KEY constraint failed')) {
        fkBlocked = true;
      }
    }
    assert(fkBlocked, 'Foreign key violation was not blocked by SQLite!');
    console.log('  ✓ Foreign key constraint successfully rejected invalid organization_id');

    // ------------------------------------------------------------------------
    // TEST 5: Data Persistence Across Restart
    // ------------------------------------------------------------------------
    console.log('\n[TEST 5] Testing persistence across restart...');
    const prodId = generateId();
    db.prepare(`
      INSERT INTO products (_id, organization_id, name, sku, category, quantity, price)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(prodId, defaultOrg.id, 'Paracetamol 650mg', 'PCM-650', 'Analgesic', 100, 2.5);

    // Close database
    closeDatabase();
    console.log('  ✓ Database closed');

    // Reopen database
    db = initDatabase(testDbFile);
    console.log('  ✓ Database re-opened from disk');

    const persistedProduct = db.prepare('SELECT * FROM products WHERE _id = ?').get(prodId);
    assert(persistedProduct, 'Product was lost after closing and reopening database!');
    assert(persistedProduct.name === 'Paracetamol 650mg', `Product name mismatch: ${persistedProduct.name}`);
    assert(persistedProduct.quantity === 100, `Product quantity mismatch: ${persistedProduct.quantity}`);
    console.log(`  ✓ Persisted product verified: "${persistedProduct.name}", Qty: ${persistedProduct.quantity}`);

    // ------------------------------------------------------------------------
    // TEST 6: ACID Transactions & Rollback on Error
    // ------------------------------------------------------------------------
    console.log('\n[TEST 6] Testing ACID transaction atomicity & rollback...');
    
    // Test 6A: Successful atomic checkout transaction
    const initialQty = persistedProduct.quantity;
    const saleId = generateId();

    runInTransaction(() => {
      // Insert customer
      const custId = generateId();
      const custRes = db.prepare(`
        INSERT INTO customers (_id, organization_id, name, mobile)
        VALUES (?, ?, ?, ?)
      `).run(custId, defaultOrg.id, 'John Doe', '9876543210');

      // Insert sale
      const saleRes = db.prepare(`
        INSERT INTO sales (_id, organization_id, customer_id, total_amount, payment_method, invoice_number)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(saleId, defaultOrg.id, custRes.lastInsertRowid, 50, 'Cash', 'INV-TEST-001');

      // Insert sale item
      db.prepare(`
        INSERT INTO sale_items (_id, sale_id, product_id, quantity, price)
        VALUES (?, ?, ?, ?, ?)
      `).run(generateId(), saleRes.lastInsertRowid, persistedProduct.id, 20, 2.5);

      // Decrement product inventory
      const upd = db.prepare(`
        UPDATE products SET quantity = quantity - ? WHERE id = ?
      `).run(20, persistedProduct.id);
      assert(upd.changes === 1, 'Stock decrement update failed');
    });

    const afterSaleProduct = db.prepare('SELECT * FROM products WHERE id = ?').get(persistedProduct.id);
    assert(afterSaleProduct.quantity === initialQty - 20, `Expected quantity ${initialQty - 20}, got ${afterSaleProduct.quantity}`);
    const recordedSale = db.prepare('SELECT * FROM sales WHERE _id = ?').get(saleId);
    assert(recordedSale, 'Sale record missing after commit');
    console.log('  ✓ Successful atomic transaction committed: Stock decremented from 100 to 80, sale recorded');

    // Test 6B: Failing transaction with guaranteed rollback
    let rollbackCaught = false;
    try {
      runInTransaction(() => {
        // Step 1: Decrement stock
        db.prepare('UPDATE products SET quantity = quantity - 50 WHERE id = ?').run(persistedProduct.id);
        
        // Step 2: Simulate failure (e.g. invalid foreign key or explicit runtime error)
        throw new Error('Simulated payment gateway / validation crash');
      });
    } catch (e) {
      rollbackCaught = true;
      console.log('  ✓ Caught intentional error in transaction:', e.message);
    }

    assert(rollbackCaught, 'Transaction did not catch error');
    const rolledBackProduct = db.prepare('SELECT * FROM products WHERE id = ?').get(persistedProduct.id);
    assert(
      rolledBackProduct.quantity === 80,
      `Expected rolled-back quantity 80, got ${rolledBackProduct.quantity} (Stock was mutated despite failure!)`
    );
    console.log('  ✓ Rollback verified: Product quantity remained 80 (no partial mutation)');

    console.log('\n========================================');
    console.log('🎉 ALL 6 TEST SUITES PASSED FLAWLESSLY!');
    console.log('========================================\n');
    closeDatabase();

    // ------------------------------------------------------------------------
    // TEST 7: Migration 004 Upgrade from Existing v3 Database & Concurrency
    // ------------------------------------------------------------------------
    console.log('\n[TEST 7] Testing v3 database upgrade, data preservation & concurrency safety...');
    const upgradeDbFile = path.join(tempDir, 'test_upgrade_v3.db');
    let DatabaseModule;
    try {
      DatabaseModule = require('better-sqlite3');
    } catch (_) {
      DatabaseModule = require(path.join(__dirname, '../../backend/node_modules/better-sqlite3'));
    }

    // Step 7A: Create a simulated existing v3 database with full v3 schema and data
    const rawDb = new DatabaseModule(upgradeDbFile);
    rawDb.pragma('journal_mode = WAL');
    rawDb.pragma('foreign_keys = ON');

    // Run Migrations 1 through 3 to create exact v3 baseline
    const { MIGRATIONS: allMigrations } = require('../schema');
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT DEFAULT (datetime('now'))
      );
    `);
    for (const m of allMigrations.filter(m => m.version <= 3)) {
      rawDb.exec(m.up);
      rawDb.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(m.version, m.name);
    }

    // Insert pre-existing v3 user with known password hash
    const preExistingHash = bcrypt.hashSync('ExistingManager@2026', 10);
    rawDb.prepare(`
      INSERT INTO users (_id, name, email, password, role, is_admin)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('user_existing_v3_id_123', 'Existing Manager', 'manager@v3pharmacy.local', preExistingHash, 'org_admin', 1);

    rawDb.close();
    console.log('  ✓ Simulated pre-existing v3 database created with existing user and password hash');

    // Step 7B: Open with initDatabase (triggers applyMigrations to v4)
    const upgradedDb = initDatabase(upgradeDbFile);
    const v4Record = upgradedDb.prepare('SELECT * FROM schema_migrations WHERE version = 4').get();
    assert(v4Record, 'Migration 004 not applied to existing v3 database');

    // Verify existing user data and password hash preserved
    const preservedUser = upgradedDb.prepare('SELECT * FROM users WHERE email = ?').get('manager@v3pharmacy.local');
    assert(preservedUser, 'Pre-existing user was lost during migration to v4');
    assert(preservedUser.password === preExistingHash, 'Pre-existing password hash was corrupted during migration');
    assert(bcrypt.compareSync('ExistingManager@2026', preservedUser.password), 'Password verification failed for preserved hash');
    assert(preservedUser.must_change_password === 0, 'Existing user must_change_password should default to 0');
    console.log('  ✓ Pre-existing v3 user data and bcrypt password hash 100% preserved intact');

    // Step 7C: Actual concurrent applyMigrations() test on fresh database using Worker Threads
    console.log('  Testing actual simultaneous applyMigrations() across independent Worker Threads on a fresh database...');
    const { Worker } = require('worker_threads');
    const concurrentDbFile = path.join(tempDir, 'test_concurrent_fresh_migrations.db');

    // Pre-initialize WAL mode on file to allow true multi-reader/writer concurrency without pragma contention
    const preConn = new DatabaseModule(concurrentDbFile);
    preConn.pragma('journal_mode = WAL');
    preConn.close();

    // Worker code: opens independent connection on fresh file, waits on shared barrier, calls applyMigrations()
    const workerScript = `
      const { parentPort, workerData } = require('worker_threads');
      const path = require('path');
      const { applyMigrations } = require(workerData.dbModulePath);
      let Database;
      try {
        Database = require('better-sqlite3');
      } catch (_) {
        Database = require(path.join(workerData.backendModules, 'better-sqlite3'));
      }

      const barrier = new Int32Array(workerData.sharedBuffer);
      // Wait for parent signal (barrier index 0 set to 1)
      Atomics.wait(barrier, 0, 0);

      try {
        const db = new Database(workerData.dbPath, { timeout: 5000 });
        db.pragma('busy_timeout = 5000');
        db.pragma('foreign_keys = ON');

        applyMigrations(db);
        db.close();
        parentPort.postMessage({ success: true });
      } catch (err) {
        parentPort.postMessage({ success: false, error: err.message, code: err.code, stack: err.stack });
      }
    `;

    const sharedBuffer = new SharedArrayBuffer(4);
    const barrier = new Int32Array(sharedBuffer);
    const dbModulePath = path.resolve(__dirname, '../db.js');
    const backendModules = path.resolve(__dirname, '../../backend/node_modules');

    const workerOptions = {
      eval: true,
      workerData: {
        dbPath: concurrentDbFile,
        dbModulePath,
        backendModules,
        sharedBuffer
      }
    };

    const workerA = new Worker(workerScript, workerOptions);
    const workerB = new Worker(workerScript, workerOptions);

    const workerAPromise = new Promise((resolve, reject) => {
      workerA.on('message', resolve);
      workerA.on('error', reject);
    });

    const workerBPromise = new Promise((resolve, reject) => {
      workerB.on('message', resolve);
      workerB.on('error', reject);
    });

    // Small delay to ensure both workers are running and blocked at the barrier
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);

    // Release both workers simultaneously
    Atomics.store(barrier, 0, 1);
    Atomics.notify(barrier, 0, 2);

    const [resA, resB] = await Promise.all([workerAPromise, workerBPromise]);

    assert(resA.success, `Worker A applyMigrations failed: ${resA.error} (code: ${resA.code})\n${resA.stack}`);
    assert(resB.success, `Worker B applyMigrations failed: ${resB.error} (code: ${resB.code})\n${resB.stack}`);

    // Verify database state after concurrent run
    const verifyConn = new DatabaseModule(concurrentDbFile);
    const appliedRowsA = verifyConn.prepare('SELECT version, name FROM schema_migrations ORDER BY version ASC').all();
    assert(appliedRowsA.length === CURRENT_SCHEMA_VERSION, `Expected ${CURRENT_SCHEMA_VERSION} migrations, got ${appliedRowsA.length}`);
    const versionsSet = new Set(appliedRowsA.map(r => r.version));
    assert(versionsSet.size === CURRENT_SCHEMA_VERSION, 'Duplicate migration version recorded under concurrent execution');

    // Verify all required tables created
    const tables = verifyConn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t => t.name);
    assert(tables.includes('schema_migrations'), 'schema_migrations table missing');
    assert(tables.includes('app_metadata'), 'app_metadata table missing');
    assert(tables.includes('users'), 'users table missing');
    assert(tables.includes('organizations'), 'organizations table missing');

    verifyConn.close();
    console.log('  ✓ Genuine multi-threaded simultaneous applyMigrations() passed on brand-new DB: Zero conflicts, zero duplicates');

    // Step 7D: Actual applyMigrations() rollback test with controlled failing migration
    console.log('  Testing actual applyMigrations() rollback with a controlled failing migration...');
    const failRollbackDbFile = path.join(tempDir, 'test_fail_rollback.db');
    const failDbConn = new DatabaseModule(failRollbackDbFile);
    failDbConn.pragma('journal_mode = WAL');
    failDbConn.pragma('foreign_keys = ON');
    failDbConn.pragma('busy_timeout = 5000');

    // Define mock migrations: Migration 1 succeeds, Migration 2 fails
    const mockMigrations = [
      {
        version: 1,
        name: "001_good_migration",
        up: "CREATE TABLE good_table (id INTEGER PRIMARY KEY, title TEXT);"
      },
      {
        version: 2,
        name: "002_bad_migration",
        up: "CREATE TABLE bad_table (id INTEGER PRIMARY KEY); INVALID SYNTAX ERROR ON PURPOSE;"
      }
    ];

    // First, run only good migration 1
    applyMigrations(failDbConn, [mockMigrations[0]]);
    const goodRecord = failDbConn.prepare('SELECT * FROM schema_migrations WHERE version = 1').get();
    assert(goodRecord, 'Good migration 1 was not recorded');
    const goodTableCheck = failDbConn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='good_table'").get();
    assert(goodTableCheck, 'good_table missing after migration 1');
    console.log('  ✓ Baseline good migration committed');

    // Next, attempt to run mock migration 2 (which fails)
    let migrationFailed = false;
    try {
      applyMigrations(failDbConn, mockMigrations);
    } catch (e) {
      migrationFailed = true;
      console.log('  ✓ Caught expected failure from bad migration:', e.message);
    }

    assert(migrationFailed, 'applyMigrations did not fail on invalid migration');

    // Verify bad_table does NOT exist (schema changes rolled back)
    const badTableCheck = failDbConn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='bad_table'").get();
    assert(!badTableCheck, 'bad_table exists despite migration rollback!');

    // Verify version 2 is NOT recorded in schema_migrations
    const badRecord = failDbConn.prepare('SELECT * FROM schema_migrations WHERE version = 2').get();
    assert(!badRecord, 'Failed migration version 2 was erroneously persisted in schema_migrations!');

    // Verify version 1 and good_table REMAIN intact (isolation)
    const intactRecord = failDbConn.prepare('SELECT * FROM schema_migrations WHERE version = 1').get();
    assert(intactRecord, 'Previously committed migration 1 was corrupted by subsequent rollback');
    const intactTable = failDbConn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='good_table'").get();
    assert(intactTable, 'Previously committed good_table was corrupted');

    failDbConn.close();
    console.log('  ✓ Actual applyMigrations() rollback verified: Schema and migration-record completely rolled back, prior migrations intact');

    console.log('\n========================================');
    console.log('🎉 ALL 7 TEST SUITES (INCLUDING ACTUAL CONCURRENCY & ROLLBACK) PASSED!');
    console.log('========================================\n');
    closeDatabase();
  } finally {
    // Cleanup temporary test directory
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (e) {}
  }
}

runTests().catch(err => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
