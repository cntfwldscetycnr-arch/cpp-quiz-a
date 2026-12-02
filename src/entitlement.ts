// Unlock (entitlement) state for the freemium design — step 2.
//
// The state itself lives in purchases.ts: on a native build with a real
// RevenueCat key it mirrors the "full access" entitlement (purchase,
// restore and customer-info updates included); in preview / pre-key
// builds it falls back to a developer override so the free/paid boundary
// can still be exercised. This module is the only door the rest of the
// app uses — nothing else reads the storage keys or the SDK directly.

import {
  getCachedPrice,
  getCachedUnlock,
  initPurchases,
  isPurchasesAvailable,
  purchaseFullAccess,
  refreshUnlockState,
  restoreFullAccess,
  setDevUnlockOverride,
  subscribePrice,
  subscribeUnlock,
  type PurchaseOutcome,
  type RestoreOutcome,
} from "./purchases";

export type { PurchaseOutcome, RestoreOutcome };

// Synchronous snapshot for first render / gating decisions. Updated
// asynchronously by initEntitlement() and by purchase / restore calls.
export function isUnlocked(): boolean {
  return getCachedUnlock();
}

// One-time startup hook: configures RevenueCat where available and
// publishes the current entitlement. Returns an unsubscribe function.
export function initEntitlement(onChange: (unlocked: boolean) => void): () => void {
  const unsubscribe = subscribeUnlock(onChange);
  void initPurchases().then(() => {
    void refreshUnlockState();
  });
  return unsubscribe;
}

// True when a real App Store purchase can run on this build/device.
export function purchasesAvailable(): boolean {
  return isPurchasesAvailable();
}

// Localised price of the unlock product (e.g. "¥2,980"), or null until
// the offering has been fetched. The UI shows the price only when this
// returns a value — never a placeholder.
export function getUnlockPrice(): string | null {
  return getCachedPrice();
}

export function subscribeUnlockPrice(
  listener: (price: string | null) => void,
): () => void {
  return subscribePrice(listener);
}

// Purchase flow for the full-unlock IAP. In preview / pre-key builds the
// outcome is "unavailable" and the caller may fall back to the developer
// override (setUnlockedDev) so the flow stays exercisable.
export async function purchaseUnlock(): Promise<PurchaseOutcome> {
  return purchaseFullAccess();
}

// "購入を復元する" — restores previous purchases and reports whether
// the full-access entitlement is active afterwards.
export async function restoreUnlock(): Promise<RestoreOutcome> {
  return restoreFullAccess();
}

// Developer override for preview / pre-key builds only. purchases.ts
// ignores it as soon as real purchases are available, so a store build
// has no self-unlock path.
export function setUnlockedDev(unlocked: boolean): void {
  setDevUnlockOverride(unlocked);
}

// Free-tier limits (SPEC-options.md「フリーミアム設計」).
// Chapter / format practice: only the first N questions of each pool.
export const FREE_POOL_QUESTION_LIMIT = 5;
