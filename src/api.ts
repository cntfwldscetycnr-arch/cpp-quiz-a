// Local data layer for the static build.
//
// Drop-in replacement for the prototype's RPC client (same method names,
// argument shapes and response shapes), implemented entirely on-device:
// questions come from the bundled bank (questions-data.ts) and all study
// progress lives in localStorage (localStore.ts). No network, no server.
//
// Extensions over the prototype actions, for the freemium design:
// - recordAnswer / recordExamAnswers / recordMockExam accept an optional
//   responseMs (answer time) and mode, stored with each attempt.
// - recordMockExam stores per-question answer detail for feedback.
// - recordDiagnostic stores one diagnostic run (feedback material).
// - getHome additionally returns per-topic average response times and the
//   latest diagnostic summary.

import { loadBank, type QuestionData } from "./questions-data";
import { summarizeStudyDays } from "./studyHabit";
import {
  loadState,
  resetState,
  saveState,
  type AttemptRecord,
  type MockAnswerDetail,
} from "./localStore";

export type ApiResponse<
  T extends Record<string, (...args: never[]) => unknown>,
  K extends keyof T,
> = Awaited<ReturnType<T[K]>>;

export type QuestionWithProgress = QuestionData & {
  attempts: number;
  correctCount: number;
  lastResult: "correct" | "wrong" | "none";
  flagged: boolean;
};

export type ProgressRow = {
  id: string;
  topic: string;
  difficulty: string;
  stem: string;
  chapter: string;
  chapterName: string;
  format: string;
  attempts: number;
  correctCount: number;
  lastResult: "correct" | "wrong" | "none";
  flagged: boolean;
  // Mean answer time over this question's timed attempts (ms), else null.
  avgResponseMs: number | null;
};

export type TopicStat = {
  topic: string;
  totalQuestions: number;
  answeredQuestions: number;
  attempts: number;
  correctCount: number;
  accuracy: number | null;
  // Mean answer time across this topic's timed attempts (ms), else null.
  avgResponseMs: number | null;
  // Raw answer-time aggregates, kept so the feedback generator can fold
  // a just-finished run into the cumulative stats exactly (feedback.ts).
  responseMsSum: number;
  responseMsCount: number;
};

export type MockExamHistoryItem = {
  id: number;
  totalQuestions: number;
  correctCount: number;
  elapsedSec: number;
  takenAt: string;
};

export type HomeResponse = {
  totalQuestions: number;
  totalAttempts: number;
  totalCorrect: number;
  answeredQuestionCount: number;
  flaggedCount: number;
  mockExamCount: number;
  mockExamHistory: MockExamHistoryItem[];
  questions: ProgressRow[];
  topicStats: TopicStat[];
  diagnosticCount: number;
  latestDiagnostic: {
    totalQuestions: number;
    correctCount: number;
    takenAt: string;
  } | null;
  // Habit features (v1.1), derived from attempt timestamps: consecutive
  // study days and today's answer count (device-local dates).
  streakDays: number;
  todayCount: number;
};

type Progress = {
  attempts: number;
  correctCount: number;
  lastResult: "correct" | "wrong" | "none";
  responseMsSum: number;
  responseMsCount: number;
};

function foldProgress(attempts: AttemptRecord[]) {
  const stats = new Map<string, Progress>();
  let totalCorrect = 0;
  for (const a of attempts) {
    const s = stats.get(a.questionId) ?? {
      attempts: 0,
      correctCount: 0,
      lastResult: "none" as const,
      responseMsSum: 0,
      responseMsCount: 0,
    };
    s.attempts += 1;
    if (a.correct) {
      s.correctCount += 1;
      totalCorrect += 1;
      s.lastResult = "correct";
    } else {
      s.lastResult = "wrong";
    }
    if (a.responseMs !== null && a.responseMs >= 0) {
      s.responseMsSum += a.responseMs;
      s.responseMsCount += 1;
    }
    stats.set(a.questionId, s);
  }
  return { stats, totalCorrect };
}

function withProgress(
  q: QuestionData,
  progress: Progress | undefined,
  flagged: boolean,
): QuestionWithProgress {
  return {
    ...q,
    attempts: progress?.attempts ?? 0,
    correctCount: progress?.correctCount ?? 0,
    lastResult: progress?.lastResult ?? "none",
    flagged,
  };
}

