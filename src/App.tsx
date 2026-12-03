import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
  FREE_POOL_QUESTION_LIMIT,
  getUnlockPrice,
  initEntitlement,
  isUnlocked,
  purchaseUnlock,
  purchasesAvailable,
  restoreUnlock,
  setUnlockedDev,
  subscribeUnlockPrice,
} from "./entitlement";
import {
  buildFeedback,
  mergeRunStats,
  type Feedback,
  type RunAnswerInput,
} from "./feedback";
import { APP_VERSION, REVIEW_URL, maybeRequestReview } from "./review";
import { SAMPLE_QUESTIONS } from "./sampleQuestions";
import {
  getReminderPref,
  initReminder,
  reminderSupported,
  setReminderEnabled,
  setReminderTime,
} from "./reminder";
import {
  DAILY_GOAL_OPTIONS,
  getDailyGoal,
  setDailyGoal,
} from "./studyHabit";

type Home = ApiResponse<typeof api, "getHome">;
// Lightweight progress row (no choices / explanation) used by the tab screens.
type ProgressRow = Home["questions"][number];
// Full question body, fetched only when a session starts.
type Question = ApiResponse<typeof api, "getSessionQuestions">["questions"][number];

const CHOICE_LABELS = ["ア", "イ", "ウ", "エ"];

// Display order for the chapter list on the home screen.
const CHAPTER_ORDER = [
  "ch1",
  "ch2",
  "ch3",
  "ch4",
  "ch5",
  "ch6",
  "ch7",
  "ch8",
  "ch9",
  "ch10",
  "ch11",
  "mgmt",
  "sample",
];

type ChapterStat = {
  chapter: string;
  chapterName: string;
  totalQuestions: number;
  answeredQuestions: number;
  attempts: number;
  correctCount: number;
  accuracy: number | null;
};

// Soft per-chapter colors (Study-Sapuri-like pastels) used for the chapter
// cards' progress bars and badges, so each chapter is recognisable at a
// glance. Keyed by the chapter keys in CHAPTER_ORDER.
const CHAPTER_COLORS: Record<string, string> = {
  ch1: "#00A0E9",
  ch2: "#00B8A9",
  ch3: "#FF8A00",
  ch4: "#F06292",
  ch5: "#7E6BE0",
  ch6: "#00A854",
  ch7: "#00B8D9",
  ch8: "#E57373",
  ch9: "#AB47BC",
  ch10: "#FFA726",
  ch11: "#5C6BC0",
  mgmt: "#26A69A",
  sample: "#A1887F",
};

function chapterColor(chapter: string): string {
  return CHAPTER_COLORS[chapter] ?? "#00A0E9";
}

// Bar color for accuracy charts on the stats tab: green at 80%+, the app
// accent blue for 50–79%, and orange below 50% (needs work).
function accuracyBarColor(accuracy: number | null): string {
  if (accuracy === null) return "var(--surface-alt)";
  if (accuracy >= 80) return "var(--good)";
  if (accuracy >= 50) return "var(--accent)";
  return "var(--signal)";
}

function buildChapterStats(rows: ProgressRow[]): ChapterStat[] {
  const map = new Map<string, ChapterStat>();
  for (const q of rows) {
    const c = map.get(q.chapter) ?? {
      chapter: q.chapter,
      chapterName: q.chapterName,
      totalQuestions: 0,
      answeredQuestions: 0,
      attempts: 0,
      correctCount: 0,
      accuracy: null,
    };
    c.totalQuestions += 1;
    if (q.attempts > 0) c.answeredQuestions += 1;
    c.attempts += q.attempts;
    c.correctCount += q.correctCount;
    map.set(q.chapter, c);
  }
  const stats = [...map.values()];
  for (const c of stats) {
    c.accuracy = c.attempts > 0 ? Math.round((c.correctCount / c.attempts) * 100) : null;
  }
  const orderOf = (chapter: string) => {
    const i = CHAPTER_ORDER.indexOf(chapter);
    return i === -1 ? CHAPTER_ORDER.length : i;
  };
  return stats.sort((a, b) => orderOf(a.chapter) - orderOf(b.chapter));
}

type SessionMode =
  | "chapter-practice"
  | "format-practice"
  | "review"
  | "mock"
  | "random"
  | "flagged"
  | "diagnostic";

// A-grade bank: every question is a scenario-based applied question
// (応用形式). There is only one format, so the B-grade app's format
// machinery (format quotas, the 形式で解く section, per-format stats)
// does not exist in this build; draws are plain random samples from the
// whole bank or from the fixed diagnostic pool below.

// Total size of the bundled production bank (863 chapter questions +
// 240 management-guide questions).
// In the static build the bank ships with the app, so this is informational.
const PRODUCTION_QUESTION_TOTAL = 1171;

// 実力診断 (free-tier entry point of the freemium funnel): a 20-question
// set drawn at random from the whole range. No time limit; answers are
// graded on the spot like practice mode, and the result screen shows the
// rule-based feedback panel.
// The draw pool is NOT the whole bank (see buildDiagnosticPool below):
// retakes are unlimited, so drawing from all 1,103 questions would let a
// free user study most of the bank, explanations included, via retakes.
const DIAGNOSTIC_QUESTION_COUNT = 20;
// The stats tab shows its standing feedback panel once at least this
// many answers have been recorded (enough material to judge from).
const STATS_FEEDBACK_MIN_ATTEMPTS = 10;
// Fixed diagnostic pool: stride-sample about this many questions across
// the whole bank (bank order runs chapter by chapter, so a stride sample
// stays spread over all chapters and topics). The pool totals ~100
// questions (~9% of the bank), which caps how much a free user can ever
// see through diagnostic retakes while keeping each run representative.
const DIAGNOSTIC_POOL_SIZE = 100;

function buildDiagnosticPool<T>(rows: T[]): T[] {
  if (rows.length <= DIAGNOSTIC_POOL_SIZE) return [...rows];
  const stride = Math.ceil(rows.length / DIAGNOSTIC_POOL_SIZE);
  const pool: T[] = [];
  for (let i = 0; i < rows.length; i += stride) pool.push(rows[i]);
  return pool;
}

// Mock exam (本番モード（模試）).
// Official A-grade format (JMA, verified 2026-12-01 from
// https://edu.jma.or.jp/cpp/etc): 40 questions / 90 minutes total
// (survey time included), pass line 550 of 800 scaled points.
const MOCK_QUESTION_COUNT = 40;
const MOCK_TIME_LIMIT_SEC = 90 * 60;
// Display-only yardstick: the official pass line is a scaled score
// (550/800 ≈ 69%), so the app shows a raw 70% correct rate as a guide.
const MOCK_PASS_YARDSTICK_PCT = 70;

type Session = {
  mode: SessionMode;
  // Chapter key for chapter-practice sessions, else null.
  chapter: string | null;
  // Format name for format-practice sessions, else null.
  format: string | null;
  // Heading shown on the quiz and result screens (e.g. the chapter name).
  title: string;
  queue: Question[];
  index: number;
  picked: number | null;
  results: boolean[];
  finished: boolean;
  // Mock mode only: the user's chosen index per question (null = unanswered).
  // Answers are recorded only when the mock exam is submitted; an aborted
  // run records nothing.
  answers: (number | null)[];
  // Mock mode only: epoch ms when the run started (drives the countdown).
  startedAt: number;
  // Mock mode only: seconds used, set when the run is submitted.
  elapsedSec: number;
  // Mock mode only: true when the run was auto-submitted at time-up.
  timedOut: boolean;
  // Answer time per queue position (ms from the question becoming current
  // to the answer being fixed). Mock mode: time to first selection, kept
  // even if the selection is later changed. null = not answered (yet).
  responseTimes: (number | null)[];
  // Epoch ms when the current question became current (timing origin).
  questionShownAt: number;
};

function formatClock(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return `${m}:${String(rest).padStart(2, "0")}`;
}

function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return m > 0 ? `${m}分${rest}秒` : `${rest}秒`;
}

function shuffled<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const a = arr[i];
    const b = arr[j];
    if (a !== undefined && b !== undefined) {
      arr[i] = b;
      arr[j] = a;
    }
  }
  return arr;
}

function pct(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.round((part / whole) * 100);
}

function ScoreRing({ value, total }: { value: number; total: number }) {
  const ratio = total > 0 ? value / total : 0;
  const r = 52;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative h-32 w-32" role="img" aria-label={`正解 ${value} / ${total}`}>
      <svg viewBox="0 0 120 120" className="h-32 w-32 -rotate-90">
        <circle cx="60" cy="60" r={r} fill="none" stroke="var(--surface-alt)" strokeWidth="10" />
        <circle
          cx="60"
          cy="60"
          r={r}
          fill="none"
          stroke="var(--signal)"
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - ratio)}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-3xl font-bold text-[var(--text)]">
          {value}
          <span className="text-base font-semibold text-[var(--dim)]"> / {total}</span>
        </span>
        <span className="text-xs text-[var(--dim)]">{pct(value, total)}%</span>
      </div>
    </div>
  );
}

type MockTrendPoint = {
  scorePct: number;
  takenAt: string;
};

function formatMonthDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

// NJMAT DATA-screen style average card: the mean mock-exam score as one
// big number over a soft wave whose height follows the score itself.
function MockAverageScoreCard({
  average,
  note,
}: {
  average: number;
  note: string | null;
}) {
  const top = 92 - (average / 100) * 52; // wave crest height in a 120-tall viewBox
  const backWave = `M0 ${top + 8} C 45 ${top - 2} 95 ${top + 18} 160 ${top + 8} C 225 ${top - 2} 275 ${top + 16} 320 ${top + 4} L320 120 L0 120 Z`;
  const frontWave = `M0 ${top + 20} C 55 ${top + 28} 105 ${top + 10} 170 ${top + 20} C 235 ${top + 30} 280 ${top + 12} 320 ${top + 22} L320 120 L0 120 Z`;
  return (
    <section
      className="relative mt-4 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] px-4 pb-16 pt-4 shadow-[0_2px_8px_rgba(30,80,120,0.07)]"
      aria-label={`模試の平均スコア ${average}%`}
    >
      <h2 className="text-sm font-bold text-[var(--dim)]">模試の平均スコア</h2>
      <p className="mt-1 text-[var(--text)]">
        <span className="text-5xl font-bold">{average}</span>
        <span className="ml-1 text-xl font-bold text-[var(--dim)]">%</span>
      </p>
      {note && <p className="mt-1 text-xs text-[var(--dim)]">{note}</p>}
      <svg
        className="pointer-events-none absolute bottom-0 left-0 h-20 w-full"
        viewBox="0 0 320 120"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path d={backWave} fill="var(--accent)" opacity="0.1" />
        <path d={frontWave} fill="var(--accent)" opacity="0.18" />
      </svg>
    </section>
  );
}

