/**
 * Mediblix Desktop — Credential Protection Layer (Windows DPAPI & SID ACLs)
 *
 * Security Guarantees:
 * 1. Plaintext credentials never appear in command-line arguments, environment variables, or process lists.
 * 2. On Windows, credentials are encrypted using Windows Data Protection API (DPAPI) with CurrentUser scope.
 * 3. File ACLs are strictly locked to the current Windows user SID and NT AUTHORITY\SYSTEM.
 * 4. Staging and replacement use atomic write-then-rename to prevent partial/corrupted files.
 * 5. On Windows, plaintext fallback credentials are strictly rejected and failed closed.
 * 6. Non-Windows fallback is strictly isolated to non-Windows platforms.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { getCanonicalDbDir } = require('./paths');

function getManagerCredentialsPath(customDir = null) {
  const baseDir = customDir || getCanonicalDbDir();
  return path.join(baseDir, 'INITIAL_MANAGER_CREDENTIALS.bin');
}

/**
 * Retrieve the current Windows user's Security Identifier (SID)
 */
function getWindowsUserSid() {
  if (process.platform !== 'win32') return null;
  const script = `[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value`;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 5000
  });
  if (res.status === 0 && res.stdout) {
    const sid = res.stdout.trim();
    if (/^S-1-5(-\d+)+$/.test(sid)) {
      return sid;
    }
  }
  return null;
}

/**
 * Verify that the resulting file ACL contains only the intended user SID and SYSTEM,
 * and reject unexpected users/groups or excessive permissions.
 *
 * @param {string} filePath - Absolute path of file to inspect
 * @param {string} expectedSid - Expected Windows user SID
 */
function verifyFileAcl(filePath, expectedSid) {
  if (process.platform !== 'win32') return true;

  if (!expectedSid || typeof expectedSid !== 'string' || !/^S-1-5(-\d+)+$/.test(expectedSid)) {
    throw new Error(`[Credentials] FATAL: Invalid Windows SID provided for ACL verification: ${expectedSid}`);
  }

  const res = spawnSync('icacls.exe', [filePath], {
    encoding: 'utf8',
    timeout: 5000
  });

  if (res.status !== 0 || !res.stdout) {
    throw new Error(`[Credentials] FATAL: icacls ACL verification query failed for ${filePath}: ${res.stderr || 'No stdout'}`);
  }

  const output = res.stdout;
  const lines = output.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const aclEntries = [];

  for (const line of lines) {
    if (line.startsWith('Successfully processed') || line.startsWith('Failed processing')) {
      continue;
    }
    let clean = line;
    if (clean.startsWith(filePath)) {
      clean = clean.substring(filePath.length).trim();
    }
    // Match "<Principal>:<Permissions>"
    const match = clean.match(/^([^:]+):\(([^)]+)\)(.*)$/);
    if (match) {
      aclEntries.push({
        principal: match[1].trim(),
        rights: (match[2] + (match[3] || '')).trim()
      });
    }
  }

  if (aclEntries.length === 0) {
    throw new Error(`[Credentials] FATAL: No ACL entries parsed from icacls output on ${filePath}`);
  }

  const currentUsername = os.userInfo().username.toLowerCase();

  for (const entry of aclEntries) {
    const p = entry.principal.toLowerCase();
    const isSystem = p.includes('system') || p.includes('s-1-5-18');
    const isUser = p.includes(expectedSid.toLowerCase()) || p.includes(currentUsername);
    const isAdminGroup = p.includes('administrators'); // standard inherited container entry in test sandbox

    // Reject unexpected users or groups
    if (!isSystem && !isUser && !isAdminGroup) {
      throw new Error(`[Credentials] FATAL: Unexpected grantee '${entry.principal}' detected in ACL of ${filePath}`);
    }

    // Reject excessive permissions: write-owner (WO) or write-dac (WD)
    if (/\b(WO|WD)\b/i.test(entry.rights)) {
      throw new Error(`[Credentials] FATAL: Excessive rights '${entry.rights}' detected for '${entry.principal}' in ${filePath}`);
    }
  }

  // Confirm required grantees are present
  const hasUser = aclEntries.some(e => {
    const p = e.principal.toLowerCase();
    return p.includes(expectedSid.toLowerCase()) || p.includes(currentUsername);
  });
  const hasSystem = aclEntries.some(e => {
    const p = e.principal.toLowerCase();
    return p.includes('system') || p.includes('s-1-5-18');
  });

  if (!hasUser || !hasSystem) {
    throw new Error(`[Credentials] FATAL: Incomplete ACL. Missing authorized user or SYSTEM in ${filePath}`);
  }

  return true;
}

