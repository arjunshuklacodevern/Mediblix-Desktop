import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  LEGACY_SHARED_DRAFT_KEY,
  LEGACY_QUARANTINE_DRAFT_KEY,
  resolveDraftIdentity,
  getDraftStorageKey,
  isDraftOwnedBy,
  cleanupLegacySharedDrafts,
  loadDraftsForIdentity,
  saveDraftForIdentity,
  deleteDraftForIdentity,
  clearDraftsForIdentity,
} from "../src/utils/draftStorage.js";

/**
 * Isolated in-memory localStorage mock for deterministic testing.
 */
const createMockStorage = () => {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, val) => store.set(key, String(val)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
    keys: () => Array.from(store.keys()),
  };
};

describe("Bug 25: Account-Scoped Bill Draft Isolation", () => {
  let storage;

  const accountA = {
    _id: "user_alpha_1",
    organization: { _id: "org_pharmacy_1", name: "Alpha Pharmacy" },
    role: "org_admin",
  };

  const accountB = {
    _id: "user_beta_2",
    organization: { _id: "org_pharmacy_2", name: "Beta Pharmacy" },
    role: "org_admin",
  };

  const colleagueInOrg1 = {
    _id: "user_staff_3",
    organization: { _id: "org_pharmacy_1", name: "Alpha Pharmacy" },
    role: "staff",
  };

  const accountAInOrg2 = {
    _id: "user_alpha_1",
    organization: { _id: "org_pharmacy_2", name: "Beta Pharmacy" },
    role: "org_admin",
  };

  const makeDraft = (invoiceNumber, customerName, itemName) => ({
    id: invoiceNumber,
    invoiceNumber,
    customer: { _id: `cust_${invoiceNumber}`, name: customerName, mobile: "9876543210" },
    cart: [{ _id: `prod_${invoiceNumber}`, name: itemName, quantity: 2, price: 50 }],
    discount: 5,
    paymentMethod: "Cash",
    createdAt: "2026-12-03T12:00:00.000Z",
  });

  beforeEach(() => {
    storage = createMockStorage();
  });

  it("1. Account A saves a draft and Account A can load it", () => {
    const idA = resolveDraftIdentity(accountA);
    const draft = makeDraft("INV-1001", "Ramesh Kumar", "Calpol 650");

    const saved = saveDraftForIdentity(idA, draft, storage);
    assert.equal(saved.ok, true);
    assert.equal(saved.drafts.length, 1);
    assert.equal(saved.draft.organizationId, "org_pharmacy_1");
    assert.equal(saved.draft.userId, "user_alpha_1");

    const loaded = loadDraftsForIdentity(idA, storage);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].invoiceNumber, "INV-1001");
    assert.equal(loaded[0].customer.name, "Ramesh Kumar");
  });

  it("2. Account B logs into the same device and cannot load Account A's draft", () => {
    const idA = resolveDraftIdentity(accountA);
    const idB = resolveDraftIdentity(accountB);

    saveDraftForIdentity(idA, makeDraft("INV-1001", "Ramesh Kumar", "Calpol 650"), storage);

    const loadedByB = loadDraftsForIdentity(idB, storage);
    assert.equal(loadedByB.length, 0);
    assert.equal(isDraftOwnedBy(loadDraftsForIdentity(idA, storage)[0], idB), false);
  });

  it("3. Account A logs back in and Account A's own draft is still available", () => {
    const idA = resolveDraftIdentity(accountA);
    const idB = resolveDraftIdentity(accountB);

    saveDraftForIdentity(idA, makeDraft("INV-1001", "Ramesh Kumar", "Calpol 650"), storage);
    saveDraftForIdentity(idB, makeDraft("INV-2001", "Sita Devi", "Dolo 650"), storage);

    // Simulate logout (null user) then Account A logs back in
    assert.deepEqual(loadDraftsForIdentity(resolveDraftIdentity(null), storage), []);

    const reloadedA = loadDraftsForIdentity(idA, storage);
    assert.equal(reloadedA.length, 1);
    assert.equal(reloadedA[0].invoiceNumber, "INV-1001");
  });

  it("4. Two users in the same organization cannot see each other's drafts", () => {
    const idA = resolveDraftIdentity(accountA);
    const idColleague = resolveDraftIdentity(colleagueInOrg1);

    saveDraftForIdentity(idA, makeDraft("INV-1001", "Patient One", "Azithromycin"), storage);

    const colleagueDrafts = loadDraftsForIdentity(idColleague, storage);
    assert.equal(colleagueDrafts.length, 0);
  });

  it("5. Same user switching between two organizations cannot see drafts from previous organization", () => {
    const idOrg1 = resolveDraftIdentity(accountA);
    const idOrg2 = resolveDraftIdentity(accountAInOrg2);

    saveDraftForIdentity(idOrg1, makeDraft("INV-ORG1", "Org1 Patient", "Amoxicillin"), storage);

    const org2Drafts = loadDraftsForIdentity(idOrg2, storage);
    assert.equal(org2Drafts.length, 0);
  });

  it("6. Updating a draft affects only its rightful owner", () => {
    const idA = resolveDraftIdentity(accountA);
    const idB = resolveDraftIdentity(accountB);

    saveDraftForIdentity(idA, makeDraft("INV-SHARED-NUM", "Customer A", "Med A"), storage);
    saveDraftForIdentity(idB, makeDraft("INV-SHARED-NUM", "Customer B", "Med B"), storage);

    // Account A updates INV-SHARED-NUM
    saveDraftForIdentity(idA, makeDraft("INV-SHARED-NUM", "Customer A Updated", "Med A2"), storage);

    const draftsA = loadDraftsForIdentity(idA, storage);
    const draftsB = loadDraftsForIdentity(idB, storage);

    assert.equal(draftsA[0].customer.name, "Customer A Updated");
    assert.equal(draftsB[0].customer.name, "Customer B");
  });

  it("7. Deleting a draft affects only its rightful owner", () => {
    const idA = resolveDraftIdentity(accountA);
    const idB = resolveDraftIdentity(accountB);

    saveDraftForIdentity(idA, makeDraft("INV-DEL-1", "Customer A", "Med A"), storage);
    saveDraftForIdentity(idB, makeDraft("INV-DEL-1", "Customer B", "Med B"), storage);

    const delRes = deleteDraftForIdentity(idA, "INV-DEL-1", storage);
    assert.equal(delRes.ok, true);
    assert.equal(delRes.drafts.length, 0);

    // Account B's draft with same invoice number remains intact
    const draftsB = loadDraftsForIdentity(idB, storage);
    assert.equal(draftsB.length, 1);
    assert.equal(draftsB[0].customer.name, "Customer B");
  });

  it("8. Logging out clears/blocks access to previous account's draft state without deleting persisted owner drafts", () => {
    const idA = resolveDraftIdentity(accountA);
    saveDraftForIdentity(idA, makeDraft("INV-PERSIST", "Customer A", "Med A"), storage);

    // Simulated logged-out state
    const loggedOutIdentity = resolveDraftIdentity(null);
    assert.equal(loggedOutIdentity, null);
    assert.deepEqual(loadDraftsForIdentity(loggedOutIdentity, storage), []);

    // Owner's persisted draft remains safe for next login
    assert.equal(loadDraftsForIdentity(idA, storage).length, 1);
  });

  it("9. Missing user ID or organization ID never falls back to shared storage", () => {
    const missingCases = [
      null,
      undefined,
      {},
      { _id: "user_1", organization: null },
      { _id: "user_1", organization: { _id: "" } },
      { _id: "user_1", organization: { _id: "undefined" } },
      { _id: "", organization: { _id: "org_1" } },
      { _id: "null", organization: { _id: "org_1" } },
    ];

    for (const invalidUser of missingCases) {
      const identity = resolveDraftIdentity(invalidUser);
      assert.equal(identity, null);
      assert.equal(getDraftStorageKey(identity), null);

      const saveRes = saveDraftForIdentity(identity, makeDraft("INV-X", "X", "Y"), storage);
      assert.equal(saveRes.ok, false);
      assert.equal(storage.keys().length, 0);
    }
  });

  it("10. Legacy unowned drafts are quarantined (never exposed or lost) and unrelated keys are preserved", () => {
    const legacyPayload = JSON.stringify([makeDraft("INV-LEGACY", "Legacy Customer", "Legacy Med")]);
    storage.setItem(LEGACY_SHARED_DRAFT_KEY, legacyPayload);
    storage.setItem("mediblix_device_id", "dev_keep_me");
    storage.setItem("unrelated_setting", "dark");

    const idA = resolveDraftIdentity(accountA);

    // Loading drafts for Account A must never expose legacy shared drafts
    assert.equal(loadDraftsForIdentity(idA, storage).length, 0);

    // Cleanup retires active shared key while preserving legacy payload in quarantine
    cleanupLegacySharedDrafts(storage);
    assert.equal(storage.getItem(LEGACY_SHARED_DRAFT_KEY), null);
    assert.equal(storage.getItem(LEGACY_QUARANTINE_DRAFT_KEY), legacyPayload);
    assert.equal(loadDraftsForIdentity(idA, storage).length, 0);
    assert.equal(storage.getItem("mediblix_device_id"), "dev_keep_me");
    assert.equal(storage.getItem("unrelated_setting"), "dark");

    // Subsequent cleanup must not overwrite existing quarantined payload
    storage.setItem(LEGACY_SHARED_DRAFT_KEY, JSON.stringify([makeDraft("INV-LEGACY-2", "Other", "Med")]));
    cleanupLegacySharedDrafts(storage);
    assert.equal(storage.getItem(LEGACY_SHARED_DRAFT_KEY), null);
    assert.equal(storage.getItem(LEGACY_QUARANTINE_DRAFT_KEY), legacyPayload);
  });

  it("11. Auth loading/session restoration and tampered records never expose foreign drafts", () => {
    const idA = resolveDraftIdentity(accountA);
    const idB = resolveDraftIdentity(accountB);
    const keyB = getDraftStorageKey(idB);

    // Simulate tampered/unowned draft injected into Account B's storage bucket
    storage.setItem(
      keyB,
      JSON.stringify([
        makeDraft("INV-UNOWNED", "No Owner", "Med"),
        { ...makeDraft("INV-FOREIGN", "Foreign", "Med"), organizationId: idA.organizationId, userId: idA.userId },
        { ...makeDraft("INV-VALID-B", "Valid B", "Med"), organizationId: idB.organizationId, userId: idB.userId },
      ])
    );

    // While authLoading is true, Billing resolves draftIdentity as null -> []
    const authLoading = true;
    const identityDuringRestore = !authLoading ? resolveDraftIdentity(accountB) : null;
    assert.deepEqual(loadDraftsForIdentity(identityDuringRestore, storage), []);

    // Once resolved, only drafts passing strict ownership validation are returned
    const loadedB = loadDraftsForIdentity(idB, storage);
    assert.equal(loadedB.length, 1);
    assert.equal(loadedB[0].invoiceNumber, "INV-VALID-B");

    // clearDraftsForIdentity removes only Account B's key
    clearDraftsForIdentity(idB, storage);
    assert.equal(loadDraftsForIdentity(idB, storage).length, 0);
  });
});
