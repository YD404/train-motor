# 乗車モーター音・車内LED（ride/）

路線上の列車を現在時刻のダイヤに沿って走行させ、位置・加減速に同期したモーター音（`../src/dsp/physics-kernel.js` + `../src/profiles.js`）と車内2段式LEDを表示するHTMLシステムです。

## 起動

リポジトリルートで静的サーバーを立て、`ride/index.html` を開きます。

```sh
python3 -m http.server 8000
# http://localhost:8000/ride/
```

## 時刻表データと路線拡張

現在はJR東日本公式デジタル時刻表（2026年12月号ダイヤ）のデータを収録しています。現行の稼働区間は東海道線（東京〜熱海）ですが、高崎線・宇都宮線の平日・土休日データも同一スキーマで保持しています。

路線名・駅一覧・営業キロ・区間最高速度・ダイヤ参照先はコードにハードコードせず、`data/lines.json` と `data/timetables/*.json` で管理します。今後路線を増やす場合は元CSVを `data/raw/` へ配置し、`data/lines.json` へ路線定義を追加したうえで変換ツールを実行します。

```sh
node ride/tools/import-jreast-csv.mjs
```

将来ODPT（公共交通オープンデータ）へ切り替える場合は、`datasource.js` のプロバイダ抽象（`odpt-api` / `adaptOdptTrainTimetables`）を使い、`data/lines.json` の `timetableSource` を差し替えるだけで移行できます。

## 構成

- `data/lines.json` — 路線カタログ（路線一覧・有効駅・営業キロ・最高速度・ソース定義）
- `data/timetables/` — ODPT互換スキーマの全線時刻表JSON（東海道線・高崎線・宇都宮線 × 平日・土休日）
- `data/raw/` — 変換元のJR東日本時刻表CSV一式
- `stations.js` — 路線ジオメトリ生成・管理（`data/lines.json` から読み込み）
- `trajectory.js` — 速度軌跡生成エンジン（純粋関数、Node検証可）
- `datasource.js` — マルチ路線プロバイダ層（`static-json` / `odpt-api` 互換、平日・土休日自動判定、区間射影）
- `audio.js` — AudioWorklet / ScriptProcessor フォールバックで物理カーネルへ制御値を供給
- `led-spec.js` / `led-fonts.js` — 車内2段式LED仕様・16ドット欧文ビットマップフォント
- `index.html` / `mock.html` — 車内LED・水平ミニマップUI・設定モーダル
- `tools/import-jreast-csv.mjs` — JR東日本CSV -> JSON 変換ツール
- `tools/verify.mjs` — 全列車・全ブロックの軌跡自動検証（`node ride/tools/verify.mjs`）
- `tools/verify-led.mjs` — LED文言・タイミング・フォント自動検証（`node ride/tools/verify-led.mjs`）
