// Study reminder (step 3, native reinforcement for App Review 4.2).
//
// A single daily local notification at a user-chosen time, implemented
// with @capacitor/local-notifications. The preference (on/off + time)
// lives in localStorage; the actual scheduling only happens on a native
// build — on the web preview every call is a safe no-op and the settings
// UI reports that notifications are app-only. No server is involved and
// nothing about the schedule leaves the device.

import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";

const PREF_KEY = "cpp-b-reminder-v1";
const NOTIFICATION_ID = 1001;
const DEFAULT_TIME = "20:00";

export type ReminderPref = {
  enabled: boolean;
  // "HH:MM" in device-local time.
  time: string;
};

export function reminderSupported(): boolean {
  return Capacitor.isNativePlatform();
}

export function getReminderPref(): ReminderPref {
  try {
    const raw = window.localStorage.getItem(PREF_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ReminderPref>;
      return {
        enabled: parsed.enabled === true,
        time:
          typeof parsed.time === "string" && /^\d{2}:\d{2}$/.test(parsed.time)
            ? parsed.time
            : DEFAULT_TIME,
      };
    }
  } catch {
    // Storage unavailable or corrupt: fall through to defaults.
  }
  return { enabled: false, time: DEFAULT_TIME };
}

function saveReminderPref(pref: ReminderPref): void {
  try {
    window.localStorage.setItem(PREF_KEY, JSON.stringify(pref));
  } catch {
    // Storage unavailable: the in-memory flow still works this session.
  }
}

// Next occurrence of "HH:MM" strictly in the future, device-local time.
function nextOccurrence(time: string): Date {
  const [h, m] = time.split(":").map((v) => Number(v));
  const at = new Date();
  at.setHours(h, m, 0, 0);
  if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1);
  return at;
}

// Reconcile the OS-level schedule with the stored preference.
// Returns the resulting enabled state (false if permission was denied).
export async function syncReminderSchedule(): Promise<boolean> {
  const pref = getReminderPref();
  if (!reminderSupported()) return pref.enabled;

  try {
    // Always clear the previous schedule first so time changes and the
    // off state can never leave a stale notification behind.
    await LocalNotifications.cancel({
      notifications: [{ id: NOTIFICATION_ID }],
    });
    if (!pref.enabled) return false;

    let perm = await LocalNotifications.checkPermissions();
    if (perm.display === "prompt" || perm.display === "prompt-with-rationale") {
      perm = await LocalNotifications.requestPermissions();
    }
    if (perm.display !== "granted") {
      // Permission denied: keep the stored preference honest.
      saveReminderPref({ ...pref, enabled: false });
      return false;
    }

    await LocalNotifications.schedule({
      notifications: [
        {
          id: NOTIFICATION_ID,
          title: "CPP A級 問題集",
          body: "学習リマインダです。今日も少しだけ問題を解いて、知識を積み上げましょう。",
          schedule: { at: nextOccurrence(pref.time), every: "day" },
        },
      ],
    });
    return true;
  } catch {
    // Plugin unavailable in this runtime: treat as disabled.
    return false;
  }
}

export async function setReminderEnabled(enabled: boolean): Promise<boolean> {
  saveReminderPref({ ...getReminderPref(), enabled });
  return syncReminderSchedule();
}

export async function setReminderTime(time: string): Promise<boolean> {
  saveReminderPref({ ...getReminderPref(), time });
  return syncReminderSchedule();
}

// Called once at startup so the schedule survives app restarts and
// follows any preference change made outside this session.
export async function initReminder(): Promise<void> {
  if (getReminderPref().enabled) await syncReminderSchedule();
}
