// On-device persistence for the static build.
//
// Everything lives in one versioned localStorage record: answer attempts
// (now including response time and the session mode), checked-question
// flags, mock-exam results (with per-question answers and response times,
// kept as material for the feedback generator) and diagnostic results.
// Nothing leaves the device — the app is fully offline by design.

export type AttemptRecord = {
  id: number;
  questionId: string;
  chosenIndex: number;
  correct: boolean;
  answeredAt: string;
  // Milliseconds from question display to answer confirmation.
  // null for attempts recorded before timing existed / unanswered items.
  responseMs: number | null;
  // Session mode the answer was given in (chapter-practice, mock, ...).
  mode: string;
};

export type MockAnswerDetail = {
  questionId: string;
  chosenIndex: number | null;
  correct: boolean;
  responseMs: number | null;
};

export type MockExamRecord = {
  id: number;
  totalQuestions: number;
  correctCount: number;
  elapsedSec: number;
  takenAt: string;
  answers: MockAnswerDetail[];
};

export type DiagnosticRecord = {
  id: number;
  totalQuestions: number;
  correctCount: number;
  takenAt: string;
  answers: MockAnswerDetail[];
};

export type StoreState = {
  version: 1;
  attempts: AttemptRecord[];
  flags: string[];
  mockExams: MockExamRecord[];
  diagnostics: DiagnosticRecord[];
  nextAttemptId: number;
  nextMockId: number;
  nextDiagnosticId: number;
};

const STORAGE_KEY = "cpp-b-app-state-v1";

const emptyState: StoreState = {
  version: 1,
  attempts: [],
  flags: [],
  mockExams: [],
  diagnostics: [],
  nextAttemptId: 1,
  nextMockId: 1,
  nextDiagnosticId: 1,
};

let cached: StoreState | null = null;

export function loadState(): StoreState {
  if (cached) return cached;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StoreState;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.attempts)) {
        cached = { ...emptyState, ...parsed };
        return cached;
      }
    }
  } catch {
    // Corrupt storage falls through to a fresh state.
  }
  cached = { ...emptyState };
  return cached;
}

export function saveState(state: StoreState): void {
  cached = state;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage full / unavailable: keep the in-memory copy so the session
    // continues; persistence simply degrades for this run.
  }
}

export function resetState(): StoreState {
  const fresh = { ...emptyState };
  saveState(fresh);
  return fresh;
}