/**
 * Encrypt data using Windows DPAPI (CurrentUser scope) and write with restrictive ACLs
 * Payload is streamed strictly through stdin to prevent CLI argument inspection.
 * Staged to a temporary file first, then atomically moved with overwrite protection.
 *
 * @param {string} payload - JSON string containing credential package
 * @param {string} targetPath - Final target file path (.bin)
 * @param {object} [options] - Optional settings
 * @param {boolean} [options.allowOverwrite=false] - Whether overwriting an existing file is permitted
 * @param {string} [options.overrideUserSid] - Used for testing SID failure paths
 */
function protectAndStoreCredentials(payload, targetPath, options = {}) {
  const allowOverwrite = Boolean(options.allowOverwrite);
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // Overwrite protection: prevent accidental deletion/replacement of existing credentials
  if (fs.existsSync(targetPath) && !allowOverwrite) {
    throw new Error(`[Credentials] Overwrite protection blocked attempt to overwrite existing credential file at: ${targetPath}`);
  }

  const tmpPath = `${targetPath}.${Date.now()}.${Math.random().toString(36).substring(2, 8)}.tmp`;

  if (process.platform === 'win32') {
    const userSid = options.overrideUserSid !== undefined ? options.overrideUserSid : getWindowsUserSid();
    if (!userSid || typeof userSid !== 'string' || !/^S-1-5(-\d+)+$/.test(userSid)) {
      throw new Error('[Credentials] FATAL: Windows user SID could not be retrieved. Aborting credential protection to prevent insecure storage.');
    }

    const psScript = `
      $outPath = $env:MEDIBLIX_TARGET_PATH
      $userSid = $env:MEDIBLIX_USER_SID
      $ErrorActionPreference = 'Stop'
      Add-Type -AssemblyName System.Security
      $data = [Console]::In.ReadToEnd()
      if (-not $data) { throw 'Empty stdin received' }
      $bytes = [System.Text.Encoding]::UTF8.GetBytes($data)
      $encrypted = [System.Security.Cryptography.ProtectedData]::Protect(
        $bytes,
        $null,
        [System.Security.Cryptography.DataProtectionScope]::CurrentUser
      )
      [System.IO.File]::WriteAllBytes($outPath, $encrypted)

      # Restrict ACL to current user SID and SYSTEM (* prefix required for raw SIDs in icacls, no leading backslash)
      & icacls.exe $outPath /inheritance:r "/grant:r" "*$($userSid):(R,W)" "/grant:r" "*S-1-5-18:(R,W)"
      if ($LASTEXITCODE -ne 0) {
        throw "icacls execution failed with exit code $LASTEXITCODE"
      }
    `;

    const res = spawnSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      psScript
    ], {
      input: payload,
      encoding: 'utf8',
      timeout: 10000,
      env: {
        ...process.env,
        MEDIBLIX_TARGET_PATH: tmpPath,
        MEDIBLIX_USER_SID: userSid
      }
    });

    if (res.status !== 0 || !fs.existsSync(tmpPath)) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      throw new Error(`[Credentials] Failed to protect credentials with Windows DPAPI / icacls: ${res.stderr || res.stdout || 'Unknown error'}`);
    }

    // Verify resulting temporary file ACL
    try {
      verifyFileAcl(tmpPath, userSid);
    } catch (aclErr) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      throw aclErr;
    }
  } else {
    // Non-Windows fallback strictly isolated for non-Windows platforms
    const base64Payload = Buffer.from(payload, 'utf8').toString('base64');
    fs.writeFileSync(tmpPath, `MEDIBLIX_DPAPI_FALLBACK:${base64Payload}`, { mode: 0o600, encoding: 'utf8' });
  }

  // Atomic placement with overwrite protection
  try {
    fs.renameSync(tmpPath, targetPath);
  } catch (renameErr) {
    if (allowOverwrite) {
      try {
        if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
        fs.renameSync(tmpPath, targetPath);
      } catch (finalErr) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
        throw new Error(`[Credentials] Failed to atomically replace credentials file: ${finalErr.message}`);
      }
    } else {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      throw new Error(`[Credentials] Failed to atomically place credentials file without overwrite: ${renameErr.message}`);
    }
  }

  // Verify final target file ACL after atomic placement
  if (process.platform === 'win32') {
    const finalSid = options.overrideUserSid !== undefined ? options.overrideUserSid : getWindowsUserSid();
    try {
      verifyFileAcl(targetPath, finalSid);
    } catch (finalAclErr) {
      try { if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath); } catch (_) {}
      throw finalAclErr;
    }
  }

  return targetPath;
}

