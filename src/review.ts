import { Capacitor } from "@capacitor/core";

// Keep in sync with MARKETING_VERSION in the iOS project.
export const APP_VERSION = "1.1";

// App Store "write a review" page for this app (App ID 6841482345).
export const REVIEW_URL =
  "https://apps.apple.com/jp/app/id6841482345?action=write-review";

const STORAGE_KEY = "cpp.reviewPrompt.v1";
const MIN_INTERVAL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days between attempts

type ReviewPromptState = {
  version: string;
  lastAt: number;
  count: number;
};

function loadState(): ReviewPromptState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ReviewPromptState>;
      return {
        version: typeof parsed.version === "string" ? parsed.version : "",
        lastAt: typeof parsed.lastAt === "number" ? parsed.lastAt : 0,
        count: typeof parsed.count === "number" ? parsed.count : 0,
      };
    }
  } catch {
    // storage unavailable: fall through to the default state
  }
  return { version: "", lastAt: 0, count: 0 };
}

function saveState(state: ReviewPromptState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // best-effort only
  }
}

/**
 * Ask iOS to show the standard review prompt after a satisfying moment
 * (a finished diagnostic or mock exam). Deliberately conservative:
 * at most once per app version and at most once every 90 days from our
 * side; Apple additionally caps how often the dialog actually appears.
 * The attempt is recorded before requesting, because iOS may silently
 * not show the dialog and we must not nag on every completion.
 */
export async function maybeRequestReview(
  trigger: "diagnostic" | "mock",
): Promise<void> {
  void trigger;
  try {
    if (!Capacitor.isNativePlatform()) return;
    const state = loadState();
    if (state.version === APP_VERSION) return;
    if (state.lastAt > 0 && Date.now() - state.lastAt < MIN_INTERVAL_MS) return;
    saveState({ version: APP_VERSION, lastAt: Date.now(), count: state.count + 1 });
    const { AppReview } = await import("@capawesome/capacitor-app-review");
    await AppReview.requestReview();
  } catch {
    // The review prompt is best-effort; never let it break studying.
  }
}
