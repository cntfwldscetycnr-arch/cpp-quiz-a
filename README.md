# CPP A級問題集アプリ 静的ビルド版（ストア版の本体）

> **A級版について（2026-12-01 分岐）**: このプロジェクトは B級版
> （`../app/app-static/`）から分岐した A級専用アプリ。問題データは A級
> 1,103問（`~/workspace/cpp-app/questions/questions-a.json`、生成元は
> `../questions/convert-a-grade.py`）。bundle ID は `jp.cppquiz.cppa`、
> IAP 商品ID は `jp.cppquiz.cppa.full_unlock`。
> 未確定事項: ①A級の公式試験形式（模試は B級の90問/87分を仮置き）
> ②RevenueCat の A級用 API キー（未発行、`src/purchases-config.ts` は空）
> ③App Store Connect の A級アプリID（未作成、`codemagic.yaml` はプレースホルダ）。
> 以降の本文は B級版の開発記録をそのまま残したもの（cppb 等の記述は B級版の履歴）。

# CPP B級問題集アプリ 静的ビルド版（ストア版の本体）

試作アーティファクト（slug: cpp-bji-wen-ti-ji-apurishi-zuo）のクライアントを土台に、
サーバーRPC依存を排除し、問題データ同梱・完全オフラインで動く静的ビルドにしたもの。
設計の前提は `../apple-first-validation.md`（条件付きGo）と
`../SPEC-options.md` の「フリーミアム設計（実力診断ファネル）」（2026-11-27 採用）。

## 構成

- `src/App.tsx` — 試作からコピーした UI 本体＋土台機能の追加（下記）
- `src/api.ts` — データ層のローカル実装。試作の RPC と同じメソッド名・引数・戻り値の形を保ち、
  問題は同梱 JSON から、進捗は localStorage から読み書きする
- `src/questions-data.ts` — 問題バンクの読み込み（`public/questions.json` を相対 fetch。
  Capacitor 内ではアプリ同梱資産として解決される）
- `src/localStore.ts` — 端末内永続化（回答記録・チェック・模試結果・診断結果）
- `src/entitlement.ts` — 解放フラグの窓口（工程2で RevenueCat 連動に差し替え済み。下記）
- `src/purchases.ts` — RevenueCat（`@revenuecat/purchases-capacitor`）のラッパー。
  購入・復元・購入状態の判定と、解放状態の端末内キャッシュを担う
- `src/purchases-config.ts` — APIキー・商品ID・エンタイトルメントIDのプレースホルダ
  （実値はユーザーのアカウント発行後にここへ入れる）
- `src/feedback.ts` — ルールベースのフィードバック文面生成（純粋関数）＋今回分の成績マージ
- `capacitor.config.json` — Capacitor 設定（appId はプレースホルダ `jp.cppquiz.cppb`、webDir は `dist`）
- `ios/` — `cap add ios` で生成した iOS プロジェクト（RevenueCat プラグインは Package.swift に組み込み済み）
- `src/reminder.ts` — 学習リマインダ（工程3で追加）。`@capacitor/local-notifications` で
  毎日指定時刻にローカル通知。設定は端末内保存、Webプレビューでは無効化される
- `codemagic.yaml` — Codemagic ビルド設定（工程3で実配線済み・未実行）。
  ワークフローは2本: `ios-simulator-check`（署名なしコンパイル確認、Apple有料登録不要）と
  `ios-workflow`（署名→TestFlight自動提出）。署名は App Store Connect 連携
  （名前 `codemagic-app-store-connect`）による自動発行を前提とする
- `public/questions.json` — 本番問題1,472問（`~/workspace/cpp-app/questions/questions.json` のコピー。
  サンプル10問は `src/sampleQuestions.ts` に内蔵され、合計1,482問）

## 工程1で組み込んだ土台（2026-11-27）

- データ層のローカル化と静的ビルド（`bun run build` → `dist/`、Capacitor の webDir になる想定）
- 回答時間の記録: 回答記録に `responseMs`（表示→回答確定）と `mode` を保存。
  模試は「最初に選択した時点」の時間を保持し、提出時に一括保存される
- 実力診断モード: 全範囲から形式ミックスで20問（模試比率を按分）。無料で実施でき、
  結果画面にフィードバックパネルと解放への導線を表示する
- フィードバック: 診断・模試の結果画面に表示。正答率と回答時間から
  「次にやるべきこと／今はやらなくていいこと」を提示する（文面ルールの本実装・調整は工程2）
- 解放フラグによるゲート: 無料では章別・形式別は各プール先頭5問まで、
  模試とランダム10題は解放後のみ。復習系（間違えた問題・チェック）は無料のまま

## ビルドと動作確認

```sh
bun install
bun run typecheck   # 型チェック
bun run build       # dist/ を生成（index.html + main.js + main.css + questions.json）
python3 -m http.server 4173 --directory dist   # ローカル確認用
```

自動スモークテスト（happy-dom で実 UI を操作）: `smoke.mjs`
（要: 別ディレクトリで `bun add happy-dom` し、dist を 4173 番で配信した状態で実行）

Capacitor の同期: `bun run build` のあと `bun x cap sync`
（`ios/App/App/public/` に dist と問題 JSON がコピーされる）

2026-11-27 工程1の確認結果: 型チェック通過、ビルド成功、スモークテスト14項目すべてパス
（ホーム表示／診断20問完走／フィードバック表示／回答時間の保存／無料枠5問制限／解放後の模試開始）。