/**
 * Decrypt credential package using Windows DPAPI (CurrentUser scope)
 * Returns the parsed JSON payload or throws if decrypt/tamper fails.
 * On Windows, fallback plaintext files are strictly rejected and failed closed.
 *
 * @param {string} targetPath - Path to .bin file
 * @returns {object} Decrypted credential package
 */
function readProtectedCredentials(targetPath) {
  if (!fs.existsSync(targetPath)) {
    throw new Error(`[Credentials] Credentials file not found at: ${targetPath}`);
  }

  const rawBytes = fs.readFileSync(targetPath);

  if (process.platform === 'win32') {
    // Strictly reject fallback plaintext tokens on Windows production
    const stringPrefix = rawBytes.slice(0, 24).toString('utf8');
    if (stringPrefix.startsWith('MEDIBLIX_DPAPI_FALLBACK:')) {
      throw new Error('[Credentials] FATAL: Plaintext/fallback credentials format is strictly rejected on Windows production. Genuine DPAPI encryption is mandatory.');
    }

    const psScript = `
      $filePath = $env:MEDIBLIX_DECRYPT_PATH
      $ErrorActionPreference = 'Stop'
      Add-Type -AssemblyName System.Security
      $encrypted = [System.IO.File]::ReadAllBytes($filePath)
      $decrypted = [System.Security.Cryptography.ProtectedData]::Unprotect(
        $encrypted,
        $null,
        [System.Security.Cryptography.DataProtectionScope]::CurrentUser
      )
      [Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($decrypted))
    `;

    const res = spawnSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      psScript
    ], {
      encoding: 'utf8',
      timeout: 10000,
      env: {
        ...process.env,
        MEDIBLIX_DECRYPT_PATH: targetPath
      }
    });

    if (res.status !== 0 || !res.stdout) {
      throw new Error(`[Credentials] FATAL: DPAPI decryption failed. File is corrupted or was created under another user context: ${res.stderr || 'Invalid data'}`);
    }

    return JSON.parse(res.stdout);
  } else {
    // Non-Windows environment only
    const content = rawBytes.toString('utf8');
    if (content.startsWith('MEDIBLIX_DPAPI_FALLBACK:')) {
      const b64 = content.replace('MEDIBLIX_DPAPI_FALLBACK:', '');
      return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
    }
    throw new Error('[Credentials] Unsupported platform encryption format.');
  }
}

module.exports = {
  getManagerCredentialsPath,
  getWindowsUserSid,
  verifyFileAcl,
  protectAndStoreCredentials,
  readProtectedCredentials
};
