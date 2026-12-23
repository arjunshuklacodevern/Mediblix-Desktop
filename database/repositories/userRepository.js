/**
 * Mediblix Desktop — User & Auth SQLite Repository
 */

const { getDatabase, generateId, resolveOrgInternalId } = require('./baseRepository');
const organizationRepository = require('./organizationRepository');
let bcrypt;
try {
  bcrypt = require('bcryptjs');
} catch (e1) {
  try {
    bcrypt = require(require('path').join(__dirname, '../../backend/node_modules/bcryptjs'));
  } catch (e2) {
    throw new Error('bcryptjs module not found: ' + e2.message);
  }
}

/**
 * A stored credential is only ever exposed as a bcrypt hash. `last_password`
 * and archived history entries must never contain a recoverable secret.
 */
function isBcryptHash(value) {
  return typeof value === 'string' && /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(value);
}

function mapRow(row) {
  if (!row) return null;
  return {
    _id: row._id,
    id: row.id,
    name: row.name,
    email: row.email,
    password: row.password,
    passwordHistory: JSON.parse(row.password_history || '[]'),
    role: row.role,
    isAdmin: Boolean(row.is_admin),
    mustChangePassword: Boolean(row.must_change_password),
    organization: row.organization_id ? organizationRepository.findById(row.organization_id) : null,
    organizationId: row.organization_id,
    sessionVersion: row.session_version,
    activeSessionKey: row.active_session_key,
    activeDeviceInfo: JSON.parse(row.active_device_info || '{}'),
    deviceAccessLogs: JSON.parse(row.device_access_logs || '[]'),
    conflictAttemptsCount: row.conflict_attempts_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

const userRepository = {
  findByEmail(email) {
    if (!email) return null;
    const db = getDatabase();
    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase().trim());
    return mapRow(row);
  },

  findById(idOrIdStr) {
    if (!idOrIdStr) return null;
    const db = getDatabase();
    const row = db.prepare('SELECT * FROM users WHERE _id = ? OR id = ?').get(String(idOrIdStr), String(idOrIdStr));
    return mapRow(row);
  },

  create(data) {
    const db = getDatabase();
    const _id = data._id || generateId();
    const orgInternalId = resolveOrgInternalId(data.organization || data.organizationId);
    const now = new Date().toISOString();

    let passwordHash = data.password;
    if (!passwordHash.startsWith('$2a$') && !passwordHash.startsWith('$2b$')) {
      const salt = bcrypt.genSaltSync(10);
      passwordHash = bcrypt.hashSync(passwordHash, salt);
    }

    const info = db.prepare(`
      INSERT INTO users (
        _id, organization_id, name, email, password, role, is_admin, must_change_password,
        session_version, active_session_key, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      _id,
      orgInternalId,
      data.name,
      data.email.toLowerCase().trim(),
      passwordHash,
      data.role || 'staff',
      data.isAdmin ? 1 : 0,
      data.mustChangePassword ? 1 : 0,
      1,
      data.activeSessionKey || null,
      now,
      now
    );

    if (data.role === 'org_admin' || data.role === 'superadmin' || data.isAdmin) {
      db.prepare(`
        INSERT INTO app_metadata (key, value, updated_at)
        VALUES ('provisioning_status', 'completed', datetime('now'))
        ON CONFLICT(key) DO UPDATE SET
          value = CASE WHEN app_metadata.value = 'pending_setup' THEN 'completed' ELSE app_metadata.value END,
          updated_at = datetime('now')
      `).run();
    }

    return this.findById(info.lastInsertRowid);
  },

  /**
   * Returns true only when initial onboarding is incomplete and zero admin/manager accounts exist.
   */
  isSetupRequired() {
    const db = getDatabase();
    const statusRow = db.prepare("SELECT value FROM app_metadata WHERE key = 'provisioning_status'").get();
    if (statusRow && statusRow.value === 'completed') {
      return false;
    }
    const adminCount = db.prepare(`
      SELECT COUNT(*) as count FROM users
      WHERE role IN ('org_admin', 'superadmin') OR is_admin = 1
    `).get().count;
    return Number(adminCount) === 0;
  },

  /**
   * Atomically creates the single initial Pharmacy Manager (org_admin) and marks provisioning completed.
   * Uses BEGIN IMMEDIATE via .immediate() to prevent concurrent duplicate setup race conditions.
   */
  setupInitialManager({ name, email, password, sessionKey = null, activeDeviceInfo = null, logEntry = null }) {
    const db = getDatabase();
    const normalizedEmail = String(email || '').toLowerCase().trim();
    const trimmedName = String(name || '').trim();
    const now = new Date().toISOString();

    const salt = bcrypt.genSaltSync(10);
    const passwordHash = bcrypt.hashSync(password, salt);

    const runAtomicSetup = db.transaction(() => {
      const statusRow = db.prepare("SELECT value FROM app_metadata WHERE key = 'provisioning_status'").get();
      if (statusRow && statusRow.value === 'completed') {
        const err = new Error('Initial Manager setup has already been completed.');
        err.statusCode = 409;
        throw err;
      }

      const existingAdmins = db.prepare(`
        SELECT COUNT(*) as count FROM users
        WHERE role IN ('org_admin', 'superadmin') OR is_admin = 1
      `).get().count;
      if (Number(existingAdmins) > 0) {
        const err = new Error('An initial Manager account already exists.');
        err.statusCode = 409;
        throw err;
      }

      const existingEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
      if (existingEmail) {
        const err = new Error('A user with this email already exists.');
        err.statusCode = 409;
        throw err;
      }

      const orgRow =
        db.prepare("SELECT id FROM organizations WHERE code = 'DEFAULT' LIMIT 1").get() ||
        db.prepare('SELECT id FROM organizations ORDER BY id ASC LIMIT 1').get();
      if (!orgRow) {
        const err = new Error('Default pharmacy organization is missing from database.');
        err.statusCode = 500;
        throw err;
      }

      const _id = generateId();
      const logs = logEntry ? [logEntry] : [];

      const info = db.prepare(`
        INSERT INTO users (
          _id, organization_id, name, email, password, role, is_admin, must_change_password,
          session_version, active_session_key, active_device_info, device_access_logs, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'org_admin', 1, 0, 1, ?, ?, ?, ?, ?)
      `).run(
        _id,
        orgRow.id,
        trimmedName,
        normalizedEmail,
        passwordHash,
        sessionKey,
        JSON.stringify(activeDeviceInfo || {}),
        JSON.stringify(logs),
        now,
        now
      );

      db.prepare(`
        INSERT INTO app_metadata (key, value, updated_at) VALUES ('provisioning_status', 'completed', datetime('now'))
        ON CONFLICT(key) DO UPDATE SET value = 'completed', updated_at = datetime('now')
      `).run();

      db.prepare(`
        INSERT INTO app_metadata (key, value, updated_at) VALUES ('provisioning_attempt_id', 'local-setup', datetime('now'))
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
      `).run();

      return info.lastInsertRowid;
    });

    const insertedId = runAtomicSetup.immediate();
    return this.findById(insertedId);
  },

  matchPassword(enteredPassword, storedHash) {
    if (!enteredPassword || !storedHash) return false;
    return bcrypt.compareSync(enteredPassword, storedHash);
  },

  recordConflictAttempt(userIdOrIdStr, logEntry) {
    const user = this.findById(userIdOrIdStr);
    if (!user) return null;
    const db = getDatabase();
    const now = new Date().toISOString();
    const logs = user.deviceAccessLogs || [];
    logs.unshift(logEntry);
    if (logs.length > 50) logs.length = 50;

    const newConflictCount = (user.conflictAttemptsCount || 0) + 1;
    db.prepare(`
      UPDATE users
      SET conflict_attempts_count = ?, device_access_logs = ?, updated_at = ?
      WHERE _id = ? OR id = ?
    `).run(newConflictCount, JSON.stringify(logs), now, String(userIdOrIdStr), String(userIdOrIdStr));

    return this.findById(userIdOrIdStr);
  },

  recordLoginSuccess(userIdOrIdStr, sessionKey, deviceInfo, logEntry) {
    const user = this.findById(userIdOrIdStr);
    if (!user) return null;
    const db = getDatabase();
    const now = new Date().toISOString();
    const logs = user.deviceAccessLogs || [];
    if (logEntry) {
      logs.unshift(logEntry);
      if (logs.length > 50) logs.length = 50;
    }

    db.prepare(`
      UPDATE users
      SET active_session_key = ?, active_device_info = ?, device_access_logs = ?, updated_at = ?
      WHERE _id = ? OR id = ?
    `).run(
      sessionKey,
      JSON.stringify(deviceInfo || {}),
      JSON.stringify(logs),
      now,
      String(userIdOrIdStr),
      String(userIdOrIdStr)
    );

    return this.findById(userIdOrIdStr);
  },

  updateSession(userIdOrIdStr, sessionKey, deviceInfo) {
    return this.recordLoginSuccess(userIdOrIdStr, sessionKey, deviceInfo, null);
  },

  clearSession(userIdOrIdStr, logEntry) {
    const user = this.findById(userIdOrIdStr);
    if (!user) return null;
    const db = getDatabase();
    const now = new Date().toISOString();
    const logs = user.deviceAccessLogs || [];
    if (logEntry) {
      logs.unshift(logEntry);
      if (logs.length > 50) logs.length = 50;
    }

    db.prepare(`
      UPDATE users
      SET active_session_key = NULL, device_access_logs = ?, updated_at = ?
      WHERE _id = ? OR id = ?
    `).run(JSON.stringify(logs), now, String(userIdOrIdStr), String(userIdOrIdStr));

    return this.findById(userIdOrIdStr);
  },

  updatePassword(userIdOrIdStr, newPassword, logEntry) {
    const user = this.findById(userIdOrIdStr);
    if (!user) return null;
    const db = getDatabase();
    const now = new Date().toISOString();

    // Only the previous hash is retained: enough to prove a rotation happened,
    // and useless to anyone who reads the database.
    const previousHash = isBcryptHash(user.password) ? user.password : null;
    const history = (user.passwordHistory || []).filter(
      (entry) => entry && typeof entry === "object"
    );
    if (previousHash) {
      history.unshift({
        pin: null,
        hashed: true,
        deactivatedAt: now,
        status: "Disabled",
      });
      if (history.length > 15) history.length = 15;
    }

    let passwordHash = newPassword;
    if (!isBcryptHash(passwordHash)) {
      const salt = bcrypt.genSaltSync(10);
      passwordHash = bcrypt.hashSync(passwordHash, salt);
    }

    const logs = user.deviceAccessLogs || [];
    if (logEntry) {
      logs.unshift(logEntry);
      if (logs.length > 50) logs.length = 50;
    }

    const newSessionVersion = (user.sessionVersion || 1) + 1;

    db.prepare(`
      UPDATE users SET
        password = ?,
        last_password = ?,
        password_history = ?,
        active_session_key = NULL,
        session_version = ?,
        must_change_password = 0,
        device_access_logs = ?,
        updated_at = ?
      WHERE _id = ? OR id = ?
    `)    .run(
      passwordHash,
      previousHash,
      JSON.stringify(history),
      newSessionVersion,
      JSON.stringify(logs),
      now,
      String(userIdOrIdStr),
      String(userIdOrIdStr)
    );

    return {
      user: this.findById(userIdOrIdStr),
      // No plaintext password is returned or archived any more.
      previousPin: null,
      previousPasswordRecoverable: false,
      passwordHistory: history,
    };
  },

  changePassword(userIdOrIdStr, newPassword, logEntry) {
    return this.updatePassword(userIdOrIdStr, newPassword, logEntry);
  },

  resetDeviceSessionsForOrg(orgId, logEntry) {
    const orgInternalId = resolveOrgInternalId(orgId);
    if (!orgInternalId) return 0;
    const db = getDatabase();
    const rows = db.prepare("SELECT id, device_access_logs, session_version FROM users WHERE organization_id = ?").all(orgInternalId);
    const now = new Date().toISOString();

    const stmt = db.prepare(`
      UPDATE users SET
        active_session_key = NULL,
        session_version = session_version + 1,
        conflict_attempts_count = 0,
        device_access_logs = ?,
        updated_at = ?
      WHERE id = ?
    `);

    for (const row of rows) {
      const logs = JSON.parse(row.device_access_logs || "[]");
      if (logEntry) {
        logs.unshift(logEntry);
        if (logs.length > 50) logs.length = 50;
      }
      stmt.run(JSON.stringify(logs), now, row.id);
    }

    return rows.length;
  }
};

module.exports = userRepository;
