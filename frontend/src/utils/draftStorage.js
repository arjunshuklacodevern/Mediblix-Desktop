/**
 * Account-scoped bill draft storage utilities.
 * Isolates saved drafts by authenticated organization ID and user ID
 * so drafts never leak across accounts or organizations on shared devices.
 */

export const DRAFT_STORAGE_PREFIX = "mediblix_bill_drafts";
export const LEGACY_SHARED_DRAFT_KEY = "Mediblix_drafts";
export const LEGACY_QUARANTINE_DRAFT_KEY = "mediblix_bill_drafts_legacy_unowned";

const isValidIdentifier = (value) => {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed !== "undefined" &&
    trimmed !== "null"
  );
};

/**
 * Extracts and validates the authenticated organization and user IDs
 * from the AuthContext user object. Returns null if either ID is missing.
 */
export const resolveDraftIdentity = (user) => {
  if (!user || typeof user !== "object") return null;

  const rawUserId = user._id != null ? String(user._id) : "";
  const rawOrgId =
    user.organization && typeof user.organization === "object"
      ? user.organization._id != null
        ? String(user.organization._id)
        : ""
      : typeof user.organization === "string"
      ? user.organization
      : "";

  if (!isValidIdentifier(rawUserId) || !isValidIdentifier(rawOrgId)) {
    return null;
  }

  return {
    organizationId: rawOrgId.trim(),
    userId: rawUserId.trim(),
  };
};

/**
 * Builds the scoped localStorage key for a validated identity.
 * Never falls back to a shared key.
 */
export const getDraftStorageKey = (identity) => {
  if (
    !identity ||
    !isValidIdentifier(identity.organizationId) ||
    !isValidIdentifier(identity.userId)
  ) {
    return null;
  }
  return `${DRAFT_STORAGE_PREFIX}:${identity.organizationId.trim()}:${identity.userId.trim()}`;
};

/**
 * Validates that an individual draft record belongs to the exact authenticated identity.
 */
export const isDraftOwnedBy = (draft, identity) => {
  if (!draft || typeof draft !== "object" || !identity) return false;
  return (
    isValidIdentifier(draft.organizationId) &&
    isValidIdentifier(draft.userId) &&
    draft.organizationId === identity.organizationId &&
    draft.userId === identity.userId
  );
};

const getDefaultStorage = () => {
  try {
    return typeof globalThis !== "undefined" && globalThis.localStorage
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
};

/**
 * Safely retires the legacy unowned shared key (`Mediblix_drafts`) without
 * silently discarding data or leaking it into any authenticated account.
 * Non-empty legacy payloads are quarantined under `LEGACY_QUARANTINE_DRAFT_KEY`
 * (never loaded by active accounts) and `LEGACY_SHARED_DRAFT_KEY` is removed.
 * Existing quarantined data is never overwritten, and unrelated keys are untouched.
 */
export const cleanupLegacySharedDrafts = (storage = getDefaultStorage()) => {
  if (!storage || typeof storage.removeItem !== "function") return;
  try {
    const raw = storage.getItem(LEGACY_SHARED_DRAFT_KEY);
    if (raw === null) return;

    const trimmed = typeof raw === "string" ? raw.trim() : "";
    const hasLegacyContent = trimmed.length > 0 && trimmed !== "[]";

    if (
      hasLegacyContent &&
      typeof storage.setItem === "function" &&
      storage.getItem(LEGACY_QUARANTINE_DRAFT_KEY) === null
    ) {
      storage.setItem(LEGACY_QUARANTINE_DRAFT_KEY, raw);
    }

    storage.removeItem(LEGACY_SHARED_DRAFT_KEY);
  } catch {
    // Ignore storage access errors
  }
};

/**
 * Loads drafts strictly for the given authenticated identity.
 * Filters out any record lacking matching ownership metadata.
 */
export const loadDraftsForIdentity = (identity, storage = getDefaultStorage()) => {
  const key = getDraftStorageKey(identity);
  if (!key || !storage) return [];

  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((draft) => isDraftOwnedBy(draft, identity));
  } catch {
    return [];
  }
};

/**
 * Saves or updates a draft under the authenticated identity's scoped key.
 */
export const saveDraftForIdentity = (
  identity,
  draftInput,
  storage = getDefaultStorage()
) => {
  const key = getDraftStorageKey(identity);
  if (!key || !storage) {
    return {
      ok: false,
      error: "Authenticated organization and user identity required to save drafts.",
      drafts: [],
    };
  }

  const existingOwned = loadDraftsForIdentity(identity, storage);
  const stampedDraft = {
    ...draftInput,
    organizationId: identity.organizationId,
    userId: identity.userId,
  };

  const updatedDrafts = existingOwned.filter((d) => d.id !== stampedDraft.id);
  updatedDrafts.unshift(stampedDraft);

  storage.setItem(key, JSON.stringify(updatedDrafts));
  return {
    ok: true,
    draft: stampedDraft,
    drafts: updatedDrafts,
  };
};

/**
 * Deletes a draft strictly from the authenticated identity's scoped storage.
 */
export const deleteDraftForIdentity = (
  identity,
  draftId,
  storage = getDefaultStorage()
) => {
  const key = getDraftStorageKey(identity);
  if (!key || !storage) {
    return { ok: false, drafts: [] };
  }

  const existingOwned = loadDraftsForIdentity(identity, storage);
  const updatedDrafts = existingOwned.filter((d) => d.id !== draftId);
  storage.setItem(key, JSON.stringify(updatedDrafts));
  return { ok: true, drafts: updatedDrafts };
};

/**
 * Clears all drafts for the specified authenticated identity only.
 */
export const clearDraftsForIdentity = (identity, storage = getDefaultStorage()) => {
  const key = getDraftStorageKey(identity);
  if (!key || !storage) return false;
  storage.removeItem(key);
  return true;
};
