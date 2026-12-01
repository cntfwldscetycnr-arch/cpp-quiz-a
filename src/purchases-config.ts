// Purchase configuration placeholders (step 2).
//
// The real values are issued once the user's own accounts exist:
// - RevenueCat API keys come from the RevenueCat dashboard (Project →
//   API keys), one per platform. They are public "SDK keys" (not secret
//   keys), but they still live in this single file so they can be swapped
//   per build without touching the purchase logic.
// - The product / entitlement identifiers must match what is registered
//   in App Store Connect and the RevenueCat dashboard exactly.
//
// Until the iOS key below is filled in, the app treats purchases as
// "unavailable" and falls back to the developer unlock used in preview
// builds (see purchases.ts). Nothing in the store build can self-unlock
// once a real key is set, because availability is keyed off this file.

export const PURCHASES_CONFIG = {
  // RevenueCat public API key for the iOS app (starts with "appl_").
  // TODO(A級): not issued yet. The A-grade app needs its own RevenueCat
  // project/app entry; fill in the A-grade iOS key here once issued.
  // While empty, purchases stay "unavailable" and the app uses the
  // preview fallback (see purchases.ts) — the purchase button never
  // errors, it just cannot complete a real purchase.
  revenueCatIosApiKey: "",
  // RevenueCat public API key for a future Android app (starts with "goog_").
  revenueCatAndroidApiKey: "",
  // RevenueCat entitlement identifier that grants full access.
  entitlementId: "full_access",
  // App Store Connect product identifier of the non-consumable IAP that
  // unlocks everything (also registered in RevenueCat as the product
  // attached to the entitlement above).
  productId: "jp.cppquiz.cppa.full_unlock",
} as const;
