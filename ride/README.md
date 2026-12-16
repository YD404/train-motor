# 東海道線 乗車モーター音（ride/）

東海道線（東京〜熱海）の列車を路線図上で選び、現在位置・加減速に同期した
モーター音（既存 `../src/dsp/physics-kernel.js` + `../src/profiles.js`）を聞く
HTMLシステム。既存アプリ（ルート `index.html`）とは独立した追加ディレクトリ。

## 起動

リポジトリルートで静的サーバーを立て、`ride/index.html` を開く。

```sh
python3 -m http.server 8000
# http://localhost:8000/ride/
```

## 現在のデータ

**サンプルデータ**（標準走行時間から機械生成した架空ダイヤ）で動作する。
画面上にも「サンプルデータ」と表示される。実在の時刻表ではない。

実データ（ODPT JR東日本列車時刻表）は、規約上リポジトリへ同梱せず、
サーバー側（スペースのバックエンドまたはPiプロキシ）で列車状態まで計算して
配信する形へ差し替える。差し替え口は `datasource.js` の内部形式と
`statesAt(tSec)` インターフェース。

## 構成

- `stations.js` — 21駅・営業キロ・区間最高速度
- `trajectory.js` — 速度軌跡生成エンジン（純粋関数、Nodeテスト可）
- `datasource.js` — データ源インターフェース + サンプルダイヤ生成器
- `audio.js` — AudioWorklet（Blob URL）/ ScriptProcessor フォールバックで
  カーネルへ速度・トルク・加速度を渡す
- `app.js` / `index.html` / `style.css` — 路線図UI・乗車パネル・デバッグ時刻
- `tools/verify.mjs` — 自動検証（`node ride/tools/verify.mjs`）