## 工程2で実施したこと（2026-11-27）

- **Capacitor 統合**: `capacitor.config.json`（appId `jp.cppquiz.cppb` はプレースホルダ）を置き、
  `cap add ios` と `cap sync` を Linux 上で完走。iOS プロジェクトの Bundle ID・表示名の整合、
  問題 JSON 1,472問のアプリ内同梱、RevenueCat プラグインの Package.swift 組み込みまで確認。
  コンパイル（Xcode ビルド）は工程3（Codemagic）。`codemagic.yaml` の雛形を用意済み
- **IAP 接続（コード側）**: `purchases.ts` が RevenueCat SDK をラップし、購入
  （Offerings から商品パッケージを特定 → purchasePackage）、復元（restorePurchases）、
  購入済み判定（CustomerInfo の `full_access` エンタイトルメント）を実装。
  `entitlement.ts` はその窓口に差し替え、開発用トグルの「タップで解放」は削除した。
  APIキー／商品ID は `purchases-config.ts` のプレースホルダで、キーが無い環境
  （Web プレビュー等）では購入ボタンが開発用オーバーライドで境界確認だけできる
  フォールバックになる。キーが入ったストアビルドでは自己解放の経路は存在しない
- **フィードバック本実装**: `mergeRunStats()` で今回の回答分を累計統計へマージしてから
  生成するよう変更（診断・模試とも）。文面ルールは仕様の3部構成に沿って拡充
  （最弱の知識ポイント、模試の未回答数・時間切れの材料、母数不足は「判定材料が不足」と扱う）。
  成績タブへの常設表示も追加（回答10回以上で表示）

2026-11-27 工程2の確認結果: 型チェック通過、ビルド成功、スモークテスト20項目すべてパス
（工程1の14項目＋復元ボタンのフォールバック応答／成績タブの常設フィードバック／
購入ボタンでの解放と開発用リセットでの再ロック）。`mergeRunStats` 単体の確認でも、
今回分を入れる前は汎用文だったフィードバックが、章名・ポイント名を挙げる文面に
変わることを確認済み。ネイティブ環境での RevenueCat 実購入は工程3（TestFlight）で検証する。

## 工程3で実施したこと（2026-11-28）

- **codemagic.yaml の実配線**: App Store Connect 連携による自動署名
  （fetch-signing-files → keychain → use-profiles）、ビルド番号の自動繰り上げ、
  .ipa 作成、TestFlight 自動提出までを配線。加えて、Apple Developer 有料登録なしで
  Mac 実機コンパイルだけを確認できる `ios-simulator-check` ワークフローを新設
- **iOS プロジェクト整合の最終確認**: Bundle ID `jp.cppquiz.cppb` が
  capacitor.config.json / Xcode プロジェクト / codemagic.yaml / purchases-config の
  商品IDで一致。表示名「CPP B級 問題集」も Info.plist と一致。
  型チェック・静的ビルド・`cap sync` を再実行し、問題JSON 1,472問の同梱を再確認
- **学習リマインダの実装**（審査対策のネイティブ補強）: `src/reminder.ts` ＋
  成績タブ内の設定UI（オン/オフと通知時刻）。`@capacitor/local-notifications` 8.3.1 を
  Package.swift への組み込みまで確認。スモークテスト20項目すべてパス（回帰なし）
- **ユーザー手順書**を作成: `../stage3-user-steps.md`
  （アカウント開設→コンパイル確認→Apple登録→IAP/RevenueCat設定→TestFlight の全手順と
  ビルド前チェックリスト）

## Git リポジトリと push 手順（2026-11-29 整備）

- このフォルダは Git リポジトリ化済み（`main` ブランチ、初期コミット済み）。
  `.gitignore` で `node_modules/` と `dist/` を除外し、iOS 側の生成物は
  `ios/.gitignore`（Capacitor 生成）で除外している。Xcode プロジェクト・
  Package.swift・ソース・`public/questions.json` は追跡対象
- push 先はまだ未設定。ユーザーが GitHub で **プライベート** リポジトリを作成したら、
  下記でリモートを登録して push する（この作業は Muse 側でも代行できる）:

```sh
cd ~/workspace/cpp-app/app/app-static
git remote add origin https://github.com/<GitHubユーザー名>/<リポジトリ名>.git
git push -u origin main
```

- リポジトリ名は任意（例: `cpp-b-app`）。**必ずプライベートにすること**
  （問題データとアプリの全ソースが入っているため）

## 残っていること（すべてユーザー側アカウント待ち）

- 実ビルドの実行には Codemagic アカウントと Git リポジトリ連携が前提。
  Git 化は完了したが、環境内に Codemagic / Apple / RevenueCat の
  認証情報は存在しないため、実ビルドはここでブロックされている。
  手順は `../stage3-user-steps.md` の第1段階（無料）から順に実施する
- ユーザー側の手続き: Apple Developer 登録（年12,800円）、App Store Connect でのアプリ登録と
  非消耗型 IAP 商品（`jp.cppquiz.cppb.full_unlock`）の登録、RevenueCat アカウント開設と
  プロジェクト作成（エンタイトルメント `full_access`、商品と Offerings の設定）、
  iOS 用 APIキーの発行 → `src/purchases-config.ts` へ記入。価格は未決定
- ネイティブでの RevenueCat 実購入・復元、リマインダ通知の実走確認は TestFlight で行う
- appId（Bundle ID）`jp.cppquiz.cppb` はプレースホルダ。App Store Connect の登録と一致させること
