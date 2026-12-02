// RevenueCat purchase layer (step 2).
//
// Wraps @revenuecat/purchases-capacitor and owns the app's unlock state:
// - On a native build with a real API key (purchases-config.ts), the
//   source of truth is the RevenueCat entitlement: configure →
//   getCustomerInfo / customer-info listener → purchase / restore.
// - Everywhere else (web preview, or a native build before the keys are
//   issued) purchases are "unavailable" and the unlock state falls back
//   to an explicit developer override so the free/paid boundary can
//   still be exercised end to end. The override is inert as soon as real
//   purchases are available — a store build with keys set has no
//   self-unlock path.
//
// The latest known unlock state is mirrored to localStorage so the UI
// has a synchronous value at startup and keeps working offline
// (RevenueCat itself also caches customer info on device).

import { Capacitor } from "@capacitor/core";
import {
  Purchases,
  type CustomerInfo,
  type PurchasesPackage,
} from "@revenuecat/purchases-capacitor";
import { PURCHASES_CONFIG } from "./purchases-config";

const CACHE_KEY = "cpp-b-entitlement-cache-v1";
const DEV_OVERRIDE_KEY = "cpp-b-dev-unlock-v1";

export type PurchaseOutcome =
  | { status: "purchased"; unlocked: boolean }
  | { status: "cancelled" }
  | { status: "unavailable" }
  | { status: "error"; message: string };

export type RestoreOutcome =
  | { status: "restored"; unlocked: boolean }
  | { status: "unavailable" }
  | { status: "error"; message: string };

type UnlockListener = (unlocked: boolean) => void;
const listeners = new Set<UnlockListener>();

type PriceListener = (price: string | null) => void;
const priceListeners = new Set<PriceListener>();

let initialised = false;
let currentUnlocked = readCachedUnlock();
let currentPriceString: string | null = null;

