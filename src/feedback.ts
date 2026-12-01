// Rule-based study feedback (SPEC-options.md「フィードバック仕様」).
//
// Pure functions: aggregated stats in, prioritised advice out. This is a
// deterministic analysis of the user's own answer data — no machine
// learning is involved, and the copy neither says nor implies otherwise;
// it simply states where the user stands, what to do next and what can
// wait, based on accuracy and answer time.
//
// Step 2 (full implementation):
// - mergeRunStats() folds a just-finished run (diagnostic / mock) into
//   the cumulative chapter/topic stats, so the feedback shown on the
//   result screen already includes the run the user has just completed.
// - Wording rules follow the spec's three-part structure:
//   1. headline — overall accuracy vs the 70% yardstick (not an official
//      pass line; the panel copy says so)
//   2. doNext (max 3) — weakest chapters/topics with a real sample,
//      "slow and wrong" topics (understanding gaps), "fast and wrong"
//      topics (hasty mistakes), and for mock exams unanswered questions
//      and time pressure
//   3. canWait (max 2) — stable high-accuracy chapters, untouched ranges,
//      comfortable time usage
// - Topics/chapters with too few attempts are treated as "not enough
//   data to judge" instead of being named as weaknesses.

export type FeedbackChapterInput = {
  chapter: string;
  chapterName: string;
  totalQuestions: number;
  answeredQuestions: number;
  attempts: number;
  correctCount: number;
  accuracy: number | null;
};

export type FeedbackTopicInput = {
  topic: string;
  attempts: number;
  correctCount: number;
  accuracy: number | null;
  avgResponseMs: number | null;
  // Raw answer-time aggregates (api.ts provides them). Optional so
  // hand-built inputs still work; merging falls back to the average.
  responseMsSum?: number;
  responseMsCount?: number;
};

export type Feedback = {
  // One-line summary of where the user stands.
  headline: string;
  // "次にやるべきこと" — concrete, named, at most 3.
  doNext: string[];
  // "今はやらなくていいこと" — concrete, named, at most 2.
  canWait: string[];
};

// One answered question of a finished run, with the bank metadata the
// aggregation needs.
export type RunAnswerInput = {
  chapter: string;
  chapterName: string;
  topic: string;
  correct: boolean;
  responseMs: number | null;
  // True when this question had no recorded attempts before this run
  // (drives the chapters' answeredQuestions counter).
  firstAttemptOnQuestion: boolean;
};

const PASS_YARDSTICK_PCT = 70;
// Topics/chapters need a minimum sample before we judge them.
const MIN_ATTEMPTS = 3;
// Answer-time signals (per question, milliseconds).
const SLOW_MS = 90_000;
const FAST_MS = 20_000;

function pct(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.round((part / whole) * 100);
}

function accuracyOf(attempts: number, correctCount: number): number | null {
  return attempts > 0 ? Math.round((correctCount / attempts) * 100) : null;
}

// Folds one finished run into cumulative chapter/topic stats. The result
// is what the result-screen feedback should be generated from, so the
// run the user has just completed is reflected immediately instead of
// only from the next run onward.
export function mergeRunStats(input: {
  chapters: FeedbackChapterInput[];
  topics: FeedbackTopicInput[];
  run: RunAnswerInput[];
}): { chapters: FeedbackChapterInput[]; topics: FeedbackTopicInput[] } {
  const chapters = input.chapters.map((c) => ({ ...c }));
  const chapterByKey = new Map(chapters.map((c) => [c.chapter, c]));
  const topics = input.topics.map((t) => ({
    ...t,
    responseMsSum: t.responseMsSum ?? 0,
    responseMsCount: t.responseMsCount ?? 0,
  }));
  const topicByName = new Map(topics.map((t) => [t.topic, t]));

  for (const answer of input.run) {
    let chapter = chapterByKey.get(answer.chapter);
    if (!chapter) {
      chapter = {
        chapter: answer.chapter,
        chapterName: answer.chapterName,
        totalQuestions: 0,
        answeredQuestions: 0,
        attempts: 0,
        correctCount: 0,
        accuracy: null,
      };
      chapters.push(chapter);
      chapterByKey.set(answer.chapter, chapter);
    }
    chapter.attempts += 1;
    if (answer.correct) chapter.correctCount += 1;
    if (answer.firstAttemptOnQuestion) chapter.answeredQuestions += 1;

    let topic = topicByName.get(answer.topic);
    if (!topic) {
      topic = {
        topic: answer.topic,
        attempts: 0,
        correctCount: 0,
        accuracy: null,
        avgResponseMs: null,
        responseMsSum: 0,
        responseMsCount: 0,
      };
      topics.push(topic);
      topicByName.set(answer.topic, topic);
    }
    topic.attempts += 1;
    if (answer.correct) topic.correctCount += 1;
    if (answer.responseMs !== null && answer.responseMs >= 0) {
      topic.responseMsSum += answer.responseMs;
      topic.responseMsCount += 1;
    }
  }

  for (const c of chapters) c.accuracy = accuracyOf(c.attempts, c.correctCount);
  for (const t of topics) {
    t.accuracy = accuracyOf(t.attempts, t.correctCount);
    t.avgResponseMs =
      t.responseMsCount > 0 ? Math.round(t.responseMsSum / t.responseMsCount) : null;
  }
  return { chapters, topics };
}