async function buildHome(): Promise<HomeResponse> {
  const bank = await loadBank();
  const state = loadState();
  const { stats, totalCorrect } = foldProgress(state.attempts);
  const flaggedIds = new Set(state.flags);

  const full = bank.map((q) => withProgress(q, stats.get(q.id), flaggedIds.has(q.id)));
  const questions: ProgressRow[] = full.map((q) => {
    const p = stats.get(q.id);
    return {
      id: q.id,
      topic: q.topic,
      difficulty: q.difficulty,
      stem: q.stem,
      chapter: q.chapter,
      chapterName: q.chapterName,
      format: q.format,
      attempts: q.attempts,
      correctCount: q.correctCount,
      lastResult: q.lastResult,
      flagged: q.flagged,
      avgResponseMs:
        p && p.responseMsCount > 0
          ? Math.round(p.responseMsSum / p.responseMsCount)
          : null,
    };
  });

  const topicMap = new Map<
    string,
    TopicStat & { responseMsSum: number; responseMsCount: number }
  >();
  for (const q of full) {
    const t = topicMap.get(q.topic) ?? {
      topic: q.topic,
      totalQuestions: 0,
      answeredQuestions: 0,
      attempts: 0,
      correctCount: 0,
      accuracy: null,
      avgResponseMs: null,
      responseMsSum: 0,
      responseMsCount: 0,
    };
    t.totalQuestions += 1;
    if (q.attempts > 0) t.answeredQuestions += 1;
    t.attempts += q.attempts;
    t.correctCount += q.correctCount;
    const p = stats.get(q.id);
    if (p) {
      t.responseMsSum += p.responseMsSum;
      t.responseMsCount += p.responseMsCount;
    }
    topicMap.set(q.topic, t);
  }
  const topicStats: TopicStat[] = [...topicMap.values()].map((t) => ({
    topic: t.topic,
    totalQuestions: t.totalQuestions,
    answeredQuestions: t.answeredQuestions,
    attempts: t.attempts,
    correctCount: t.correctCount,
    accuracy: t.attempts > 0 ? Math.round((t.correctCount / t.attempts) * 100) : null,
    avgResponseMs:
      t.responseMsCount > 0 ? Math.round(t.responseMsSum / t.responseMsCount) : null,
    responseMsSum: t.responseMsSum,
    responseMsCount: t.responseMsCount,
  }));

  const latest = state.diagnostics[state.diagnostics.length - 1];
  const { streakDays, todayCount } = summarizeStudyDays(
    state.attempts.map((a) => a.answeredAt),
  );
  return {
    totalQuestions: bank.length,
    totalAttempts: state.attempts.length,
    totalCorrect,
    answeredQuestionCount: full.filter((q) => q.attempts > 0).length,
    flaggedCount: flaggedIds.size,
    mockExamCount: state.mockExams.length,
    mockExamHistory: [...state.mockExams]
      .reverse()
      .slice(0, 20)
      .map((r) => ({
        id: r.id,
        totalQuestions: r.totalQuestions,
        correctCount: r.correctCount,
        elapsedSec: r.elapsedSec,
        takenAt: r.takenAt,
      })),
    questions,
    topicStats,
    diagnosticCount: state.diagnostics.length,
    latestDiagnostic: latest
      ? {
          totalQuestions: latest.totalQuestions,
          correctCount: latest.correctCount,
          takenAt: latest.takenAt,
        }
      : null,
    streakDays,
    todayCount,
  };
}

type AnswerInput = {
  questionId: string;
  chosenIndex: number;
  responseMs?: number | null;
};

function appendAttempts(
  answers: AnswerInput[],
  mode: string,
  bank: QuestionData[],
): { recorded: number; correctCount: number; details: MockAnswerDetail[] } {
  const byId = new Map(bank.map((q) => [q.id, q]));
  const state = loadState();
  const now = new Date().toISOString();
  let correctCount = 0;
  const details: MockAnswerDetail[] = [];
  for (const a of answers) {
    const q = byId.get(a.questionId);
    if (!q) continue;
    const correct = q.correctIndex === a.chosenIndex;
    if (correct) correctCount += 1;
    const responseMs =
      a.responseMs !== undefined && a.responseMs !== null && a.responseMs >= 0
        ? Math.round(a.responseMs)
        : null;
    state.attempts.push({
      id: state.nextAttemptId++,
      questionId: a.questionId,
      chosenIndex: a.chosenIndex,
      correct,
      answeredAt: now,
      responseMs,
      mode,
    });
    details.push({
      questionId: a.questionId,
      chosenIndex: a.chosenIndex,
      correct,
      responseMs,
    });
  }
  saveState(state);
  return { recorded: details.length, correctCount, details };
}

