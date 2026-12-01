// Question bank for the static (offline) build.
//
// The production bank (1,103 questions) ships as a bundled asset
// (public/questions.json, copied next to index.html at build time) and is
// fetched once from a relative URL — inside Capacitor this resolves against
// the app bundle, so the whole bank is available fully offline. The
// 10-question sample set stays compiled in (sampleQuestions.ts), mirroring
// the prototype where samples were seeded first and the production bank
// appended after them.

import { SAMPLE_QUESTIONS } from "./sampleQuestions";

export type QuestionData = {
  id: string;
  topic: string;
  difficulty: string;
  stem: string;
  choices: string[];
  correctIndex: number;
  explanation: string;
  chapter: string;
  chapterName: string;
  format: string;
};

let bankPromise: Promise<QuestionData[]> | null = null;

function sampleBank(): QuestionData[] {
  return SAMPLE_QUESTIONS.map((q) => ({
    ...q,
    chapter: "sample",
    chapterName: "サンプル問題",
    format: "正誤選択",
  }));
}

export function loadBank(): Promise<QuestionData[]> {
  if (!bankPromise) {
    bankPromise = (async () => {
      const res = await fetch("./questions.json");
      if (!res.ok) {
        throw new Error(`questions.json の読み込みに失敗しました (${res.status})`);
      }
      const raw = (await res.json()) as Array<
        QuestionData & { sourceFile?: string }
      >;
      const production: QuestionData[] = raw.map((q) => ({
        id: q.id,
        topic: q.topic,
        difficulty: q.difficulty,
        stem: q.stem,
        choices: q.choices,
        correctIndex: q.correctIndex,
        explanation: q.explanation,
        chapter: q.chapter,
        chapterName: q.chapterName,
        format: q.format,
      }));
      // Same order as the prototype DB: samples first, then production.
      return [...sampleBank(), ...production];
    })();
  }
  return bankPromise;
}
