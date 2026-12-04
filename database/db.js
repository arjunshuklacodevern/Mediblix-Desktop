/**
 * Mediblix Desktop — SQLite Database Manager & Connection Layer
 *
 * Handles:
 *  - Dynamic database location resolution (AppData/userData on Windows, or custom/memory for tests)
 *  - WAL mode (Write-Ahead Logging) for high concurrency
 *  - Foreign key constraints enforcement
 *  - Schema migrations tracking
 *  - Automatic seeding of default organization and initial users
 *  - ACID transaction helpers for financial/stock consistency
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
let bcrypt;
try {
  bcrypt = require('bcryptjs');
} catch (e1) {
  try {
    bcrypt = require(path.join(__dirname, '../backend/node_modules/bcryptjs'));
  } catch (e2) {
    throw new Error('bcryptjs module not found: ' + e2.message);
  }
}

// Locate better-sqlite3 from backend or root node_modules
let Database;
try {
  Database = require('better-sqlite3');
} catch (e1) {
  try {
    Database = require(path.join(__dirname, '../backend/node_modules/better-sqlite3'));
  } catch (e2) {
    throw new Error('better-sqlite3 module not found. Please run npm install in backend or root: ' + e2.message);
  }
}

const { CURRENT_SCHEMA_VERSION, MIGRATIONS } = require('./schema');
const { getManagerCredentialsPath, protectAndStoreCredentials, readProtectedCredentials } = require('./credentials');

// True only when THIS process provisioned the initial manager. The Electron
// first-run notice keys off this, so an ordinary launch never replays it.
let provisionedManagerThisLaunch = false;

function wasSuperadminProvisionedThisLaunch() {
  return provisionedManagerThisLaunch;
}

function wasManagerProvisionedThisLaunch() {
  return provisionedManagerThisLaunch;
}
const { getCanonicalDbPath, ensureDbDirExists, getCanonicalDbDir, getInitialCredentialsPath } = require('./paths');

let dbInstance = null;

/**
 * Resolves canonical database file path in %APPDATA%/Mediblix/mediblix.db
 */
function getDefaultDbPath() {
  const dbPath = getCanonicalDbPath();
  ensureDbDirExists(dbPath);
  return dbPath;
}

/**
 * Generate 24-character hexadecimal ObjectId string (100% compatible with Mongo ObjectIds)
 */
function generateId() {
  return crypto.randomBytes(12).toString('hex');
}

/**
 * Sleep synchronously for a given number of milliseconds without CPU consumption using Atomics.wait
 */
function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  const int32 = new Int32Array(sab);
  Atomics.wait(int32, 0, 0, ms);
}

/**
 * Run migrations up to CURRENT_SCHEMA_VERSION with concurrency safety (exclusive BEGIN IMMEDIATE)
 */