export const api = {
  // The static bank is bundled, so seeding/importing are no-ops kept for
  // interface compatibility with the prototype client.
  async seedQuestions(_args: { questions: unknown[] }): Promise<{ seeded: number }> {
    return { seeded: 0 };
  },

  async importProductionQuestions(_args: Record<string, never>): Promise<{
    imported: number;
    totalProduction: number;
    totalQuestions: number;
  }> {
    const bank = await loadBank();
    return {
      imported: 0,
      totalProduction: bank.filter((q) => q.chapter !== "sample").length,
      totalQuestions: bank.length,
    };
  },

  async getHome(_args: Record<string, never>): Promise<HomeResponse> {
    return buildHome();
  },

  async getSessionQuestions(args: {
    ids: string[];
  }): Promise<{ questions: QuestionWithProgress[] }> {
    const bank = await loadBank();
    const state = loadState();
    const { stats } = foldProgress(state.attempts);
    const flaggedIds = new Set(state.flags);
    const byId = new Map(bank.map((q) => [q.id, q]));
    const questions = args.ids
      .map((id) => byId.get(id))
      .filter((q): q is QuestionData => q !== undefined)
      .map((q) => withProgress(q, stats.get(q.id), flaggedIds.has(q.id)));
    return { questions };
  },

  async setFlag(args: {
    questionId: string;
    flagged: boolean;
  }): Promise<{ flagged: boolean }> {
    const bank = await loadBank();
    if (!bank.some((q) => q.id === args.questionId)) {
      throw new Error(`setFlag: unknown question ${args.questionId}`);
    }
    const state = loadState();
    const set = new Set(state.flags);
    if (args.flagged) {
      set.add(args.questionId);
    } else {
      set.delete(args.questionId);
    }
    state.flags = [...set];
    saveState(state);
    return { flagged: args.flagged };
  },

  async recordAnswer(args: AnswerInput & { mode?: string }): Promise<{
    correct: boolean;
    correctIndex: number;
  }> {
    const bank = await loadBank();
    const q = bank.find((x) => x.id === args.questionId);
    if (!q) {
      throw new Error(`recordAnswer: unknown question ${args.questionId}`);
    }
    appendAttempts(
      [{ questionId: args.questionId, chosenIndex: args.chosenIndex, responseMs: args.responseMs }],
      args.mode ?? "practice",
      bank,
    );
    return { correct: q.correctIndex === args.chosenIndex, correctIndex: q.correctIndex };
  },

  async recordExamAnswers(args: {
    answers: AnswerInput[];
    mode?: string;
  }): Promise<{ recorded: number }> {
    const bank = await loadBank();
    const { recorded } = appendAttempts(args.answers, args.mode ?? "exam", bank);
    return { recorded };
  },

  async recordMockExam(args: {
    answers: AnswerInput[];
    totalQuestions: number;
    elapsedSec: number;
  }): Promise<{ recorded: number; correctCount: number }> {
    const bank = await loadBank();
    const { recorded, correctCount, details } = appendAttempts(
      args.answers,
      "mock",
      bank,
    );
    const state = loadState();
    state.mockExams.push({
      id: state.nextMockId++,
      totalQuestions: args.totalQuestions,
      correctCount,
      elapsedSec: args.elapsedSec,
      takenAt: new Date().toISOString(),
      answers: details,
    });
    saveState(state);
    return { recorded, correctCount };
  },

  // Stores one completed diagnostic run. The client grades answers through
  // recordAnswer as it goes (immediate feedback), so this only persists the
  // run summary + per-question detail used by the feedback generator.
  async recordDiagnostic(args: {
    answers: MockAnswerDetail[];
    totalQuestions: number;
  }): Promise<{ recorded: boolean }> {
    const state = loadState();
    state.diagnostics.push({
      id: state.nextDiagnosticId++,
      totalQuestions: args.totalQuestions,
      correctCount: args.answers.filter((a) => a.correct).length,
      takenAt: new Date().toISOString(),
      answers: args.answers,
    });
    saveState(state);
    return { recorded: true };
  },

  async resetProgress(_args: Record<string, never>): Promise<{ ok: true }> {
    resetState();
    return { ok: true as const };
  },

  async recentAttempts(args: { limit?: number }): Promise<{
    attempts: Array<{
      id: number;
      questionId: string;
      chosenIndex: number;
      correct: boolean;
      answeredAt: string;
      responseMs: number | null;
    }>;
  }> {
    const state = loadState();
    const limit = args.limit ?? 20;
    return {
      attempts: [...state.attempts]
        .reverse()
        .slice(0, limit)
        .map((a) => ({
          id: a.id,
          questionId: a.questionId,
          chosenIndex: a.chosenIndex,
          correct: a.correct,
          answeredAt: a.answeredAt,
          responseMs: a.responseMs,
        })),
    };
  },
};