// Line chart of mock-exam scores (oldest first), NJMAT DATA-screen style:
// dots on an accent line, a dashed yardstick at the 70% pass guide, and
// sparse M/D date labels under the points.
function MockScoreTrendChart({ points }: { points: MockTrendPoint[] }) {
  const W = 320;
  const H = 176;
  const padL = 26;
  const padR = 10;
  const padT = 12;
  const padB = 24;
  const iw = W - padL - padR;
  const ih = H - padT - padB;
  const x = (i: number) =>
    padL + (points.length <= 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const y = (v: number) => padT + (1 - v / 100) * ih;
  const yardY = y(MOCK_PASS_YARDSTICK_PCT);
  const labelStep = Math.max(1, Math.ceil(points.length / 5));
  const summary = points
    .map((p) => `${formatMonthDay(p.takenAt)} ${p.scorePct}%`)
    .join("、");
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="mt-2 w-full"
      role="img"
      aria-label={`模試のスコア推移: ${summary}`}
    >
      {[0, 50, 100].map((v) => (
        <g key={v}>
          <line
            x1={padL}
            x2={W - padR}
            y1={y(v)}
            y2={y(v)}
            stroke="var(--border)"
            strokeWidth="1"
          />
          <text
            x={padL - 4}
            y={y(v) + 3}
            textAnchor="end"
            fontSize="9"
            fill="var(--dim)"
          >
            {v}
          </text>
        </g>
      ))}
      <line
        x1={padL}
        x2={W - padR}
        y1={yardY}
        y2={yardY}
        stroke="var(--signal)"
        strokeWidth="1.5"
        strokeDasharray="5 4"
      />
      <text
        x={W - padR}
        y={yardY - 5}
        textAnchor="end"
        fontSize="9"
        fontWeight="bold"
        fill="var(--signal)"
      >
        目安{MOCK_PASS_YARDSTICK_PCT}%
      </text>
      {points.length >= 2 && (
        <polyline
          points={points.map((p, i) => `${x(i)},${y(p.scorePct)}`).join(" ")}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
      {points.map((p, i) => (
        <g key={`${p.takenAt}-${i}`}>
          <circle
            cx={x(i)}
            cy={y(p.scorePct)}
            r={i === points.length - 1 ? 4.5 : 3.2}
            fill={i === points.length - 1 ? "var(--signal)" : "var(--accent)"}
            stroke="#ffffff"
            strokeWidth="1.5"
          />
          {(i % labelStep === 0 || i === points.length - 1) && (
            <text
              x={x(i)}
              y={H - 8}
              textAnchor="middle"
              fontSize="9"
              fill="var(--dim)"
            >
              {formatMonthDay(p.takenAt)}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

// Rule-based feedback panel (see feedback.ts). Shown on the diagnostic and
// mock result screens: where you stand, what to do next, what can wait.
function FeedbackPanel({ feedback }: { feedback: Feedback }) {
  return (
    <section
      className="mt-5 rounded-[var(--radius)] bg-[var(--surface)] p-4"
      aria-label="学習フィードバック"
    >
      <h2 className="text-base font-bold text-[var(--text)]">フィードバック</h2>
      <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">
        {feedback.headline}
      </p>
      <h3 className="mt-4 text-sm font-bold text-[var(--text)]">次にやるべきこと</h3>
      <ul className="mt-1.5 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-[var(--text)]">
        {feedback.doNext.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      {feedback.canWait.length > 0 && (
        <>
          <h3 className="mt-4 text-sm font-bold text-[var(--text)]">
            今はやらなくていいこと
          </h3>
          <ul className="mt-1.5 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-[var(--text)]">
            {feedback.canWait.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </>
      )}
      <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
        このフィードバックは、あなたの正答率と回答時間をもとに自動で集計した結果です。{MOCK_PASS_YARDSTICK_PCT}
        %はこのアプリでの目安であり、公式の合格ラインではありません。
      </p>
    </section>
  );
}

function HomeIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V21h14V9.5" />
    </svg>
  );
}

function ChartIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M4 20V10" />
      <path d="M10 20V4" />
      <path d="M16 20v-8" />
      <path d="M22 20H2" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function FlameIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
    </svg>
  );
}

function FlagIcon({ filled }: { filled?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 21V4" />
      <path d="M4 4h13l-2.5 4L17 12H4" />
    </svg>
  );
}

function ShuffleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 3h5v5" />
      <path d="M4 20 21 3" />
      <path d="M21 16v5h-5" />
      <path d="m15 15 6 6" />
      <path d="M4 4l5 5" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function BookIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4a2 2 0 0 0-2-2H6.5A2.5 2.5 0 0 0 4 4.5z" />
      <path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5" />
    </svg>
  );
}

function FlagButton({
  flagged,
  onToggle,
  topic,
}: {
  flagged: boolean;
  onToggle: () => void;
  topic: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={flagged}
      aria-label={
        flagged
          ? `${topic}のチェックを外す`
          : `${topic}をチェックする（迷った問題リストに入れる）`
      }
      className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold ${
        flagged
          ? "bg-[var(--signal)] text-[var(--signal-text)]"
          : "bg-[var(--surface-alt)] text-[var(--dim)]"
      }`}
    >
      <FlagIcon filled={flagged} />
      {flagged ? "チェック済み" : "チェック"}
    </button>
  );
}

// Daily study-reminder settings (reminder.ts / local notifications).
// On the web preview the toggle is shown but scheduling is app-only.
function ReminderSettings() {
  const supported = reminderSupported();
  const [pref, setPref] = useState(() => getReminderPref());
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);

  const applyEnabled = async (enabled: boolean) => {
    setBusy(true);
    const result = await setReminderEnabled(enabled);
    setPref(getReminderPref());
    setDenied(enabled && supported && !result);
    setBusy(false);
  };

  const applyTime = async (time: string) => {
    if (!time) return;
    setBusy(true);
    await setReminderTime(time);
    setPref(getReminderPref());
    setBusy(false);
  };

  return (
    <div className="mt-8 rounded-[var(--radius)] bg-[var(--surface)] p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold text-[var(--text)]">学習リマインダ</p>
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            毎日決まった時刻に、学習を促す通知を出します。
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={pref.enabled}
          disabled={busy}
          onClick={() => void applyEnabled(!pref.enabled)}
          className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-45 ${
            pref.enabled ? "bg-[var(--accent)]" : "bg-[var(--surface-alt)]"
          }`}
        >
          <span
            className={`absolute top-0.5 h-6 w-6 rounded-full bg-white transition-all ${
              pref.enabled ? "left-[1.375rem]" : "left-0.5"
            }`}
          />
        </button>
      </div>
      {pref.enabled && (
        <div className="mt-3 flex items-center gap-3">
          <label
            htmlFor="reminder-time"
            className="text-sm font-semibold text-[var(--text)]"
          >
            通知時刻
          </label>
          <input
            id="reminder-time"
            type="time"
            value={pref.time}
            disabled={busy}
            onChange={(e) => void applyTime(e.target.value)}
            className="rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2 text-sm text-[var(--text)]"
          />
        </div>
      )}
      {!supported && (
        <p className="mt-2 text-xs text-[var(--dim)]">
          ※ 通知はアプリ版でのみ動作します（このプレビューでは設定の保存のみ行われます）。
        </p>
      )}
      {denied && (
        <p className="mt-2 text-xs text-[var(--bad)]">
          通知の許可が得られなかったため、リマインダをオフにしました。端末の設定から通知を許可してください。
        </p>
      )}
    </div>
  );
}

function ResultMark({ lastResult }: { lastResult: ProgressRow["lastResult"] }) {
  return (
    <span
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
        lastResult === "correct"
          ? "bg-[var(--good-bg)] text-[var(--good)]"
          : lastResult === "wrong"
            ? "bg-[var(--bad-bg)] text-[var(--bad)]"
            : "bg-[var(--surface-alt)] text-[var(--dim)]"
      }`}
      aria-hidden="true"
    >
      {lastResult === "correct" ? "○" : lastResult === "wrong" ? "×" : "・"}
    </span>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"home" | "flagged" | "stats">("home");
  const [session, setSession] = useState<Session | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [openReview, setOpenReview] = useState<number | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  // Freemium unlock state (entitlement.ts → purchases.ts / RevenueCat)
  // and the feedback generated for the latest finished diagnostic / mock
  // run, shown on the result screen.
  const [unlocked, setUnlocked] = useState(() => isUnlocked());
  // Daily goal (v1.1 habit features): persisted by studyHabit.ts; the
  // streak / today's count themselves come from the home response.
  const [dailyGoal, setDailyGoalState] = useState(() => getDailyGoal());
  const applyDailyGoal = (goal: number) => {
    setDailyGoal(goal);
    setDailyGoalState(getDailyGoal());
  };
  const [purchaseBusy, setPurchaseBusy] = useState(false);
  // Localised unlock price from the store offering ("¥2,980"); null
  // until fetched, in which case the button shows no price at all.
  const [unlockPrice, setUnlockPrice] = useState<string | null>(() =>
    getUnlockPrice(),
  );
  useEffect(() => subscribeUnlockPrice((p) => setUnlockPrice(p)), []);
  const [purchaseNote, setPurchaseNote] = useState<string | null>(null);
  const [sessionFeedback, setSessionFeedback] = useState<Feedback | null>(null);

  // Publishes the current entitlement at startup (RevenueCat customer
  // info on store builds; the developer override in preview builds) and
  // keeps `unlocked` in sync with later purchase / restore updates.
  useEffect(() => initEntitlement((u) => setUnlocked(u)), []);
  // Re-arms the daily study reminder (if the user enabled it) so the
  // OS-level schedule survives app restarts.
  useEffect(() => {
    void initReminder();
  }, []);
  // Mock exam UI state: abort confirmation, submit confirmation, and a
  // 1-second ticker that drives the countdown display.
  const [confirmAbortMock, setConfirmAbortMock] = useState(false);
  const [confirmSubmitMock, setConfirmSubmitMock] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const mockSubmittedRef = useRef(false);
  // In-session flag state, seeded from the server copy and kept in sync
  // locally so toggling mid-session updates the visible button at once.
  const [flagState, setFlagState] = useState<Record<string, boolean>>({});
  const seedTried = useRef(false);
  const importTried = useRef(false);
  // Mode + chapter/format of the session whose questions are being fetched.
  const pendingStart = useRef<{
    mode: SessionMode;
    chapter: string | null;
    format: string | null;
  } | null>(null);

  const home = useQuery({ queryKey: ["home"], queryFn: () => api.getHome({}) });
  const history = useQuery({
    queryKey: ["history"],
    queryFn: () => api.recentAttempts({ limit: 5 }),
    enabled: tab === "stats",
  });

  // Static build: the question bank is bundled, so the prototype's
  // seed/import calls are no-ops kept only for interface compatibility.
  const seed = useMutation({
    mutationFn: () => api.seedQuestions({ questions: SAMPLE_QUESTIONS }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["home"] }),
  });

  const importProduction = useMutation({
    mutationFn: () => api.importProductionQuestions({}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["home"] }),
  });

  useEffect(() => {
    if (home.data && home.data.totalQuestions === 0 && !seedTried.current) {
      seedTried.current = true;
      seed.mutate();
    }
  }, [home.data, seed]);

  const data = home.data;
  const questions = data?.questions ?? [];
  const productionCount = questions.filter((q) => q.chapter !== "sample").length;

  // Once the sample set exists but the production bank is not fully imported
  // yet (first run, or a bank update such as the BF series), import it. The
  // action is insert-only, so this is a no-op once all rows are present.
  useEffect(() => {
    if (
      data &&
      data.totalQuestions > 0 &&
      productionCount < PRODUCTION_QUESTION_TOTAL &&
      !importTried.current
    ) {
      importTried.current = true;
      importProduction.mutate();
    }
  }, [data, productionCount, importProduction]);

  const record = useMutation({
    mutationFn: (args: {
      questionId: string;
      chosenIndex: number;
      responseMs?: number | null;
      mode?: string;
    }) => api.recordAnswer(args),
  });

  const recordMock = useMutation({
    mutationFn: (args: {
      answers: { questionId: string; chosenIndex: number; responseMs?: number | null }[];
      totalQuestions: number;
      elapsedSec: number;
    }) => api.recordMockExam(args),
  });

  const recordDiagnostic = useMutation({
    mutationFn: (args: {
      answers: {
        questionId: string;
        chosenIndex: number | null;
        correct: boolean;
        responseMs: number | null;
      }[];
      totalQuestions: number;
    }) => api.recordDiagnostic(args),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["home"] }),
  });

  const setFlag = useMutation({
    mutationFn: (args: { questionId: string; flagged: boolean }) =>
      api.setFlag(args),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["home"] }),
  });

  function isFlagged(q: { id: string; flagged: boolean }): boolean {
    return flagState[q.id] ?? q.flagged;
  }

  function toggleFlag(q: { id: string; flagged: boolean }) {
    const nextFlag = !isFlagged(q);
    setFlagState((prev) => ({ ...prev, [q.id]: nextFlag }));
    setFlag.mutate({ questionId: q.id, flagged: nextFlag });
  }

  const reset = useMutation({
    mutationFn: () => api.resetProgress({}),
    onSuccess: () => {
      setConfirmReset(false);
      setFlagState({});
      queryClient.invalidateQueries({ queryKey: ["home"] });
      queryClient.invalidateQueries({ queryKey: ["history"] });
    },
  });

  const wrongQuestions = questions.filter((q) => q.lastResult === "wrong");
  const flaggedQuestions = questions.filter((q) => isFlagged(q));
  const topicStats = data?.topicStats ?? [];
  const chapterStats = buildChapterStats(questions);
  const productionRows = questions.filter((q) => q.chapter !== "sample");
  const productionAnswered = productionRows.filter((q) => q.attempts > 0).length;
  const accuracy =
    data && data.totalAttempts > 0 ? pct(data.totalCorrect, data.totalAttempts) : null;

  // Stats tab surfaces only the weakest knowledge points (the full
  // per-topic list ran to hundreds of rows); topicStats itself still
  // feeds the feedback generator below.
  const weakestTopics = topicStats
    .filter((t) => t.attempts > 0 && t.accuracy !== null)
    .sort(
      (a, b) =>
        (a.accuracy ?? 0) - (b.accuracy ?? 0) || b.attempts - a.attempts,
    )
    .slice(0, 5);

  // Standing feedback on the stats tab: generated from the cumulative
  // stats (which already include every finished run), once enough
  // answers exist to judge from.
  const statsFeedback =
    data && data.totalAttempts >= STATS_FEEDBACK_MIN_ATTEMPTS
      ? buildFeedback({
          context: data.mockExamCount > 0 ? "mock" : "diagnostic",
          totalQuestions: data.totalAttempts,
          correctCount: data.totalCorrect,
          chapters: chapterStats,
          topics: topicStats,
        })
      : null;

  // Mock-exam figures for the NJMAT-like graphs at the top of the stats
  // tab. mockExamHistory arrives newest-first and holds the latest 20
  // runs; the trend chart wants them oldest-first.
  const mockHistory = data?.mockExamHistory ?? [];
  const mockTrendPoints: MockTrendPoint[] = [...mockHistory]
    .reverse()
    .map((h) => ({
      scorePct: pct(h.correctCount, h.totalQuestions),
      takenAt: h.takenAt,
    }));
  const mockAverageScore =
    mockTrendPoints.length > 0
      ? Math.round(
          mockTrendPoints.reduce((sum, p) => sum + p.scorePct, 0) /
            mockTrendPoints.length,
        )
      : null;
  const mockAverageElapsedSec =
    mockHistory.length > 0
      ? Math.round(
          mockHistory.reduce((sum, h) => sum + h.elapsedSec, 0) /
            mockHistory.length,
        )
      : null;
  const latestMock = mockTrendPoints[mockTrendPoints.length - 1] ?? null;

  // --- Purchase / restore (entitlement.ts → RevenueCat) ---
  // On store builds these run the real App Store flow. In preview /
  // pre-key builds the outcome is "unavailable" and the purchase button
  // falls back to the developer override so the boundary stays testable.

  async function handlePurchase() {
    if (purchaseBusy) return;
    setPurchaseBusy(true);
    setPurchaseNote(null);
    try {
      const outcome = await purchaseUnlock();
      if (outcome.status === "purchased") {
        setUnlocked(outcome.unlocked);
        if (!outcome.unlocked) {
          setPurchaseNote(
            "購入は完了しましたが、解放状態を確認できませんでした。「購入を復元する」をお試しください。",
          );
        }
      } else if (outcome.status === "cancelled") {
        setPurchaseNote("購入はキャンセルされました。");
      } else if (outcome.status === "error") {
        setPurchaseNote(outcome.message);
      } else {
        setUnlockedDev(true);
        setUnlocked(true);
      }
    } finally {
      setPurchaseBusy(false);
    }
  }

  async function handleRestore() {
    if (purchaseBusy) return;
    setPurchaseBusy(true);
    setPurchaseNote(null);
    try {
      const outcome = await restoreUnlock();
      if (outcome.status === "restored") {
        setUnlocked(outcome.unlocked);
        setPurchaseNote(
          outcome.unlocked
            ? "購入を復元しました。全問・全モードが解放されています。"
            : "復元できる購入が見つかりませんでした。",
        );
      } else if (outcome.status === "error") {
        setPurchaseNote(outcome.message);
      } else {
        setPurchaseNote(
          "この環境では購入の復元は利用できません。ストア版では有効になります。",
        );
      }
    } finally {
      setPurchaseBusy(false);
    }
  }

  function handleDevReset() {
    setUnlockedDev(false);
    setUnlocked(false);
    setPurchaseNote(null);
  }

  // Builds the feedback for a finished diagnostic / mock run with the
  // run itself folded into the cumulative stats (feedback.ts), so the
  // result screen reflects what the user has just done. `questions` here
  // is the pre-run snapshot (the home query has not refetched yet).
  function feedbackForRun(args: {
    context: "diagnostic" | "mock";
    totalQuestions: number;
    correctCount: number;
    run: RunAnswerInput[];
    unansweredCount?: number;
    elapsedSec?: number;
    timedOut?: boolean;
  }): Feedback {
    const merged = mergeRunStats({
      chapters: chapterStats,
      topics: topicStats,
      run: args.run,
    });
    return buildFeedback({
      context: args.context,
      totalQuestions: args.totalQuestions,
      correctCount: args.correctCount,
      chapters: merged.chapters,
      topics: merged.topics,
      unansweredCount: args.unansweredCount ?? 0,
      elapsedSec: args.elapsedSec,
      timeLimitSec: args.context === "mock" ? MOCK_TIME_LIMIT_SEC : undefined,
      timedOut: args.timedOut ?? false,
    });
  }

  function runAnswersFor(
    queue: Question[],
    outcomes: { correct: boolean; responseMs: number | null; answered: boolean }[],
  ): RunAnswerInput[] {
    const attemptsBefore = new Map(questions.map((q) => [q.id, q.attempts]));
    return queue.flatMap((q, i) => {
      const outcome = outcomes[i];
      if (!outcome || !outcome.answered) return [];
      return [
        {
          chapter: q.chapter,
          chapterName: q.chapterName,
          topic: q.topic,
          correct: outcome.correct,
          responseMs: outcome.responseMs,
          firstAttemptOnQuestion: (attemptsBefore.get(q.id) ?? 0) === 0,
        },
      ];
    });
  }

  function openSession(
    mode: SessionMode,
    queue: Question[],
    chapter: string | null,
    format: string | null = null,
  ) {
    if (queue.length === 0) return;
    const chapterName = chapter
      ? (chapterStats.find((c) => c.chapter === chapter)?.chapterName ?? null)
      : null;
    const title =
      mode === "mock"
        ? "本番モード（模試）"
        : mode === "diagnostic"
          ? "実力診断"
          : mode === "chapter-practice"
            ? (chapterName ?? "演習")
            : mode === "format-practice"
              ? (format ?? "形式別演習")
              : mode === "random"
                ? "ランダム10題テスト"
                : mode === "review"
                  ? "間違えた問題の復習"
                  : "チェックした問題";
    setOpenReview(null);
    setSessionFeedback(null);
    setConfirmAbortMock(false);
    setConfirmSubmitMock(false);
    mockSubmittedRef.current = false;
    // Seed the in-session flag view from the queue's current server state.
    setFlagState((prev) => {
      const nextState = { ...prev };
      for (const q of queue) {
        if (nextState[q.id] === undefined) nextState[q.id] = q.flagged;
      }
      return nextState;
    });
    setSession({
      mode,
      chapter,
      format,
      title,
      queue,
      index: 0,
      picked: null,
      results: [],
      finished: false,
      answers: queue.map(() => null),
      startedAt: mode === "mock" ? Date.now() : 0,
      elapsedSec: 0,
      timedOut: false,
      responseTimes: queue.map(() => null),
      questionShownAt: Date.now(),
    });
  }

  const startFetch = useMutation({
    mutationFn: (ids: string[]) => api.getSessionQuestions({ ids }),
    onSuccess: (res) => {
      const pending = pendingStart.current;
      pendingStart.current = null;
      if (pending) {
        openSession(pending.mode, res.questions, pending.chapter, pending.format);
      }
    },
    onError: () => {
      pendingStart.current = null;
      setStartError("問題の読み込みに失敗しました。通信環境を確認して、もう一度お試しください。");
    },
  });

  function startSession(
    mode: SessionMode,
    opts?: { chapter?: string; format?: string; source?: Question[] },
  ) {
    setStartError(null);
    if (opts?.source) {
      openSession(mode, opts.source, opts.chapter ?? null, opts.format ?? null);
      return;
    }
    let ids: string[];
    if (mode === "review") {
      ids = wrongQuestions.map((q) => q.id);
    } else if (mode === "flagged") {
      ids = flaggedQuestions.map((q) => q.id);
    } else if (mode === "random") {
      // Full-bank modes are part of the paid unlock.
      if (!unlocked) return;
      ids = shuffled(productionRows)
        .slice(0, 10)
        .map((q) => q.id);
    } else if (mode === "diagnostic") {
      // Free entry point: random draw from the fixed diagnostic pool
      // (buildDiagnosticPool), not the whole bank.
      const pool = buildDiagnosticPool(productionRows);
      ids = shuffled(pool)
        .slice(0, DIAGNOSTIC_QUESTION_COUNT)
        .map((q) => q.id);
    } else if (mode === "mock") {
      if (!unlocked) return;
      // Random draw from the whole production bank (samples excluded).
      // Question count follows the official A-grade format (40).
      ids = shuffled(productionRows)
        .slice(0, MOCK_QUESTION_COUNT)
        .map((q) => q.id);
    } else if (mode === "format-practice") {
      // Unreachable in the A-grade build (single format; the 形式で解く
      // section is not rendered). Kept so the SessionMode union and the
      // session plumbing stay identical to the B-grade codebase.
      ids = productionRows.filter((q) => q.format === opts?.format).map((q) => q.id);
      if (!unlocked) ids = ids.slice(0, FREE_POOL_QUESTION_LIMIT);
    } else {
      // chapter-practice: the chapter's questions in bank order.
      // Free tier: only the first few questions of the pool.
      ids = questions.filter((q) => q.chapter === opts?.chapter).map((q) => q.id);
      if (!unlocked) ids = ids.slice(0, FREE_POOL_QUESTION_LIMIT);
    }
    if (ids.length === 0) return;
    pendingStart.current = {
      mode,
      chapter: opts?.chapter ?? null,
      format: opts?.format ?? null,
    };
    startFetch.mutate(ids);
  }

  function retrySession() {
    if (!session) return;
    // A random test, a mock exam or a diagnostic re-draws; other modes
    // replay the same queue.
    if (session.mode === "random") {
      startSession("random");
    } else if (session.mode === "mock") {
      startSession("mock");
    } else if (session.mode === "diagnostic") {
      startSession("diagnostic");
    } else {
      startSession(session.mode, {
        chapter: session.chapter ?? undefined,
        format: session.format ?? undefined,
        source: session.queue,
      });
    }
  }

  function pickMock(choiceIndex: number) {
    if (!session || session.mode !== "mock") return;
    const answers = session.answers.map((a, i) => (i === session.index ? choiceIndex : a));
    // Answer time is fixed at the first selection for this question;
    // later changes do not rewrite it.
    const responseTimes = session.responseTimes.map((t, i) =>
      i === session.index && t === null ? Date.now() - session.questionShownAt : t,
    );
    setSession({ ...session, answers, responseTimes });
  }

  function goMock(index: number) {
    if (!session || session.mode !== "mock") return;
    const clamped = Math.max(0, Math.min(index, session.queue.length - 1));
    setSession({ ...session, index: clamped, questionShownAt: Date.now() });
  }

  function submitMock(timedOut: boolean) {
    if (!session || session.mode !== "mock" || session.finished) return;
    if (mockSubmittedRef.current) return;
    mockSubmittedRef.current = true;
    const elapsedSec = timedOut
      ? MOCK_TIME_LIMIT_SEC
      : Math.min(
          MOCK_TIME_LIMIT_SEC,
          Math.max(0, Math.floor((Date.now() - session.startedAt) / 1000)),
        );
    const results = session.queue.map((q, i) => session.answers[i] === q.correctIndex);
    const answers = session.queue.flatMap((q, i) => {
      const chosen = session.answers[i];
      return chosen !== null && chosen !== undefined
        ? [{ questionId: q.id, chosenIndex: chosen, responseMs: session.responseTimes[i] ?? null }]
        : [];
    });
    recordMock.mutate({
      answers,
      totalQuestions: session.queue.length,
      elapsedSec,
    });
    setSessionFeedback(
      feedbackForRun({
        context: "mock",
        totalQuestions: session.queue.length,
        correctCount: results.filter(Boolean).length,
        run: runAnswersFor(
          session.queue,
          session.queue.map((q, i) => ({
            correct: results[i] ?? false,
            responseMs: session.responseTimes[i] ?? null,
            answered: session.answers[i] !== null && session.answers[i] !== undefined,
          })),
        ),
        unansweredCount: session.queue.length - answers.length,
        elapsedSec,
        timedOut,
      }),
    );
    setConfirmSubmitMock(false);
    setSession({ ...session, results, finished: true, elapsedSec, timedOut });
    queryClient.invalidateQueries({ queryKey: ["home"] });
    void maybeRequestReview("mock");
  }

  function requestSubmitMock() {
    if (!session || session.mode !== "mock") return;
    const unanswered = session.answers.filter((a) => a === null).length;
    if (unanswered > 0) {
      setConfirmSubmitMock(true);
    } else {
      submitMock(false);
    }
  }

  function abortMock() {
    // Discarding the run: nothing was ever sent to the server, so dropping
    // the local session is the whole operation.
    setConfirmAbortMock(false);
    setSession(null);
    queryClient.invalidateQueries({ queryKey: ["home"] });
  }

  // Countdown ticker for an in-progress mock exam; at zero the run is
  // auto-submitted with whatever answers exist at that moment.
  const mockInProgress =
    session !== null && session.mode === "mock" && !session.finished;
  const mockRemainingSec = mockInProgress
    ? Math.max(
        0,
        MOCK_TIME_LIMIT_SEC - Math.floor((nowMs - session.startedAt) / 1000),
      )
    : 0;
  useEffect(() => {
    if (!mockInProgress) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [mockInProgress]);
  useEffect(() => {
    if (mockInProgress && mockRemainingSec <= 0) {
      submitMock(true);
    }
    // submitMock reads the current session; the guard ref keeps it one-shot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mockInProgress, mockRemainingSec]);

  function pick(q: Question, choiceIndex: number) {
    if (!session || session.picked !== null) return;
    const correct = choiceIndex === q.correctIndex;
    const responseMs = Date.now() - session.questionShownAt;
    const responseTimes = session.responseTimes.map((t, i) =>
      i === session.index ? responseMs : t,
    );
    // Diagnostic answers are also kept in the session answers array so the
    // finished run can be stored (recordDiagnostic) with its detail.
    const answers = session.answers.map((a, i) =>
      i === session.index ? choiceIndex : a,
    );
    setSession({
      ...session,
      picked: choiceIndex,
      results: [...session.results, correct],
      responseTimes,
      answers,
    });
    record.mutate({
      questionId: q.id,
      chosenIndex: choiceIndex,
      responseMs,
      mode: session.mode,
    });
  }

  function next() {
    if (!session) return;
    if (session.index + 1 >= session.queue.length) {
      if (session.mode === "diagnostic") {
        // Persist the run and generate its feedback from the cumulative
        // stats plus this run's per-question detail.
        recordDiagnostic.mutate({
          answers: session.queue.map((q, i) => ({
            questionId: q.id,
            chosenIndex: session.answers[i] ?? null,
            correct: session.results[i] ?? false,
            responseMs: session.responseTimes[i] ?? null,
          })),
          totalQuestions: session.queue.length,
        });
        setSessionFeedback(
          feedbackForRun({
            context: "diagnostic",
            totalQuestions: session.queue.length,
            correctCount: session.results.filter(Boolean).length,
            run: runAnswersFor(
              session.queue,
              session.queue.map((q, i) => ({
                correct: session.results[i] ?? false,
                responseMs: session.responseTimes[i] ?? null,
                answered: session.answers[i] !== null && session.answers[i] !== undefined,
              })),
            ),
          }),
        );
      }
      if (session.mode === "diagnostic") {
        void maybeRequestReview("diagnostic");
      }
      setSession({ ...session, finished: true, questionShownAt: Date.now() });
      queryClient.invalidateQueries({ queryKey: ["home"] });
    } else {
      setSession({
        ...session,
        index: session.index + 1,
        picked: null,
        questionShownAt: Date.now(),
      });
    }
  }

  function closeSession() {
    setSession(null);
    queryClient.invalidateQueries({ queryKey: ["home"] });
  }

  const starting = startFetch.isPending;
  const importing =
    importProduction.isPending ||
    (data !== undefined &&
      data.totalQuestions > 0 &&
      productionCount < PRODUCTION_QUESTION_TOTAL &&
      !importProduction.isError);

  // ---------- Quiz / result screens (full-screen, no tab bar) ----------
  if (session) {
    if (session.finished) {
      const score = session.results.filter(Boolean).length;
      return (
        <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col bg-[var(--bg)] px-5 pb-10 pt-safe">
          <h1 className="mt-6 text-center text-xl font-bold text-[var(--text)]">
            {session.title}の結果
          </h1>
          <div className="mt-6 flex justify-center">
            <ScoreRing value={score} total={session.queue.length} />
          </div>
          {session.mode === "mock" ? (
            <div className="mt-5 rounded-[var(--radius)] bg-[var(--surface)] p-4">
              <dl className="grid grid-cols-3 gap-3 text-center">
                <div>
                  <dt className="text-xs text-[var(--dim)]">正解数</dt>
                  <dd className="mt-1 text-xl font-bold text-[var(--text)]">
                    {score}
                    <span className="text-sm font-semibold text-[var(--dim)]">
                      {" "}
                      / {session.queue.length}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--dim)]">正答率</dt>
                  <dd className="mt-1 text-xl font-bold text-[var(--text)]">
                    {pct(score, session.queue.length)}
                    <span className="text-sm font-semibold text-[var(--dim)]">%</span>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--dim)]">所要時間</dt>
                  <dd className="mt-1 text-xl font-bold text-[var(--text)]">
                    {formatDuration(session.elapsedSec)}
                  </dd>
                </div>
              </dl>
              {session.timedOut && (
                <p className="mt-3 text-center text-sm font-semibold text-[var(--bad)]">
                  制限時間（87分）になったため、自動提出されました。
                </p>
              )}
              <p
                className={`mt-3 text-center text-sm font-bold ${
                  pct(score, session.queue.length) >= MOCK_PASS_YARDSTICK_PCT
                    ? "text-[var(--good)]"
                    : "text-[var(--bad)]"
                }`}
              >
                {pct(score, session.queue.length) >= MOCK_PASS_YARDSTICK_PCT
                  ? `目安ライン（${MOCK_PASS_YARDSTICK_PCT}%）を上回りました`
                  : `目安ライン（${MOCK_PASS_YARDSTICK_PCT}%）まであと ${Math.ceil((session.queue.length * MOCK_PASS_YARDSTICK_PCT) / 100) - score} 問`}
              </p>
              <p className="mt-2 text-center text-xs leading-relaxed text-[var(--dim)]">
                合格ラインは公式には公表されていません。{MOCK_PASS_YARDSTICK_PCT}
                %はこのアプリでの目安であり、公式の基準ではありません。
              </p>
              <p className="mt-2 text-center text-xs text-[var(--dim)]">
                問題をタップすると、正解と解説を確認できます。
              </p>
            </div>
          ) : (
            <>
              <p className="mt-4 text-center text-sm text-[var(--dim)]">
                {score === session.queue.length
                  ? "全問正解です。この調子で次の章にも進めます。"
                  : score >= session.queue.length * 0.7
                    ? "よくできました。間違えた問題は復習モードで潰しておきましょう。"
                    : "解説を読み直して、復習モードでもう一度挑戦しましょう。"}
              </p>
            </>
          )}
          {(session.mode === "mock" || session.mode === "diagnostic") &&
            sessionFeedback && <FeedbackPanel feedback={sessionFeedback} />}
          {session.mode === "diagnostic" && !unlocked && (
            <div className="mt-5 rounded-[var(--radius)] border-2 border-[#FFC93C] bg-[#FFF8E1] p-4">
              <p className="text-sm font-bold text-[var(--text)]">
                全{PRODUCTION_QUESTION_TOTAL}問と本番モード（模試）を解放する
              </p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                章別の全問題と、{MOCK_QUESTION_COUNT}問の模試が使えるようになります（買い切り）。
              </p>
              <button
                type="button"
                onClick={handlePurchase}
                disabled={purchaseBusy}
                className="mt-3 w-full rounded-full bg-[var(--signal)] px-4 py-3 text-base font-bold text-[var(--signal-text)] shadow-[0_4px_12px_rgba(255,138,0,0.4)] disabled:opacity-60"
              >
                {purchaseBusy
                  ? "処理中…"
                  : unlockPrice
                    ? `全問解放する（${unlockPrice}）`
                    : "全問解放する"}
              </button>
              <button
                type="button"
                onClick={handleRestore}
                disabled={purchaseBusy}
                className="mt-2 w-full rounded-[var(--radius)] bg-white/70 px-4 py-2.5 text-sm font-semibold text-[var(--text)] disabled:opacity-60"
              >
                購入を復元する
              </button>
              {purchaseNote && (
                <p className="mt-2 text-center text-xs leading-relaxed text-[var(--dim)]">
                  {purchaseNote}
                </p>
              )}
              <p className="mt-2 text-center text-xs text-[var(--dim)]">
                {purchasesAvailable()
                  ? "買い切りのアプリ内課金です。一度購入すれば、同じストアアカウントで復元できます。"
                  : "※ プレビュー環境のため、購入ボタンで解放状態の確認ができます。ストア版ではアプリ内課金で解放されます。"}
              </p>
            </div>
          )}
          <ul className="mt-6 space-y-2">
            {session.queue.map((q, i) => {
              const ok = session.results[i] ?? false;
              const mark = (
                <span
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                    ok
                      ? "bg-[var(--good-bg)] text-[var(--good)]"
                      : "bg-[var(--bad-bg)] text-[var(--bad)]"
                  }`}
                  aria-hidden="true"
                >
                  {ok ? "○" : "×"}
                </span>
              );
              if (session.mode !== "mock") {
                return (
                  <li
                    key={q.id}
                    className="flex items-center gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3"
                  >
                    {mark}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-[var(--text)]">
                        {q.topic}
                      </span>
                      <span className="block truncate text-xs text-[var(--dim)]">{q.stem}</span>
                    </span>
                    <FlagButton
                      flagged={isFlagged(q)}
                      onToggle={() => toggleFlag(q)}
                      topic={q.topic}
                    />
                  </li>
                );
              }
              const chosen = session.answers[i] ?? null;
              const open = openReview === i;
              return (
                <li
                  key={q.id}
                  className="rounded-[var(--radius)] bg-[var(--surface)]"
                >
                  <button
                    type="button"
                    onClick={() => setOpenReview(open ? null : i)}
                    aria-expanded={open}
                    aria-label={`第${i + 1}問 ${q.topic}の解説を${open ? "閉じる" : "見る"}`}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left"
                  >
                    {mark}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-[var(--text)]">
                        第{i + 1}問 ・ {q.topic}
                      </span>
                      <span className="block truncate text-xs text-[var(--dim)]">{q.stem}</span>
                    </span>
                    <span className="shrink-0 text-sm text-[var(--dim)]" aria-hidden="true">
                      {open ? "▲" : "▼"}
                    </span>
                  </button>
                  {open && (
                    <div className="border-t border-[var(--border)] px-4 py-3">
                      <p className="text-sm font-semibold leading-relaxed text-[var(--text)]">
                        {q.stem}
                      </p>
                      <p className="mt-3 text-sm text-[var(--text)]">
                        正解：{CHOICE_LABELS[q.correctIndex] ?? ""} ・{" "}
                        {q.choices[q.correctIndex] ?? ""}
                      </p>
                      <p
                        className={`mt-1 text-sm ${ok ? "text-[var(--dim)]" : "text-[var(--bad)]"}`}
                      >
                        あなたの回答：
                        {chosen === null
                          ? "未回答"
                          : `${CHOICE_LABELS[chosen] ?? ""} ・ ${q.choices[chosen] ?? ""}`}
                      </p>
                      <p className="mt-3 text-sm leading-relaxed text-[var(--text)]">
                        {q.explanation}
                      </p>
                      <div className="mt-3">
                        <FlagButton
                          flagged={isFlagged(q)}
                          onToggle={() => toggleFlag(q)}
                          topic={q.topic}
                        />
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="mt-8 space-y-3">
            <button
              type="button"
              onClick={retrySession}
              className="w-full rounded-[var(--radius)] bg-[var(--accent)] px-4 py-3 text-base font-bold text-[var(--accent-text)]"
            >
              {session.mode === "random"
                ? "新しい10題を引く"
                : session.mode === "mock"
                  ? "新しい模試を受ける（90問を再抽選）"
                  : session.mode === "diagnostic"
                    ? "もう一度診断を受ける（再抽選）"
                    : "もう一度解く"}
            </button>
            <button
              type="button"
              onClick={closeSession}
              className="w-full rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 text-base font-semibold text-[var(--text)]"
            >
              ホームに戻る
            </button>
          </div>
        </div>
      );
    }

    if (session.mode === "mock") {
      const q = session.queue[session.index];
      const answeredCount = session.answers.filter((a) => a !== null).length;
      const unansweredCount = session.queue.length - answeredCount;
      const isLast = session.index + 1 >= session.queue.length;
      const lowTime = mockRemainingSec <= 5 * 60;
      if (q) {
        const selected = session.answers[session.index] ?? null;
        return (
          <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col bg-[var(--bg)] px-5 pb-8 pt-safe">
            <div className="mt-2 flex items-center gap-3">
              <button
                type="button"
                aria-label="本番モード（模試）を中断する"
                onClick={() => setConfirmAbortMock(true)}
                className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--surface)] text-lg text-[var(--text)]"
              >
                ×
              </button>
              <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-alt)]">
                <div
                  className="h-full rounded-full bg-[var(--signal)] transition-all"
                  style={{ width: `${(answeredCount / session.queue.length) * 100}%` }}
                />
              </div>
              <span className="text-sm font-semibold text-[var(--dim)]">
                {session.index + 1} / {session.queue.length}
              </span>
            </div>

            <div
              className={`mt-3 flex items-center justify-between rounded-[var(--radius)] px-4 py-2.5 ${
                lowTime ? "bg-[var(--bad-bg)]" : "bg-[var(--surface)]"
              }`}
            >
              <span className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
                <ClockIcon />
                残り時間
              </span>
              <span
                role="timer"
                aria-label={`残り時間 ${formatClock(mockRemainingSec)}`}
                className={`text-2xl font-bold tabular-nums ${
                  lowTime ? "text-[var(--bad)]" : "text-[var(--text)]"
                }`}
              >
                {formatClock(mockRemainingSec)}
              </span>
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-[var(--accent)] px-3 py-1 text-xs font-bold text-[var(--accent-text)]">
                {session.title}
              </span>
              <span className="rounded-full bg-[var(--surface)] px-3 py-1 text-xs font-semibold text-[var(--text)]">
                {q.topic}
              </span>
              <span className="text-xs text-[var(--dim)]">
                {q.chapterName} ・ {q.id} ・ {q.format} ・ {q.difficulty}
              </span>
              <span className="ml-auto">
                <FlagButton
                  flagged={isFlagged(q)}
                  onToggle={() => toggleFlag(q)}
                  topic={q.topic}
                />
              </span>
            </div>

            <h1 className="mt-4 text-lg font-bold leading-relaxed text-[var(--text)]">{q.stem}</h1>

            <div className="mt-5 space-y-3">
              {q.choices.map((choice, i) => {
                const isSelected = i === selected;
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => pickMock(i)}
                    aria-pressed={isSelected}
                    aria-label={`選択肢${CHOICE_LABELS[i] ?? ""}：${choice}`}
                    className={`flex w-full items-start gap-3 rounded-[var(--radius)] border-2 px-4 py-3.5 text-left ${
                      isSelected
                        ? "border-[var(--accent)] bg-[var(--surface-alt)] text-[var(--text)]"
                        : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                    }`}
                  >
                    <span
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                        isSelected
                          ? "bg-[var(--accent)] text-[var(--accent-text)]"
                          : "bg-[var(--surface-alt)] text-[var(--text)]"
                      }`}
                    >
                      {CHOICE_LABELS[i] ?? ""}
                    </span>
                    <span className="text-base leading-relaxed">{choice}</span>
                  </button>
                );
              })}
            </div>

            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => goMock(session.index - 1)}
                disabled={session.index === 0}
                className="flex-1 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 text-base font-semibold text-[var(--text)] disabled:opacity-45"
              >
                前へ
              </button>
              {isLast ? (
                <button
                  type="button"
                  onClick={requestSubmitMock}
                  className="flex-1 rounded-[var(--radius)] bg-[var(--signal)] px-4 py-3 text-base font-bold text-[var(--signal-text)]"
                >
                  提出して採点する
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => goMock(session.index + 1)}
                  className="flex-1 rounded-[var(--radius)] bg-[var(--signal)] px-4 py-3 text-base font-bold text-[var(--signal-text)]"
                >
                  次へ
                </button>
              )}
            </div>
            {!isLast && (
              <button
                type="button"
                onClick={requestSubmitMock}
                className="mt-3 w-full rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 text-base font-semibold text-[var(--text)]"
              >
                ここで提出して採点する
              </button>
            )}
            {unansweredCount > 0 && (
              <p className="mt-3 text-center text-xs text-[var(--dim)]">
                未回答が {unansweredCount} 問あります。提出すると未回答は不正解として採点されます。
              </p>
            )}

            <div className="mt-8">
              <p className="text-xs font-semibold text-[var(--dim)]">
                回答済み {answeredCount} / {session.queue.length}{" "}
                問（タップで移動 ・ ◆はチェック済み）
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {session.queue.map((item, i) => {
                  const done = session.answers[i] !== null;
                  const current = i === session.index;
                  const chipFlagged = isFlagged(item);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => goMock(i)}
                      aria-label={`第${i + 1}問へ移動${done ? "（回答済み）" : ""}${chipFlagged ? "（チェック済み）" : ""}`}
                      aria-current={current ? "true" : undefined}
                      className={`relative flex h-10 w-10 items-center justify-center rounded-full text-sm font-bold ${
                        current
                          ? "bg-[var(--accent)] text-[var(--accent-text)]"
                          : done
                            ? "bg-[var(--surface-alt)] text-[var(--text)]"
                            : "bg-[var(--surface)] text-[var(--dim)]"
                      }`}
                    >
                      {i + 1}
                      {chipFlagged && (
                        <span
                          className="absolute -right-0.5 -top-0.5 text-[10px] leading-none text-[var(--signal)]"
                          aria-hidden="true"
                        >
                          ◆
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {confirmAbortMock && (
              <div
                className="fixed inset-0 z-30 flex items-center justify-center bg-black/50 px-6"
                role="alertdialog"
                aria-modal="true"
                aria-label="本番モード（模試）の中断確認"
              >
                <div className="w-full max-w-sm rounded-[var(--radius)] bg-[var(--surface)] p-5">
                  <p className="text-base font-bold text-[var(--text)]">
                    本番モード（模試）を中断しますか？
                  </p>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">
                    中断するとこの回は破棄されます。回答は保存されず、再開もできません。
                  </p>
                  <div className="mt-4 flex gap-3">
                    <button
                      type="button"
                      onClick={abortMock}
                      className="flex-1 rounded-[var(--radius)] bg-[var(--bad)] px-4 py-3 text-sm font-bold text-white"
                    >
                      中断して破棄する
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmAbortMock(false)}
                      className="flex-1 rounded-[var(--radius)] bg-[var(--surface-alt)] px-4 py-3 text-sm font-semibold text-[var(--text)]"
                    >
                      解き続ける
                    </button>
                  </div>
                </div>
              </div>
            )}

            {confirmSubmitMock && (
              <div
                className="fixed inset-0 z-30 flex items-center justify-center bg-black/50 px-6"
                role="alertdialog"
                aria-modal="true"
                aria-label="提出の確認"
              >
                <div className="w-full max-w-sm rounded-[var(--radius)] bg-[var(--surface)] p-5">
                  <p className="text-base font-bold text-[var(--text)]">提出しますか？</p>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">
                    未回答が {unansweredCount}{" "}
                    問あります。未回答は不正解として採点されます。提出後は回答を変更できません。
                  </p>
                  <div className="mt-4 flex gap-3">
                    <button
                      type="button"
                      onClick={() => submitMock(false)}
                      className="flex-1 rounded-[var(--radius)] bg-[var(--signal)] px-4 py-3 text-sm font-bold text-[var(--signal-text)]"
                    >
                      提出する
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmSubmitMock(false)}
                      className="flex-1 rounded-[var(--radius)] bg-[var(--surface-alt)] px-4 py-3 text-sm font-semibold text-[var(--text)]"
                    >
                      戻る
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      }
    }

    const q = session.queue[session.index];
    if (q) {
      const picked = session.picked;
      const answered = picked !== null;
      return (
        <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col bg-[var(--bg)] px-5 pb-8 pt-safe">
          <div className="mt-2 flex items-center gap-3">
            <button
              type="button"
              aria-label="演習をやめる"
              onClick={closeSession}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--surface)] text-lg text-[var(--text)]"
            >
              ×
            </button>
            <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-alt)]">
              <div
                className="h-full rounded-full bg-[var(--signal)] transition-all"
                style={{
                  width: `${((session.index + (answered ? 1 : 0)) / session.queue.length) * 100}%`,
                }}
              />
            </div>
            <span className="text-sm font-semibold text-[var(--dim)]">
              {session.index + 1} / {session.queue.length}
            </span>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-[var(--signal)] px-3 py-1 text-xs font-bold text-[var(--signal-text)]">
              {session.title}
            </span>
            <span className="rounded-full bg-[var(--accent)] px-3 py-1 text-xs font-bold text-[var(--accent-text)]">
              {q.topic}
            </span>
            <span className="text-xs text-[var(--dim)]">
              {q.id} ・ {q.format} ・ {q.difficulty}
            </span>
            <span className="ml-auto">
              <FlagButton
                flagged={isFlagged(q)}
                onToggle={() => toggleFlag(q)}
                topic={q.topic}
              />
            </span>
          </div>

          <h1 className="mt-4 text-lg font-bold leading-relaxed text-[var(--text)]">{q.stem}</h1>

          <div className="mt-5 space-y-3">
            {q.choices.map((choice, i) => {
              const isCorrect = i === q.correctIndex;
              const isPicked = i === picked;
              let cls =
                "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]";
              if (answered && isCorrect) {
                cls = "border-[var(--good)] bg-[var(--good-bg)] text-[var(--text)]";
              } else if (answered && isPicked) {
                cls = "border-[var(--bad)] bg-[var(--bad-bg)] text-[var(--text)]";
              } else if (answered) {
                cls = "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]";
              }
              return (
                <button
                  key={i}
                  type="button"
                  disabled={answered}
                  onClick={() => pick(q, i)}
                  aria-label={`選択肢${CHOICE_LABELS[i] ?? ""}：${choice}`}
                  className={`flex w-full items-start gap-3 rounded-[var(--radius)] border-2 px-4 py-3.5 text-left ${cls}`}
                >
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                      answered && isCorrect
                        ? "bg-[var(--good)] text-white"
                        : answered && isPicked
                          ? "bg-[var(--bad)] text-white"
                          : "bg-[var(--surface-alt)] text-[var(--text)]"
                    }`}
                  >
                    {CHOICE_LABELS[i] ?? ""}
                  </span>
                  <span className="text-base leading-relaxed">{choice}</span>
                  {answered && isCorrect && (
                    <span className="ml-auto shrink-0 text-lg font-bold text-[var(--good)]" aria-hidden="true">
                      ○
                    </span>
                  )}
                  {answered && isPicked && !isCorrect && (
                    <span className="ml-auto shrink-0 text-lg font-bold text-[var(--bad)]" aria-hidden="true">
                      ×
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {answered && (
            <div className="mt-5 rounded-[var(--radius)] bg-[var(--surface)] p-4">
              <p
                className={`text-base font-bold ${
                  picked === q.correctIndex ? "text-[var(--good)]" : "text-[var(--bad)]"
                }`}
              >
                {picked === q.correctIndex
                  ? "正解です"
                  : `不正解です（正解は ${CHOICE_LABELS[q.correctIndex] ?? ""}）`}
              </p>
              <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[var(--text)]">{q.explanation}</p>
              <button
                type="button"
                onClick={next}
                className="mt-4 w-full rounded-[var(--radius)] bg-[var(--signal)] px-4 py-3 text-base font-bold text-[var(--signal-text)]"
              >
                {session.index + 1 >= session.queue.length ? "結果を見る" : "次の問題へ"}
              </button>
            </div>
          )}
        </div>
      );
    }
  }

  // ---------- Settings screen ----------
  // Reached from the gear button on the home tab; collects everything
  // that is not study content (reminder, progress reset, app info).
  if (settingsOpen) {
    return (
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col bg-[var(--bg)] px-5 pb-10 pt-safe">
        <div className="mt-2 flex items-center gap-3">
          <button
            type="button"
            aria-label="設定を閉じる"
            onClick={() => {
              setSettingsOpen(false);
              setConfirmReset(false);
            }}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--surface)] text-lg text-[var(--text)]"
          >
            ×
          </button>
          <h1 className="text-xl font-bold text-[var(--text)]">設定</h1>
        </div>

        <ReminderSettings />

        <div className="mt-8">
          {confirmReset ? (
            <div className="rounded-[var(--radius)] bg-[var(--bad-bg)] p-4">
              <p className="text-sm font-semibold text-[var(--text)]">
                回答履歴・チェック（迷った問題）・模試の記録をすべて消して、進捗をリセットしますか？
              </p>
              <div className="mt-3 flex gap-3">
                <button
                  type="button"
                  onClick={() => reset.mutate()}
                  disabled={reset.isPending}
                  className="flex-1 rounded-[var(--radius)] bg-[var(--bad)] px-4 py-2.5 text-sm font-bold text-white"
                >
                  リセットする
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="flex-1 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-2.5 text-sm font-semibold text-[var(--text)]"
                >
                  キャンセル
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              disabled={
                !data ||
                (data.totalAttempts === 0 &&
                  flaggedQuestions.length === 0 &&
                  data.mockExamCount === 0)
              }
              className="w-full rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 text-sm font-semibold text-[var(--bad)] disabled:opacity-45"
            >
              進捗をリセット（チェックも消えます）
            </button>
          )}
        </div>

        <section className="mt-8 rounded-[var(--radius)] bg-[var(--surface)] p-4">
          <h2 className="text-sm font-bold text-[var(--text)]">アプリについて</h2>
          <ul className="mt-3 space-y-3 text-sm">
            <li>
              <a
                href="https://cntfwldscetycnr-arch.github.io/cpp-quiz-policy/"
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-[var(--accent)]"
              >
                プライバシーポリシー
              </a>
            </li>
            <li>
              <a
                href="https://cntfwldscetycnr-arch.github.io/cpp-quiz-policy/tokushoho.html"
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-[var(--accent)]"
              >
                特定商取引法に基づく表記
              </a>
            </li>
            <li>
              <a
                href={REVIEW_URL}
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-[var(--accent)]"
              >
                アプリを評価する（App Store）
              </a>
            </li>
            <li className="text-[var(--text)]">
              サポート連絡先：
              <a
                href="mailto:muse-te3l@muse.ai"
                className="font-semibold text-[var(--accent)]"
              >
                muse-te3l@muse.ai
              </a>
            </li>
            <li className="text-[var(--dim)]">バージョン {APP_VERSION}</li>
          </ul>
        </section>
      </div>
    );
  }

  // ---------- Tab screens ----------
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col bg-[var(--bg)]">
      <main className="flex-1 px-5 pb-28 pt-safe">
        {home.isPending || (data && data.totalQuestions === 0) || importing ? (
          <p className="py-16 text-center text-sm text-[var(--dim)]">
            {importing && !home.isPending
              ? "本番問題（1,171問）を取り込んでいます…"
              : "問題を読み込んでいます…"}
          </p>
        ) : home.error || importProduction.isError ? (
          <div className="py-16 text-center">
            <p className="text-sm text-[var(--bad)]">読み込みに失敗しました。</p>
            <button
              type="button"
              onClick={() => {
                importTried.current = false;
                if (home.error) {
                  home.refetch();
                } else {
                  importProduction.mutate();
                }
              }}
              className="mt-4 rounded-[var(--radius)] bg-[var(--accent)] px-5 py-2.5 text-sm font-bold text-[var(--accent-text)]"
            >
              再読み込み
            </button>
          </div>
        ) : tab === "home" ? (
          <>
            <div className="mt-4 flex items-center justify-end">
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                aria-label="設定を開く"
                className="flex items-center gap-1.5 rounded-full bg-[var(--surface)] px-3 py-2 text-sm font-semibold text-[var(--text)] shadow-[0_2px_8px_rgba(30,80,120,0.07)]"
              >
                <GearIcon />
                設定
              </button>
            </div>
            <section
              className="mt-3 rounded-[var(--radius)] p-5 text-white shadow-[0_8px_20px_rgba(0,160,233,0.35)]"
              style={{
                background: "linear-gradient(135deg, #00A0E9 0%, #38B6F0 100%)",
              }}
            >
              <p className="text-xs font-semibold opacity-85">CPP A級 ・ 本番問題集</p>
              <div className="mt-2 flex items-end justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-semibold opacity-90">解いた問題</p>
                  <p className="mt-0.5 text-3xl font-bold leading-none">
                    {productionAnswered}
                    <span className="ml-1 text-base font-semibold opacity-85">
                      / {productionRows.length} 問
                    </span>
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-sm font-semibold opacity-90">全体の正答率</p>
                  <p className="mt-0.5 text-4xl font-bold leading-none">
                    {accuracy === null ? (
                      "—"
                    ) : (
                      <>
                        {accuracy}
                        <span className="text-xl">%</span>
                      </>
                    )}
                  </p>
                </div>
              </div>
              <div
                className="mt-4 h-3 overflow-hidden rounded-full bg-white/30"
                role="img"
                aria-label={`全体の進捗 ${productionAnswered} / ${productionRows.length} 問${accuracy === null ? "" : `、正答率 ${accuracy}%`}`}
              >
                <div
                  className="h-full rounded-full bg-white"
                  style={{
                    width: `${pct(productionAnswered, productionRows.length)}%`,
                  }}
                />
              </div>
              <p className="mt-2 text-xs opacity-90">
                {accuracy === null
                  ? "章を選んで演習をはじめてください。"
                  : `これまで ${data?.totalAttempts ?? 0} 回回答しています。この調子で進めましょう。`}
              </p>
              <div className="mt-4 border-t border-white/25 pt-4">
                <div className="flex items-end justify-between gap-4">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-sm font-semibold opacity-90">
                      <FlameIcon />
                      連続学習
                    </p>
                    <p className="mt-0.5 text-3xl font-bold leading-none">
                      {data?.streakDays ?? 0}
                      <span className="ml-1 text-base font-semibold opacity-85">
                        日
                      </span>
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-sm font-semibold opacity-90">今日の進捗</p>
                    <p className="mt-0.5 text-3xl font-bold leading-none">
                      {data?.todayCount ?? 0}
                      <span className="ml-1 text-base font-semibold opacity-85">
                        / {dailyGoal} 問
                      </span>
                    </p>
                  </div>
                </div>
                <div
                  className="mt-3 h-3 overflow-hidden rounded-full bg-white/30"
                  role="img"
                  aria-label={`今日の進捗 ${data?.todayCount ?? 0} / ${dailyGoal} 問`}
                >
                  <div
                    className="h-full rounded-full bg-white"
                    style={{
                      width: `${pct(Math.min(data?.todayCount ?? 0, dailyGoal), dailyGoal)}%`,
                    }}
                  />
                </div>
                <p className="mt-2 text-xs opacity-90">
                  {(data?.todayCount ?? 0) >= dailyGoal
                    ? "今日の目標を達成しました。この調子で進めましょう。"
                    : (data?.todayCount ?? 0) > 0
                      ? `今日の目標まであと ${dailyGoal - (data?.todayCount ?? 0)} 問です。`
                      : "今日はまだ解いていません。まずは1問から始めましょう。"}
                </p>
                <div className="mt-3 flex items-center gap-2">
                  <span className="text-xs font-semibold opacity-90">
                    1日の目標
                  </span>
                  {DAILY_GOAL_OPTIONS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={dailyGoal === option}
                      onClick={() => applyDailyGoal(option)}
                      className={`rounded-full px-3 py-1 text-xs font-bold ${
                        dailyGoal === option
                          ? "bg-white text-[#00A0E9]"
                          : "bg-white/20 text-white"
                      }`}
                    >
                      {option}問
                    </button>
                  ))}
                </div>
              </div>
            </section>

            <div className="mt-5">
              <button
                type="button"
                onClick={() => startSession("diagnostic")}
                disabled={starting || productionRows.length < DIAGNOSTIC_QUESTION_COUNT}
                className="flex w-full items-center gap-3 rounded-[var(--radius)] bg-[var(--signal)] px-5 py-4 text-left text-[var(--signal-text)] disabled:opacity-45"
              >
                <ChartIcon />
                <span>
                  <span className="block text-base font-bold">
                    実力診断（無料・{DIAGNOSTIC_QUESTION_COUNT}問）
                  </span>
                  <span className="block text-xs opacity-85">
                    全範囲からランダムに{DIAGNOSTIC_QUESTION_COUNT}
                    問を出題し、今の実力と弱点を診断します。終わると、正答率と回答時間から「次にやるべきこと」を提示します
                  </span>
                  {(data?.diagnosticCount ?? 0) > 0 && data?.latestDiagnostic && (
                    <span className="mt-1 block text-xs font-semibold opacity-85">
                      前回の診断：{data.latestDiagnostic.correctCount} /{" "}
                      {data.latestDiagnostic.totalQuestions} 問正解（
                      {new Date(data.latestDiagnostic.takenAt).toLocaleDateString("ja-JP", {
                        month: "numeric",
                        day: "numeric",
                      })}
                      ）
                    </span>
                  )}
                </span>
              </button>
            </div>

            <div className="mt-3">
              <button
                type="button"
                onClick={() => startSession("mock")}
                disabled={
                  starting || !unlocked || productionRows.length < MOCK_QUESTION_COUNT
                }
                className="flex w-full items-center gap-3 rounded-[var(--radius)] bg-[var(--accent)] px-5 py-4 text-left text-[var(--accent-text)] disabled:opacity-45"
              >
                <ClockIcon />
                <span>
                  <span className="block text-base font-bold">本番モード（模試）</span>
                  <span className="block text-xs opacity-85">
                    本番問題{productionRows.length}問からランダムに
                    {MOCK_QUESTION_COUNT}問 ・ 制限時間{MOCK_TIME_LIMIT_SEC / 60}分。本試験と同じ形式で一気通貫に解きます（中断するとその回は破棄されます）
                  </span>
                  {!unlocked && (
                    <span className="mt-1 block text-xs font-semibold opacity-85">
                      全問解放で利用できます。まずは上の実力診断で現在地を確認してください
                    </span>
                  )}
                  {(data?.mockExamCount ?? 0) > 0 && (
                    <span className="mt-1 block text-xs font-semibold opacity-85">
                      これまでの実施回数：{data?.mockExamCount}回（履歴は「成績」タブで確認できます）
                    </span>
                  )}
                </span>
              </button>
            </div>

            <div className="mt-3">
              <button
                type="button"
                onClick={() => startSession("random")}
                disabled={starting || !unlocked || productionRows.length === 0}
                className="flex w-full items-center gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-5 py-4 text-left text-[var(--text)] disabled:opacity-45"
              >
                <ShuffleIcon />
                <span>
                  <span className="block text-base font-bold">ランダム10題テスト</span>
                  <span className="block text-xs text-[var(--dim)]">
                    本番問題{productionRows.length}問からランダムに10題を出題します
                    {!unlocked && "（全問解放で利用できます）"}
                  </span>
                </span>
              </button>
              {starting && (
                <p className="mt-2 text-center text-xs text-[var(--dim)]">問題を読み込んでいます…</p>
              )}
              {startError && (
                <p className="mt-2 text-center text-xs text-[var(--bad)]" role="alert">
                  {startError}
                </p>
              )}
            </div>

            <h2 className="mt-7 text-base font-bold text-[var(--text)]">章を選んで解く</h2>
            <ul className="mt-3 space-y-3">
              {chapterStats.map((c) => (
                <li
                  key={c.chapter}
                  className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-4 shadow-[0_2px_8px_rgba(30,80,120,0.07)]"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-2 text-base font-bold text-[var(--text)]">
                      <span
                        className="h-3 w-3 shrink-0 rounded-full"
                        style={{ backgroundColor: chapterColor(c.chapter) }}
                        aria-hidden="true"
                      />
                      <span className="min-w-0">{c.chapterName}</span>
                    </span>
                    <span className="shrink-0 text-sm font-semibold text-[var(--dim)]">
                      {c.totalQuestions}問
                    </span>
                  </div>
                  <div
                    className="mt-2.5 h-2.5 overflow-hidden rounded-full bg-[var(--surface-alt)]"
                    role="img"
                    aria-label={`${c.chapterName}の進捗 ${c.answeredQuestions} / ${c.totalQuestions} 問に回答済み${c.accuracy === null ? "" : `、正答率 ${c.accuracy}%`}`}
                  >
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${pct(c.answeredQuestions, c.totalQuestions)}%`,
                        backgroundColor: chapterColor(c.chapter),
                      }}
                    />
                  </div>
                  <p className="mt-1.5 text-xs text-[var(--dim)]">
                    {c.answeredQuestions === 0
                      ? "未挑戦"
                      : `回答済み ${c.answeredQuestions} / ${c.totalQuestions} 問 ・ 正答率 ${c.accuracy ?? 0}%（${c.attempts}回回答）`}
                  </p>
                  {!unlocked && (
                    <p className="mt-2 text-xs font-semibold text-[var(--dim)]">
                      無料では先頭{FREE_POOL_QUESTION_LIMIT}問まで解けます
                    </p>
                  )}
                  <div className="mt-3">
                    <button
                      type="button"
                      onClick={() => startSession("chapter-practice", { chapter: c.chapter })}
                      disabled={starting}
                      aria-label={`${c.chapterName}を演習モードで解く`}
                      className="flex w-full items-center justify-center gap-2 rounded-[var(--radius)] bg-[var(--signal)] px-3 py-2.5 text-sm font-bold text-[var(--signal-text)] disabled:opacity-45"
                    >
                      <BookIcon />
                      演習モードで解く
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            <h2 className="mt-7 text-base font-bold text-[var(--text)]">復習</h2>
            <div className="mt-3 space-y-3">
              <button
                type="button"
                onClick={() => startSession("flagged")}
                disabled={starting || flaggedQuestions.length === 0}
                className="flex w-full items-center gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-5 py-4 text-left text-[var(--text)] disabled:opacity-45"
              >
                <span className={flaggedQuestions.length > 0 ? "text-[var(--signal)]" : "text-[var(--dim)]"}>
                  <FlagIcon filled={flaggedQuestions.length > 0} />
                </span>
                <span>
                  <span className="block text-base font-bold">
                    チェックした問題だけ復習
                    {flaggedQuestions.length > 0 && (
                      <span className="ml-2 rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-bold text-[var(--text)]">
                        {flaggedQuestions.length}問
                      </span>
                    )}
                  </span>
                  <span className="block text-xs text-[var(--dim)]">
                    {flaggedQuestions.length === 0
                      ? "迷った問題にチェックを付けると、ここでまとめて解き直せます"
                      : "チェック（迷った問題）だけを出題します"}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => startSession("review")}
                disabled={starting || wrongQuestions.length === 0}
                className="flex w-full items-center gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-5 py-4 text-left text-[var(--text)] disabled:opacity-45"
              >
                <span className="flex h-5 w-5 items-center justify-center text-lg font-bold text-[var(--bad)]" aria-hidden="true">
                  ×
                </span>
                <span>
                  <span className="block text-base font-bold">
                    間違えた問題だけ復習
                    {wrongQuestions.length > 0 && (
                      <span className="ml-2 rounded-full bg-[var(--bad-bg)] px-2 py-0.5 text-xs font-bold text-[var(--bad)]">
                        {wrongQuestions.length}問
                      </span>
                    )}
                  </span>
                  <span className="block text-xs text-[var(--dim)]">
                    {wrongQuestions.length === 0
                      ? "間違えた問題が出たら、ここでまとめて解き直せます"
                      : "最後に間違えた問題だけを出題します"}
                  </span>
                </span>
              </button>
            </div>

            <h2 className="mt-7 text-base font-bold text-[var(--text)]">全問解放</h2>
            <div className="mt-3 rounded-[var(--radius)] border-2 border-[#FFC93C] bg-[#FFF8E1] p-5">
              {unlocked ? (
                <>
                  <p className="text-base font-bold text-[var(--text)]">
                    全問・全モードが解放されています
                  </p>
                  <p className="mt-1 text-sm text-[var(--dim)]">
                    本番問題{PRODUCTION_QUESTION_TOTAL}問と本番モード（模試）が利用できます。
                  </p>
                  {!purchasesAvailable() && (
                    <button
                      type="button"
                      onClick={handleDevReset}
                      className="mt-3 w-full rounded-[var(--radius)] bg-[var(--surface-alt)] px-4 py-2.5 text-sm font-semibold text-[var(--text)]"
                    >
                      開発用：無料状態に戻す
                    </button>
                  )}
                </>
              ) : (
                <>
                  <p className="text-base font-bold text-[var(--text)]">
                    全{PRODUCTION_QUESTION_TOTAL}問＋本番モード（模試）を解放
                  </p>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                    買い切りで、章別の全問題と{MOCK_QUESTION_COUNT}問の模試が使えるようになります。
                  </p>
                  <button
                    type="button"
                    onClick={handlePurchase}
                    disabled={purchaseBusy}
                    className="mt-3 w-full rounded-full bg-[var(--signal)] px-4 py-3 text-base font-bold text-[var(--signal-text)] shadow-[0_4px_12px_rgba(255,138,0,0.4)] disabled:opacity-60"
                  >
                    {purchaseBusy
                  ? "処理中…"
                  : unlockPrice
                    ? `全問解放する（${unlockPrice}）`
                    : "全問解放する"}
                  </button>
                  <button
                    type="button"
                    onClick={handleRestore}
                    disabled={purchaseBusy}
                    className="mt-2 w-full rounded-[var(--radius)] bg-white/70 px-4 py-2.5 text-sm font-semibold text-[var(--text)] disabled:opacity-60"
                  >
                    購入を復元する
                  </button>
                  {purchaseNote && (
                    <p className="mt-2 text-center text-xs leading-relaxed text-[var(--dim)]">
                      {purchaseNote}
                    </p>
                  )}
                  <p className="mt-2 text-center text-xs text-[var(--dim)]">
                    {purchasesAvailable()
                      ? "買い切りのアプリ内課金です。一度購入すれば、同じストアアカウントで復元できます。"
                      : "※ プレビュー環境のため、購入ボタンで解放状態の確認ができます。ストア版ではアプリ内課金（買い切り）で解放され、「購入を復元する」も有効になります。"}
                  </p>
                </>
              )}
            </div>
          </>
        ) : tab === "flagged" ? (
          <>
            <h1 className="mt-4 text-xl font-bold text-[var(--text)]">迷った問題</h1>
            <p className="mt-1 text-sm text-[var(--dim)]">
              チェックを付けた問題の一覧です。正解した問題でも、迷ったらここに残せます。
            </p>
            {flaggedQuestions.length === 0 ? (
              <div className="mt-6 rounded-[var(--radius)] bg-[var(--surface)] p-5 text-center">
                <p className="text-sm font-semibold text-[var(--text)]">
                  チェックした問題はまだありません
                </p>
                <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
                  問題を解いているときに「迷った」と感じたら、画面上の「チェック」ボタンを押してください。ここに集めて、後からまとめて復習できます。
                </p>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => startSession("flagged")}
                  disabled={starting}
                  className="mt-5 flex w-full items-center gap-3 rounded-[var(--radius)] bg-[var(--signal)] px-5 py-4 text-left text-[var(--signal-text)] disabled:opacity-45"
                >
                  <FlagIcon filled />
                  <span>
                    <span className="block text-base font-bold">
                      チェックした問題だけ復習（{flaggedQuestions.length}問）
                    </span>
                    <span className="block text-xs opacity-80">
                      チェックした問題だけを順番に解き直します
                    </span>
                  </span>
                </button>
                <ul className="mt-4 space-y-2">
                  {flaggedQuestions.map((q) => (
                    <li
                      key={q.id}
                      className="flex items-center gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3"
                    >
                      <ResultMark lastResult={q.lastResult} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-[var(--text)]">
                          {q.topic}
                          <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                            {q.id} ・ {q.difficulty}
                          </span>
                        </span>
                        <span className="block truncate text-xs text-[var(--dim)]">{q.stem}</span>
                        <span className="block text-xs text-[var(--dim)]">
                          {q.chapterName}
                          {" ・ "}
                          {q.attempts === 0
                            ? "未挑戦"
                            : `${q.attempts}回回答 ・ 正解${q.correctCount}回`}
                        </span>
                      </span>
                      <FlagButton
                        flagged={isFlagged(q)}
                        onToggle={() => toggleFlag(q)}
                        topic={q.topic}
                      />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        ) : (
          <>
            <h1 className="mt-4 text-xl font-bold text-[var(--text)]">成績</h1>

            {/* Mock-exam summary + score graphs (NJMAT DATA-screen style),
                above the cumulative practice stats below. */}
            <section
              className="mt-4 grid grid-cols-3 gap-3"
              aria-label="模試と実力診断のサマリー"
            >
              {[
                {
                  label: "模試の受験回数",
                  value: `${data?.mockExamCount ?? 0}回`,
                },
                {
                  label: "平均所要時間（模試）",
                  value:
                    mockAverageElapsedSec === null
                      ? "—"
                      : formatDuration(mockAverageElapsedSec),
                },
                {
                  label: "実力診断の回数",
                  value: `${data?.diagnosticCount ?? 0}回`,
                },
              ].map((s) => (
                <div
                  key={s.label}
                  className="rounded-[var(--radius)] bg-[var(--surface)] px-3 py-4 text-center shadow-[0_2px_8px_rgba(30,80,120,0.07)]"
                >
                  <p className="text-lg font-bold text-[var(--text)]">{s.value}</p>
                  <p className="mt-1 text-xs text-[var(--dim)]">{s.label}</p>
                </div>
              ))}
            </section>

            {mockAverageScore !== null && latestMock ? (
              <>
                <MockAverageScoreCard
                  average={mockAverageScore}
                  note={
                    (data?.mockExamCount ?? 0) > mockHistory.length
                      ? `直近${mockHistory.length}回の模試の平均です`
                      : null
                  }
                />
                <section
                  className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-[0_2px_8px_rgba(30,80,120,0.07)]"
                  aria-label="模試のスコア推移"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <h2 className="text-base font-bold text-[var(--text)]">
                      スコア推移（模試）
                    </h2>
                    <p className="shrink-0 text-xs text-[var(--dim)]">
                      最新回 {formatMonthDay(latestMock.takenAt)}：
                      {latestMock.scorePct}%
                    </p>
                  </div>
                  <MockScoreTrendChart points={mockTrendPoints} />
                  <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                    破線は合格ラインの目安（{MOCK_PASS_YARDSTICK_PCT}
                    %）です。公式の合格ラインは公表されていません。
                  </p>
                </section>
              </>
            ) : (
              <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-[0_2px_8px_rgba(30,80,120,0.07)]">
                <h2 className="text-base font-bold text-[var(--text)]">
                  スコア推移（模試）
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
                  本番モード（模試）を受けると、ここにスコアの推移グラフが表示されます。
                </p>
              </section>
            )}

            <section className="mt-4 grid grid-cols-3 gap-3">
              {[
                { label: "回答数", value: `${data?.totalAttempts ?? 0}` },
                { label: "正解数", value: `${data?.totalCorrect ?? 0}` },
                { label: "正答率", value: accuracy === null ? "—" : `${accuracy}%` },
              ].map((s) => (
                <div
                  key={s.label}
                  className="rounded-[var(--radius)] bg-[var(--surface)] px-3 py-4 text-center"
                >
                  <p className="text-2xl font-bold text-[var(--text)]">{s.value}</p>
                  <p className="mt-1 text-xs text-[var(--dim)]">{s.label}</p>
                </div>
              ))}
            </section>

            {statsFeedback ? (
              <FeedbackPanel feedback={statsFeedback} />
            ) : (
              data &&
              data.totalAttempts > 0 && (
                <p className="mt-4 text-sm text-[var(--dim)]">
                  回答が{STATS_FEEDBACK_MIN_ATTEMPTS}
                  回以上たまると、ここに学習フィードバック（次にやるべきこと）が表示されます。
                </p>
              )
            )}

            <h2 className="mt-7 text-base font-bold text-[var(--text)]">章別の成績</h2>
            <p className="mt-1 text-xs text-[var(--dim)]">
              バーは正答率です（80%以上は緑、50〜79%は青、50%未満はオレンジ）。
            </p>
            <ul className="mt-3 space-y-2">
              {chapterStats.map((c) => (
                <li
                  key={c.chapter}
                  className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 shadow-[0_2px_8px_rgba(30,80,120,0.07)]"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-2 text-sm font-semibold text-[var(--text)]">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: chapterColor(c.chapter) }}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 truncate">{c.chapterName}</span>
                    </span>
                    <span className="shrink-0 text-sm font-bold text-[var(--text)]">
                      {c.accuracy === null ? (
                        <span className="text-[var(--dim)]">未挑戦</span>
                      ) : (
                        <>
                          正答率 {c.accuracy}
                          <span className="text-xs font-semibold text-[var(--dim)]">%</span>
                        </>
                      )}
                    </span>
                  </div>
                  <div
                    className="mt-2 h-3 overflow-hidden rounded-full bg-[var(--surface-alt)]"
                    role="img"
                    aria-label={`${c.chapterName}の正答率${c.accuracy === null ? "（未挑戦）" : ` ${c.accuracy}%`}、進捗 ${c.answeredQuestions} / ${c.totalQuestions} 問`}
                  >
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${c.accuracy ?? 0}%`,
                        backgroundColor: accuracyBarColor(c.accuracy),
                      }}
                    />
                  </div>
                  <p className="mt-1.5 text-xs text-[var(--dim)]">
                    進捗 {c.answeredQuestions} / {c.totalQuestions} 問
                    {c.attempts > 0 && ` ・ ${c.attempts}回回答 ・ 正解${c.correctCount}回`}
                  </p>
                </li>
              ))}
            </ul>

            <h2 className="mt-7 text-base font-bold text-[var(--text)]">
              本番モード（模試）の履歴
            </h2>
            <p className="mt-1 text-xs text-[var(--dim)]">
              実施回数 {data?.mockExamCount ?? 0} 回 ・ 公式の合格基準は800点満点中550点（換算スコア）です。本アプリでは正答率70%を目安として表示しています。
            </p>
            {(data?.mockExamHistory ?? []).length === 0 ? (
              <p className="mt-3 text-sm text-[var(--dim)]">
                まだ模試の記録がありません。ホームの「本番モード（模試）」から受けられます。
              </p>
            ) : (
              <ul className="mt-3 space-y-2">
                {(data?.mockExamHistory ?? []).map((m) => {
                  const rate = pct(m.correctCount, m.totalQuestions);
                  return (
                    <li
                      key={m.id}
                      className="flex items-center gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3"
                    >
                      <span
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                          rate >= MOCK_PASS_YARDSTICK_PCT
                            ? "bg-[var(--good-bg)] text-[var(--good)]"
                            : "bg-[var(--bad-bg)] text-[var(--bad)]"
                        }`}
                        aria-hidden="true"
                      >
                        {rate}%
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold text-[var(--text)]">
                          {m.correctCount} / {m.totalQuestions} 問正解 ・ 正答率 {rate}%
                          {rate >= MOCK_PASS_YARDSTICK_PCT ? "（目安ライン以上）" : ""}
                        </span>
                        <span className="block text-xs text-[var(--dim)]">
                          所要時間 {formatDuration(m.elapsedSec)} ・{" "}
                          {new Date(m.takenAt).toLocaleString("ja-JP", {
                            month: "numeric",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}

            {weakestTopics.length > 0 && (
              <>
                <h2 className="mt-7 text-base font-bold text-[var(--text)]">
                  苦手な知識ポイント
                </h2>
                <p className="mt-1 text-xs text-[var(--dim)]">
                  回答した知識ポイントの中で、正答率が低い順に最大5件を表示します。
                </p>
                <ul className="mt-3 space-y-2">
                  {weakestTopics.map((t) => (
                    <li
                      key={t.topic}
                      className="flex items-baseline justify-between gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 shadow-[0_2px_8px_rgba(30,80,120,0.07)]"
                    >
                      <span className="min-w-0 truncate text-sm font-semibold text-[var(--text)]">
                        {t.topic}
                      </span>
                      <span className="shrink-0 text-sm font-bold text-[var(--text)]">
                        正答率 {t.accuracy}
                        <span className="text-xs font-semibold text-[var(--dim)]">%</span>
                        <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                          {t.attempts}回回答
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}

            <h2 className="mt-7 text-base font-bold text-[var(--text)]">最近の回答</h2>
            {history.isPending ? (
              <p className="mt-3 text-sm text-[var(--dim)]">読み込んでいます…</p>
            ) : history.data && history.data.attempts.length > 0 ? (
              <ul className="mt-3 space-y-2">
                {history.data.attempts.map((a) => {
                  const q = questions.find((x) => x.id === a.questionId);
                  return (
                    <li
                      key={a.id}
                      className="flex items-center gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3"
                    >
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                          a.correct
                            ? "bg-[var(--good-bg)] text-[var(--good)]"
                            : "bg-[var(--bad-bg)] text-[var(--bad)]"
                        }`}
                        aria-hidden="true"
                      >
                        {a.correct ? "○" : "×"}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-[var(--text)]">
                          {q ? q.topic : a.questionId}
                        </span>
                        <span className="block text-xs text-[var(--dim)]">
                          {new Date(a.answeredAt).toLocaleString("ja-JP", {
                            month: "numeric",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                          に回答
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-[var(--dim)]">
                まだ回答履歴がありません。ホームから演習をはじめてください。
              </p>
            )}

          </>
        )}
      </main>

      <nav
        className="fixed inset-x-0 bottom-0 z-10 mx-auto w-full max-w-md border-t border-[var(--border)] bg-[var(--surface)] pb-safe"
        aria-label="メインナビゲーション"
      >
        <div className="grid grid-cols-3">
          <button
            type="button"
            onClick={() => setTab("home")}
            aria-current={tab === "home" ? "page" : undefined}
            className={`flex flex-col items-center gap-0.5 py-2 text-xs font-semibold ${
              tab === "home" ? "text-[var(--accent)]" : "text-[var(--dim)]"
            }`}
          >
            <HomeIcon />
            ホーム
          </button>
          <button
            type="button"
            onClick={() => setTab("flagged")}
            aria-current={tab === "flagged" ? "page" : undefined}
            className={`relative flex flex-col items-center gap-0.5 py-2 text-xs font-semibold ${
              tab === "flagged" ? "text-[var(--accent)]" : "text-[var(--dim)]"
            }`}
          >
            <span className="relative">
              <FlagIcon filled={tab === "flagged"} />
              {flaggedQuestions.length > 0 && (
                <span className="absolute -right-3 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--signal)] px-1 text-[10px] font-bold text-[var(--signal-text)]">
                  {flaggedQuestions.length}
                </span>
              )}
            </span>
            迷った問題
          </button>
          <button
            type="button"
            onClick={() => setTab("stats")}
            aria-current={tab === "stats" ? "page" : undefined}
            className={`flex flex-col items-center gap-0.5 py-2 text-xs font-semibold ${
              tab === "stats" ? "text-[var(--accent)]" : "text-[var(--dim)]"
            }`}
          >
            <ChartIcon />
            成績
          </button>
        </div>
      </nav>
    </div>
  );
}
