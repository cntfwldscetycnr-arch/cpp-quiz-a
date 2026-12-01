// Smoke test of the static build in happy-dom: loads the real dist/ over
// HTTP, then drives the UI (home -> restore attempt -> diagnostic x20 ->
// feedback panel -> stats-tab standing feedback, free-tier gating,
// purchase-button unlock -> mock start, dev reset -> locked again).
// Purchases run in the preview fallback (no native platform / no
// RevenueCat key), which is exactly the path this environment can cover;
// the native RevenueCat path is verified by typecheck + code review and
// gets its real run in step 3 (Codemagic / TestFlight).
import { Window } from "happy-dom";

const BASE = "http://localhost:4173/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const window = new Window({ url: BASE });
const { document } = window;

// Load the page HTML and its module script manually (happy-dom does not
// execute module scripts fetched from the page on its own in this setup).
const html = await (await fetch(BASE)).text();
document.write(html);
await window.happyDOM.waitUntilComplete();

const scriptSrc = [...document.querySelectorAll("script")].find((s) =>
  (s.getAttribute("src") ?? "").endsWith(".js"),
)?.getAttribute("src");
if (!scriptSrc) throw new Error("bundle script tag not found");
const js = await (await fetch(new URL(scriptSrc, BASE))).text();
// Execute the bundle in the window context.
const runInWindow = new window.Function(js);
runInWindow.call(window);

const results = [];
function check(name, cond) {
  results.push(`${cond ? "PASS" : "FAIL"}: ${name}`);
  if (!cond) process.exitCode = 1;
}
function bodyText() {
  return document.body.innerText ?? document.body.textContent ?? "";
}
async function waitForText(text, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (bodyText().includes(text)) return;
    await sleep(200);
  }
  throw new Error(`timeout waiting for text: ${text}\n--- body ---\n${bodyText().slice(0, 800)}`);
}
function clickButtonByText(text) {
  const b = [...document.querySelectorAll("button")].find(
    (x) => (x.innerText ?? x.textContent ?? "").includes(text) && !x.disabled,
  );
  if (!b) throw new Error(`button not found/enabled: ${text}`);
  b.click();
}

// --- Home ---
await waitForText("実力診断（無料");
check("home shows diagnostic card", true);
check("home hero shows 1103 production questions", bodyText().includes("1103"));
check("mock gated while locked", bodyText().includes("全問解放で利用できます"));
check("unlock card visible", bodyText().includes("全問解放する（価格は準備中）"));

// --- Restore attempt while locked (preview fallback path) ---
clickButtonByText("購入を復元する");
await waitForText("復元は利用できません");
check("restore button enabled and reports preview fallback", true);
check("still locked after failed restore", bodyText().includes("全問解放で利用できます"));

// --- Diagnostic: 20 questions ---
clickButtonByText("実力診断（無料");
await waitForText("1 / 20");
for (let i = 0; i < 20; i++) {
  const choice = [...document.querySelectorAll("button")].find((x) =>
    (x.getAttribute("aria-label") ?? "").startsWith("選択肢"),
  );
  if (!choice) throw new Error(`no choice at question ${i + 1}`);
  choice.click();
  await sleep(60);
  clickButtonByText(i === 19 ? "結果を見る" : "次の問題へ");
  await sleep(60);
}
await waitForText("実力診断の結果");
check("diagnostic result screen reached", true);
await waitForText("次にやるべきこと");
check("feedback panel with do-next section shown", true);
check(
  "feedback has no AI wording",
  !bodyText().includes("AIフィードバック") && !bodyText().includes("AIが分析"),
);

// --- Persisted state ---
const stored = JSON.parse(window.localStorage.getItem("cpp-b-app-state-v1"));
check("attempts recorded = 20", stored.attempts.length === 20);
check(
  "all attempts carry numeric responseMs",
  stored.attempts.every((a) => typeof a.responseMs === "number"),
);
check(
  "attempt mode recorded as diagnostic",
  stored.attempts.every((a) => a.mode === "diagnostic"),
);
check(
  "diagnostic run stored with 20 answer details",
  stored.diagnostics.length === 1 && stored.diagnostics[0].answers.length === 20,
);

// --- Stats tab: standing feedback from cumulative stats ---
clickButtonByText("ホームに戻る");
await waitForText("章を選んで解く");
clickButtonByText("成績");
await waitForText("章別の成績");
check(
  "stats tab shows standing feedback panel",
  bodyText().includes("学習フィードバック") || bodyText().includes("次にやるべきこと"),
);
clickButtonByText("ホーム");
await waitForText("章を選んで解く");

// --- Free chapter limit ---
const chapterBtn = [...document.querySelectorAll("button")].find((x) =>
  (x.getAttribute("aria-label") ?? "").includes("演習モードで解く"),
);
chapterBtn.click();
await sleep(600);
const m = bodyText().match(/1 \/ (\d+)/);
check("free chapter practice limited to 5", m !== null && Number(m[1]) === 5);
const quitBtn = [...document.querySelectorAll("button")].find(
  (x) => x.getAttribute("aria-label") === "演習をやめる",
);
quitBtn.click();
await sleep(400);

// --- Purchase-button unlock (preview fallback) -> mock starts ---
await waitForText("全問解放する（価格は準備中）");
clickButtonByText("全問解放する（価格は準備中）");
await sleep(300);
check("unlock reflected on home", bodyText().includes("全問・全モードが解放されています"));
check(
  "dev override persisted for preview unlock",
  window.localStorage.getItem("cpp-b-dev-unlock-v1") === "1",
);
clickButtonByText("本番モード（模試）");
await waitForText("残り時間");
check("mock exam starts after unlock", true);

// --- Abort mock, dev reset -> locked again ---
const abortBtn = [...document.querySelectorAll("button")].find(
  (x) => x.getAttribute("aria-label") === "本番モード（模試）を中断する",
);
if (!abortBtn) throw new Error("mock abort button not found");
abortBtn.click();
await sleep(300);
clickButtonByText("中断して破棄する");
await waitForText("章を選んで解く");
clickButtonByText("開発用：無料状態に戻す");
await sleep(300);
check("dev reset locks the app again", bodyText().includes("全問解放で利用できます"));
check(
  "dev override cleared after reset",
  window.localStorage.getItem("cpp-b-dev-unlock-v1") === null,
);

console.log(results.join("\n"));
await window.happyDOM.close();
process.exit(process.exitCode ?? 0);