function readCachedUnlock(): boolean {
  try {
    return window.localStorage.getItem(CACHE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeCachedUnlock(unlocked: boolean): void {
  try {
    if (unlocked) {
      window.localStorage.setItem(CACHE_KEY, "1");
    } else {
      window.localStorage.removeItem(CACHE_KEY);
    }
  } catch {
    // Storage unavailable: the in-memory value still drives this session.
  }
}

function readDevOverride(): boolean {
  try {
    return window.localStorage.getItem(DEV_OVERRIDE_KEY) === "1";
  } catch {
    return false;
  }
}

function applyUnlocked(unlocked: boolean): void {
  currentUnlocked = unlocked;
  writeCachedUnlock(unlocked);
  for (const listener of listeners) listener(unlocked);
}

function apiKeyForPlatform(): string {
  const platform = Capacitor.getPlatform();
  if (platform === "ios") return PURCHASES_CONFIG.revenueCatIosApiKey;
  if (platform === "android") return PURCHASES_CONFIG.revenueCatAndroidApiKey;
  return "";
}

// True only where a real purchase can actually happen: a native build
// with the platform's RevenueCat key configured.
export function isPurchasesAvailable(): boolean {
  return Capacitor.isNativePlatform() && apiKeyForPlatform().length > 0;
}

export function getCachedUnlock(): boolean {
  return currentUnlocked;
}

export function subscribeUnlock(listener: UnlockListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Localised price of the unlock product (e.g. "¥2,980"), read from the
// current offering. Null until the offering has been fetched — the UI
// must never show a placeholder price in the meantime.
export function getCachedPrice(): string | null {
  return currentPriceString;
}

export function subscribePrice(listener: PriceListener): () => void {
  priceListeners.add(listener);
  return () => {
    priceListeners.delete(listener);
  };
}

function applyPrice(price: string | null): void {
  if (price === currentPriceString) return;
  currentPriceString = price;
  for (const listener of priceListeners) listener(price);
}

async function refreshUnlockPrice(): Promise<void> {
  if (!isPurchasesAvailable()) return;
  try {
    const pkg = await findUnlockPackage();
    const raw = (pkg?.product as { priceString?: unknown } | undefined)
      ?.priceString;
    applyPrice(typeof raw === "string" && raw.length > 0 ? raw : null);
  } catch {
    // Keep the last known price; the purchase sheet shows the real
    // price regardless.
  }
}

function hasFullAccess(info: CustomerInfo): boolean {
  const active = info.entitlements?.active ?? {};
  return active[PURCHASES_CONFIG.entitlementId] !== undefined;
}

function errorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return "購入処理でエラーが発生しました。時間をおいて再度お試しください。";
}

function isUserCancelled(error: unknown): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    "userCancelled" in error &&
    (error as { userCancelled?: unknown }).userCancelled === true
  );
}

// One-time setup. Safe to call in any environment: on web / unconfigured
// builds it simply publishes the developer-override state.
export async function initPurchases(): Promise<void> {
  if (initialised) return;
  initialised = true;
  if (!isPurchasesAvailable()) {
    applyUnlocked(readDevOverride());
    return;
  }
  try {
    await Purchases.configure({ apiKey: apiKeyForPlatform() });
    await Purchases.addCustomerInfoUpdateListener((info) => {
      applyUnlocked(hasFullAccess(info));
    });
    const { customerInfo } = await Purchases.getCustomerInfo();
    applyUnlocked(hasFullAccess(customerInfo));
    await refreshUnlockPrice();
  } catch {
    // SDK setup failed (e.g. offline on first launch): keep the cached
    // state; a later purchase/restore attempt will surface errors then.
  }
}

// Re-reads the entitlement from RevenueCat (native, configured builds).
// In fallback mode it re-publishes the developer override.
export async function refreshUnlockState(): Promise<boolean> {
  if (!isPurchasesAvailable()) {
    applyUnlocked(readDevOverride());
    return currentUnlocked;
  }
  try {
    const { customerInfo } = await Purchases.getCustomerInfo();
    applyUnlocked(hasFullAccess(customerInfo));
    await refreshUnlockPrice();
  } catch {
    // Keep the last known state.
  }
  return currentUnlocked;
}

async function findUnlockPackage(): Promise<PurchasesPackage | null> {
  const offerings = await Purchases.getOfferings();
  const current = offerings.current;
  if (!current) return null;
  return (
    current.availablePackages.find(
      (p) => p.product.identifier === PURCHASES_CONFIG.productId,
    ) ??
    current.availablePackages[0] ??
    null
  );
}

// Runs the App Store purchase flow for the full-unlock product.
export async function purchaseFullAccess(): Promise<PurchaseOutcome> {
  if (!isPurchasesAvailable()) return { status: "unavailable" };
  try {
    const pkg = await findUnlockPackage();
    if (!pkg) {
      return {
        status: "error",
        message: "商品情報を取得できませんでした。時間をおいて再度お試しください。",
      };
    }
    const result = await Purchases.purchasePackage({ aPackage: pkg });
    const unlocked = hasFullAccess(result.customerInfo);
    applyUnlocked(unlocked);
    return { status: "purchased", unlocked };
  } catch (error) {
    if (isUserCancelled(error)) return { status: "cancelled" };
    return { status: "error", message: errorMessage(error) };
  }
}

// Restores previous purchases (App Store guideline requirement) and
// returns whether the full-access entitlement is active afterwards.
export async function restoreFullAccess(): Promise<RestoreOutcome> {
  if (!isPurchasesAvailable()) return { status: "unavailable" };
  try {
    const { customerInfo } = await Purchases.restorePurchases();
    const unlocked = hasFullAccess(customerInfo);
    applyUnlocked(unlocked);
    return { status: "restored", unlocked };
  } catch (error) {
    return { status: "error", message: errorMessage(error) };
  }
}

// Developer override for preview / pre-key builds. Only consulted while
// purchases are unavailable; the store build (keys set) never reads it.
export function setDevUnlockOverride(unlocked: boolean): void {
  try {
    if (unlocked) {
      window.localStorage.setItem(DEV_OVERRIDE_KEY, "1");
    } else {
      window.localStorage.removeItem(DEV_OVERRIDE_KEY);
    }
  } catch {
    // ignore storage failures; the override is a dev aid only
  }
  if (!isPurchasesAvailable()) {
    applyUnlocked(unlocked);
  }
}