function applyMigrations(db, customMigrations = null) {
  // Concurrency-safe migration execution with exclusive lock
  // With busy_timeout (default 5000ms), each BEGIN IMMEDIATE attempts up to 5s.
  // We allow 2 retries with a 100ms pause, yielding a bounded maximum wait of ~10.2 seconds.
  const maxAttempts = 2;
  let acquired = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      db.exec('BEGIN IMMEDIATE;');
      acquired = true;
      break;
    } catch (err) {
      const isLocked = err.code === 'SQLITE_BUSY' ||
                       (err.message && (err.message.includes('busy') || err.message.includes('locked')));
      if (isLocked) {
        if (attempt === maxAttempts) {
          throw new Error(`[DB] Migration lock acquisition timed out after ${maxAttempts} attempts: ${err.message}`);
        }
        sleepSync(100);
      } else {
        throw err;
      }
    }
  }

  if (!acquired) {
    throw new Error('[DB] Failed to acquire immediate migration lock.');
  }

  try {
    // Ensure schema_migrations exists inside the exclusive write transaction
    // This guarantees atomic bootstrap on fresh databases without uncoordinated DDL races.
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT DEFAULT (datetime('now'))
      );
    `);

    // Re-check applied versions inside exclusive transaction lock
    const appliedRows = db.prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all();
    const appliedVersions = new Set(appliedRows.map(r => r.version));
    const migrationsToRun = customMigrations || MIGRATIONS;

    for (const migration of migrationsToRun) {
      if (!appliedVersions.has(migration.version)) {
        console.log(`[DB] Applying migration ${migration.version}: ${migration.name}`);
        db.exec(migration.up);
        db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(migration.version, migration.name);
      }
    }
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch (_) {}
    console.error('[DB] Migration failed, transaction rolled back:', err.message);
    throw err;
  }
}

/**
 * Seed master pharmacy organization and superadmin user if empty
 */
function seedDefaults(db) {
  // Acquire immediate transaction lock for seeding to guarantee concurrency safety
  const maxAttempts = 2;
  let acquired = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      db.exec('BEGIN IMMEDIATE;');
      acquired = true;
      break;
    } catch (err) {
      const isLocked = err.code === 'SQLITE_BUSY' ||
                       (err.message && (err.message.includes('busy') || err.message.includes('locked')));
      if (isLocked) {
        if (attempt === maxAttempts) {
          throw new Error(`[DB] Seeding lock acquisition timed out after ${maxAttempts} attempts: ${err.message}`);
        }
        sleepSync(100);
      } else {
        throw err;
      }
    }
  }

  if (!acquired) {
    throw new Error('[DB] Failed to acquire immediate lock for seeding.');
  }

  try {
  // 1. Seed Default Organization
  let defaultOrg = db.prepare('SELECT * FROM organizations WHERE code = ?').get('DEFAULT');
  if (!defaultOrg) {
    const orgId = generateId();
    const info = db.prepare(`
      INSERT INTO organizations (
        _id, name, code, contact_person, contact_email, contact_phone, address, status, plan, subscription_expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orgId,
      'Mediblix Master Pharmacy',
      'DEFAULT',
      'Adarsh Pandey',
      'adarshrpandey10@gmail.com',
      '9876543210',
      'Master Pharmacy Hub',
      'Active',
      'Trial',
      new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString()
    );
    defaultOrg = db.prepare('SELECT * FROM organizations WHERE id = ?').get(info.lastInsertRowid);
    console.log('[DB] Seeded master organization:', defaultOrg.name);
  }

  // 2. Provision Initial Pharmacy Manager with attempt-correlated recovery
  const managerEmail = (process.env.MANAGER_EMAIL || process.env.ADMIN_EMAIL || 'manager@mediblix.local').toLowerCase().trim();
  const activeDbPath = typeof db.name === 'string' ? db.name : '';
  const credDir = (activeDbPath && activeDbPath !== ':memory:') ? path.dirname(activeDbPath) : getCanonicalDbDir();
  const credFilePath = getManagerCredentialsPath(credDir);

  // Check current provisioning state from app_metadata
  const statusMeta = db.prepare('SELECT value FROM app_metadata WHERE key = ?').get('provisioning_status');
  const attemptMeta = db.prepare('SELECT value FROM app_metadata WHERE key = ?').get('provisioning_attempt_id');
  const isCompleted = statusMeta && statusMeta.value === 'completed';

  if (!isCompleted) {
    // Detect all existing administrative accounts (independently checking is_admin = 1)
    const existingAdmins = db.prepare(`
      SELECT * FROM users
      WHERE role IN ('org_admin', 'superadmin') OR is_admin = 1 OR email = ?
    `).all(managerEmail);

    // If multiple administrative accounts exist, fail safely instead of arbitrarily picking one
    if (existingAdmins.length > 1) {
      throw new Error(
        `[DB] FATAL: Multiple administrative accounts detected (${existingAdmins.length}). ` +
        `Mediblix Desktop requires an unambiguous single-manager topology. ` +
        `Halting startup to prevent ambiguous state or unauthorized access.`
      );
    }

    const existingManager = existingAdmins.length === 1 ? existingAdmins[0] : null;

    if (existingManager) {
      // Incomplete provisioning state with an existing manager/administrative account.
      // Must verify cryptographic proof matching the committed provisioning attempt ID.
      // Ambiguous states or accounts without matching proof must fail closed.
      let fileVerified = false;
      const committedAttemptId = attemptMeta ? attemptMeta.value : null;

      if (committedAttemptId && fs.existsSync(credFilePath)) {
        try {
          const pkg = readProtectedCredentials(credFilePath);
          if (
            pkg &&
            pkg.attemptId === committedAttemptId &&
            pkg.email === existingManager.email &&
            bcrypt.compareSync(pkg.password, existingManager.password)
          ) {
            fileVerified = true;
          }
        } catch (_) {}
      }

      if (fileVerified) {
        // Recovery proof verified: mark provisioning completed
        db.prepare(`
          INSERT INTO app_metadata (key, value, updated_at) VALUES ('provisioning_status', 'completed', datetime('now'))
          ON CONFLICT(key) DO UPDATE SET value = 'completed', updated_at = datetime('now')
        `).run();
        console.log('[DB] Recovered incomplete provisioning: Staged credential proof (attemptId, email, bcrypt hash) verified.');
      } else {
        // FAIL CLOSED: Never silently complete, overwrite, or mutate an existing administrative account
        // without matching cryptographic proof.
        throw new Error(
          '[DB] FATAL: Existing administrative account detected in an uncompleted provisioning state without matching cryptographic proof. Ambiguous state must fail closed to prevent unauthorized access or account corruption.'
        );
      }
    } else {
      // No manager exists in DB. Check if a valid staged credential file already exists on disk.
      // Never blindly overwrite a potentially valid staged credential.
      let attemptId;
      let rawPassword;
      let passwordHash;

      if (fs.existsSync(credFilePath)) {
        try {
          const pkg = readProtectedCredentials(credFilePath);
          if (
            pkg &&
            typeof pkg.attemptId === 'string' &&
            pkg.attemptId.length > 0 &&
            pkg.email === managerEmail &&
            typeof pkg.password === 'string' &&
            typeof pkg.passwordHash === 'string' &&
            bcrypt.compareSync(pkg.password, pkg.passwordHash)
          ) {
            console.log('[DB] Valid pre-staged protected credential file found; reusing staged credentials for account creation.');
            attemptId = pkg.attemptId;
            rawPassword = pkg.password;
            passwordHash = pkg.passwordHash;
          }
        } catch (err) {
          console.warn('[DB] Existing credential file could not be parsed/decrypted:', err.message);
        }
      }

      if (!passwordHash) {
        attemptId = crypto.randomUUID();
        rawPassword = crypto.randomBytes(12).toString('base64url'); // 16 characters URL-safe high-entropy
        const salt = bcrypt.genSaltSync(10);
        passwordHash = bcrypt.hashSync(rawPassword, salt);

        // Stage and protect credential file FIRST before committing to SQLite
        const credentialPackage = {
          attemptId,
          email: managerEmail,
          password: rawPassword,
          passwordHash,
          createdAt: new Date().toISOString()
        };

        try {
          protectAndStoreCredentials(JSON.stringify(credentialPackage), credFilePath);
        } catch (fileErr) {
          throw new Error(`[DB] Failed to stage protected initial credentials file: ${fileErr.message}`);
        }
      }

      const userId = generateId();

      // Atomic commit: Insert manager with must_change_password = 1, record attemptId, and mark completed
      const runProvisionTx = db.transaction(() => {
        db.prepare(`
          INSERT INTO users (
            _id, organization_id, name, email, password, role, is_admin, must_change_password
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
        `).run(
          userId,
          defaultOrg.id,
          'Pharmacy Manager',
          managerEmail,
          passwordHash,
          'org_admin',
          1
        );

        db.prepare(`
          INSERT INTO app_metadata (key, value, updated_at) VALUES ('provisioning_status', 'completed', datetime('now'))
          ON CONFLICT(key) DO UPDATE SET value = 'completed', updated_at = datetime('now')
        `).run();

        db.prepare(`
          INSERT INTO app_metadata (key, value, updated_at) VALUES ('provisioning_attempt_id', ?, datetime('now'))
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
        `).run(attemptId);
      });

      runProvisionTx();
      provisionedManagerThisLaunch = true;
      console.log('[DB] Successfully provisioned initial Pharmacy Manager:', managerEmail);
    }
  }

  // 3. Seed Default Suppliers if none exist
  const supplierCount = db.prepare('SELECT COUNT(*) as count FROM suppliers').get().count;
  if (supplierCount === 0 && defaultOrg) {
    const sampleSuppliers = [
      {
        name: 'Cipla Pharmaceuticals',
        email: 'info@cipla.com',
        phone: '9876543210',
        address: 'Peninsula Chambers, Ganpatrao Kadam Marg, Lower Parel, Mumbai, Maharashtra 400013'
      },
      {
        name: 'Sun Pharma Industries',
        email: 'contact@sunpharma.com',
        phone: '8765432109',
        address: 'Sun House, CTS No. 201 B/1, Western Express Highway, Goregaon East, Mumbai, Maharashtra 400063'
      },
      {
        name: 'Dr. Reddy\'s Laboratories',
        email: 'support@drreddys.com',
        phone: '7654321098',
        address: '8-2-337, Road No. 3, Banjara Hills, Hyderabad, Telangana 500034'
      }
    ];

    const insertSupplier = db.prepare(`
      INSERT INTO suppliers (_id, organization_id, name, email, phone, address)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (const sup of sampleSuppliers) {
      insertSupplier.run(generateId(), defaultOrg.id, sup.name, sup.email, sup.phone, sup.address);
    }
    console.log('[DB] Seeded default suppliers.');
  }

  // 4. Seed sample purchase order if none exist
  const poCount = db.prepare('SELECT COUNT(*) as count FROM purchase_orders').get().count;
  if (poCount === 0 && defaultOrg) {
    const poId = generateId();
    const poResult = db.prepare(`
      INSERT INTO purchase_orders (
        _id, organization_id, supplier_name, supplier_email, supplier_phone, delivery_address, total_amount, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      poId,
      defaultOrg.id,
      'Cipla Pharmaceuticals',
      'info@cipla.com',
      '9876543210',
      'Peninsula Chambers, Ganpatrao Kadam Marg, Lower Parel, Mumbai, Maharashtra 400013',
      28600,
      'Delivered'
    );

    const insertItem = db.prepare(`
      INSERT INTO purchase_order_items (purchase_order_id, product_name, sku, quantity, price)
      VALUES (?, ?, ?, ?, ?)
    `);

    insertItem.run(poResult.lastInsertRowid, 'Calpol 650', 'PHR-CAL650', 500, 32);
    insertItem.run(poResult.lastInsertRowid, 'Limcee 500', 'PHR-LIMC500', 300, 42);
    console.log('[DB] Seeded sample purchase order.');
  }

  db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch (_) {}
    throw err;
  }
}

