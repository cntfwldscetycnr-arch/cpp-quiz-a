// Habit-building helpers (v1.1): study streak + daily goal.
//
// No new answer storage: every attempt already carries an ISO timestamp
// (localStore AttemptRecord.answeredAt), so per-day counts and the streak
// are derived from the existing attempt log on read. The only persisted
// value here is the daily-goal preference, kept in localStorage in the
// same style as reminder.ts.

// "YYYY-MM-DD" in device-local time (the user's day boundary).
export function localDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export type StudyDaySummary = {
  // Consecutive study days ending today — or yesterday, so the streak
  // still shows as alive in the morning before the first answer.
  streakDays: number;
  // Answers recorded today (device-local date).
  todayCount: number;
};

export function summarizeStudyDays(
  answeredAts: string[],
  now: Date = new Date(),
): StudyDaySummary {
  const counts = new Map<string, number>();
  for (const iso of answeredAts) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) continue;
    const key = localDateKey(d);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const todayCount = counts.get(localDateKey(now)) ?? 0;

  // Anchor the streak at today when today already has a study day,
  // otherwise at yesterday (a streak that ended yesterday is not broken
  // yet — it breaks only once a full day passes with no answers).
  const cursor = new Date(now);
  if (!counts.has(localDateKey(cursor))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  let streakDays = 0;
  while (counts.has(localDateKey(cursor))) {
    streakDays += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  return { streakDays, todayCount };
}

// Daily goal preference: one of a few fixed sizes, default 10.
const GOAL_KEY = "cpp-b-daily-goal-v1";

export const DAILY_GOAL_OPTIONS = [5, 10, 20] as const;
export const DEFAULT_DAILY_GOAL = 10;

export function getDailyGoal(): number {
  try {
    const raw = window.localStorage.getItem(GOAL_KEY);
    const n = raw === null ? NaN : Number(raw);
    if ((DAILY_GOAL_OPTIONS as readonly number[]).includes(n)) return n;
  } catch {
    // Storage unavailable or corrupt: fall through to the default.
  }
  return DEFAULT_DAILY_GOAL;
}

export function setDailyGoal(goal: number): void {
  if (!(DAILY_GOAL_OPTIONS as readonly number[]).includes(goal)) return;
  try {
    window.localStorage.setItem(GOAL_KEY, String(goal));
  } catch {
    // Storage unavailable: the in-session state still reflects the choice.
  }
}