export function buildFeedback(input: {
  context: "diagnostic" | "mock";
  totalQuestions: number;
  correctCount: number;
  chapters: FeedbackChapterInput[];
  topics: FeedbackTopicInput[];
  // Mock-exam material (spec: total time used and unanswered count).
  unansweredCount?: number;
  elapsedSec?: number;
  timeLimitSec?: number;
  timedOut?: boolean;
}): Feedback {
  const {
    context,
    totalQuestions,
    correctCount,
    chapters,
    topics,
    unansweredCount = 0,
    elapsedSec,
    timeLimitSec,
    timedOut = false,
  } = input;
  const scorePct = pct(correctCount, totalQuestions);

  const headline =
    scorePct >= PASS_YARDSTICK_PCT
      ? `正答率は${scorePct}%で、目安ライン（${PASS_YARDSTICK_PCT}%）を上回っています。弱点を潰せば安定して得点できる位置です。`
      : `正答率は${scorePct}%で、目安ライン（${PASS_YARDSTICK_PCT}%）まであと${PASS_YARDSTICK_PCT - scorePct}ポイントです。下の優先順位どおりに絞って取り組むのが近道です。`;

  const totalAttempts = chapters.reduce((sum, c) => sum + c.attempts, 0);

  // Weakest chapters with a real sample.
  const judgedChapters = chapters
    .filter((c) => c.accuracy !== null && c.attempts >= MIN_ATTEMPTS)
    .sort((a, b) => (a.accuracy ?? 0) - (b.accuracy ?? 0));
  const weakChapters = judgedChapters.filter((c) => (c.accuracy ?? 100) < 60);

  // Answer-time signals at topic level.
  const timedTopics = topics.filter(
    (t) => t.accuracy !== null && t.attempts >= MIN_ATTEMPTS && t.avgResponseMs !== null,
  );
  const byAccuracy = (a: FeedbackTopicInput, b: FeedbackTopicInput) =>
    (a.accuracy ?? 0) - (b.accuracy ?? 0);
  const slowWrong = timedTopics
    .filter((t) => (t.avgResponseMs ?? 0) >= SLOW_MS && (t.accuracy ?? 100) < 70)
    .sort(byAccuracy)[0];
  const fastWrong = timedTopics
    .filter((t) => (t.avgResponseMs ?? Infinity) <= FAST_MS && (t.accuracy ?? 100) < 70)
    .sort(byAccuracy)[0];
  // Weakest topic overall (enough attempts), regardless of answer time.
  const weakestTopic = topics
    .filter((t) => t.accuracy !== null && t.attempts >= MIN_ATTEMPTS && (t.accuracy ?? 100) < 70)
    .sort(byAccuracy)[0];

  const doNext: string[] = [];
  const pushDoNext = (item: string | null) => {
    if (item && doNext.length < 3 && !doNext.includes(item)) doNext.push(item);
  };

  // Mock exams: unanswered questions are the most concrete loss.
  if (context === "mock" && unansweredCount > 0) {
    pushDoNext(
      `未回答が${unansweredCount}問ありました。分からない問題も仮の答えを選んでから次へ進むと、得点の取りこぼしを減らせます。`,
    );
  }

  pushDoNext(
    weakChapters[0]
      ? `「${weakChapters[0].chapterName}」の正答率は${weakChapters[0].accuracy}%です。まずこの章の間違えた問題を復習し、解説を読み直してから解き直してください。`
      : null,
  );

  pushDoNext(
    slowWrong
      ? `「${slowWrong.topic}」は時間をかけても間違えています（平均${Math.round((slowWrong.avgResponseMs ?? 0) / 1000)}秒・正答率${slowWrong.accuracy}%）。暗記ではなく、考え方そのものを解説で確認してください。`
      : null,
  );

  pushDoNext(
    weakestTopic && weakestTopic.topic !== slowWrong?.topic && weakestTopic.topic !== fastWrong?.topic
      ? `知識ポイントでは「${weakestTopic.topic}」が最も低く、正答率${weakestTopic.accuracy}%です。このポイントの問題をまとめて解き直してください。`
      : null,
  );

  pushDoNext(
    fastWrong && fastWrong.topic !== slowWrong?.topic
      ? `「${fastWrong.topic}」は短時間で間違えています（平均${Math.round((fastWrong.avgResponseMs ?? 0) / 1000)}秒・正答率${fastWrong.accuracy}%）。早合点の可能性があります。選択肢を最後まで読むことを意識してください。`
      : null,
  );

  pushDoNext(
    weakChapters[1]
      ? `「${weakChapters[1].chapterName}」も正答率${weakChapters[1].accuracy}%と低めです。最優先の章の次に取り組んでください。`
      : null,
  );

  // Mock exams: running out of time without unanswered questions means
  // the time went into deliberation — point at pacing, not coverage.
  if (
    context === "mock" &&
    unansweredCount === 0 &&
    timeLimitSec !== undefined &&
    elapsedSec !== undefined &&
    (timedOut || elapsedSec >= timeLimitSec * 0.95)
  ) {
    pushDoNext(
      "制限時間いっぱいまで使っています。1問に長く迷う問題はチェックを付けて先へ進み、見直しの時間を残す配分を試してください。",
    );
  }

  if (doNext.length === 0) {
    if (totalAttempts > 0 && judgedChapters.length === 0 && timedTopics.length === 0) {
      // Some answers exist but no chapter/topic has a judgeable sample.
      doNext.push(
        "まだ回答数が少ないため、弱点の判定材料が不足しています。各章の演習で回答を増やすと、優先順位がより正確に出るようになります。",
      );
    } else {
      doNext.push(
        context === "diagnostic"
          ? "まずは各章の演習で回答数を増やしてください。データが貯まると、弱点の判定がより正確になります。"
          : "目立った弱点は見当たりません。間違えた問題の復習を続けてください。",
      );
    }
  }

  const canWait: string[] = [];
  const strongChapters = chapters
    .filter((c) => c.accuracy !== null && c.attempts >= MIN_ATTEMPTS && (c.accuracy ?? 0) >= 80)
    .sort((a, b) => (b.accuracy ?? 0) - (a.accuracy ?? 0));
  for (const c of strongChapters) {
    if (canWait.length >= 2) break;
    canWait.push(
      `「${c.chapterName}」は正答率${c.accuracy}%で安定しています。今は時間を割かず、弱点の章を優先して問題ありません。`,
    );
  }
  if (
    context === "mock" &&
    canWait.length < 2 &&
    timeLimitSec !== undefined &&
    elapsedSec !== undefined &&
    unansweredCount === 0 &&
    elapsedSec <= timeLimitSec * 0.8
  ) {
    canWait.push(
      "時間配分は問題ありません。制限時間に余裕を持って解き終えられています。",
    );
  }
  const untouched = chapters.filter((c) => c.attempts === 0);
  if (untouched.length > 0 && canWait.length < 2) {
    canWait.push(
      `未挑戦の範囲（${untouched.map((c) => c.chapterName).slice(0, 3).join("、")}${untouched.length > 3 ? " ほか" : ""}）は、弱点が見えてから順に手をつければ十分です。`,
    );
  }

  return { headline, doNext, canWait };
}