/**
 * Initializes and returns the SQLite database instance
 * @param {string} [customPath] - Optional custom path (e.g. for testing)
 */
function initDatabase(customPath) {
  // Fail-safe: Electron main process must never directly instantiate better-sqlite3 native bindings
  if (typeof process !== 'undefined' && process.type === 'browser') {
    throw new Error('[DB] Direct SQLite access is not supported in Electron main process. Access via local backend API.');
  }

  if (dbInstance && (!customPath || dbInstance.name === customPath)) {
    return dbInstance;
  }

  // Resolves custom path, or canonical path (which supports MEDIBLIX_DB_PATH / SQLITE_DB_PATH override)
  const targetPath = customPath || getDefaultDbPath();
  const isMemory = targetPath === ':memory:';

  if (!isMemory) {
    const parentDir = path.dirname(targetPath);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }
  }

  console.log(`[DB] Opening SQLite database: ${targetPath}`);
  const db = new Database(targetPath, { timeout: 5000 });

  // Performance and integrity PRAGMAs
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  if (!isMemory) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }

  // Run migrations
  applyMigrations(db);

  // Seed baseline records if needed. The provisioning flag describes this
  // initialisation only, so it is reset before seeding runs.
  provisionedSuperadminThisLaunch = false;
  seedDefaults(db);

  dbInstance = db;
  return dbInstance;
}

/**
 * Get active database instance (throws if not initialized)
 */
function getDatabase() {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

/**
 * Close database connection
 */
function closeDatabase() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch (e) {
      console.error('[DB] Error closing database:', e);
    }
    dbInstance = null;
  }
}

/**
 * Execute a callback inside an atomic SQLite transaction
 * Automatically rolls back if an exception is thrown
 * @param {Function} callback - Function receiving db parameter
 * @returns {*} Return value of the callback
 */
function runInTransaction(callback) {
  const db = getDatabase();
  return db.transaction(callback)();
}

module.exports = {
  initDatabase,
  getDatabase,
  closeDatabase,
  runInTransaction,
  generateId,
  seedDefaults,
  wasSuperadminProvisionedThisLaunch,
  wasManagerProvisionedThisLaunch,
  getDefaultDbPath,
  getCanonicalDbPath,
  getCanonicalDbDir,
  applyMigrations,
  CURRENT_SCHEMA_VERSION
};
