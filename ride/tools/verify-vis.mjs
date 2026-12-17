/**
 * VIS運行情報基盤・対象範囲フィルタ・LED文面変換・VISチャイム合成DSP 自動検証
 * 実行: node ride/tools/verify-vis.mjs
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rideDir = path.resolve(__dirname, "..");

const LedSpec = require("../led-spec.js");
const VisFeed = require("../vis-feed.js");
const VisChimeSynth = require("../../src/dsp/vis-chime-synth.js");

const failures = [];
function assert(cond, msg) {
  if (!cond) failures.push(msg);
}
function assertEq(actual, expected, label) {
  if (actual !== expected) {
    failures.push(`${label}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`);
  }
}

// 1. カタログ読み込みと4カテゴリ網羅性チェック
const catalog = JSON.parse(fs.readFileSync(path.join(rideDir, "data/vis-lines.json"), "utf8"));
const index = VisFeed.buildCatalogIndex(catalog);
const cats = new Set(catalog.lines.map((l) => l.category));
for (const c of ["jr-east-kanto", "shinkansen-tokyo", "jr-through", "kanto-private"]) {
  assert(cats.has(c), `カテゴリ存在確認: ${c}`);
}
assert(catalog.lines.length >= 60, `路線数確認 (${catalog.lines.length})`);
assert(catalog.testSamples.length >= 5, `テストサンプル数確認 (${catalog.testSamples.length})`);

// 2. 実車確認済みフォーマット変換テスト
{
  const sobuSample = catalog.testSamples[0];
  const sobu = VisFeed.normalizeOdptTrainInfo(sobuSample, index);
  assert(sobu !== null, "中央・総武各駅停車サンプル変換成功");
  assertEq(
    sobu.text,
    "【中央・総武各駅停車 遅延 Chūō Sōbu Line(Local) Delay】　中央・総武各駅停車は、東中野〜大久保駅間での架線に支障物の影響で、上下線に遅れと運休がでています。",
    "実車例: 中央・総武各駅停車 遅延＋運休（ひらがな統一・全角空白）"
  );
  assertEq(sobu.runs[0].color, LedSpec.LED_RED, "見出し赤字");
  assertEq(sobu.runs[1].color, LedSpec.VIS_CONFIG.bodyColor, "本文色定数参照");
  assertEq(sobu.runs[1].text.startsWith("\u3000"), true, "見出し直後の全角空白");

  const keikyuSample = catalog.testSamples[1];
  const keikyu = VisFeed.normalizeOdptTrainInfo(keikyuSample, index);
  assertEq(
    keikyu.text,
    "【京急線 遅延 Keikyū Line Delay】　京急線は、都営浅草線内での架線に付着物の影響で、遅れがでています。",
    "実車例: 京急線 遅延"
  );

  const sobuThrough = VisFeed.normalizeOdptTrainInfo(catalog.testSamples[2], index);
  assertEq(
    sobuThrough.text,
    "【中央・総武各駅停車 遅延 Chūō Sōbu Line(Local) Delay】　中央・総武各駅停車は、津田沼駅での信号トラブルの影響で、上下線に遅れがでています。東京メトロ東西線への直通運転を中止しています。",
    "実車例: 遅延＋直通運転中止の2文連続連結"
  );
}

// 3. 対象範囲フィルタ（相互乗り入れJR東海 東海道線は沼津まで / 対象外除外 / 平常運転除外）
{
  const numazu = VisFeed.normalizeOdptTrainInfo({
    "@type": "odpt:TrainInformation",
    "odpt:operator": "odpt.Operator:JR-Central",
    "odpt:railway": "odpt.Railway:JR-Central.Tokaido",
    "odpt:trainInformationStatus": { ja: "遅延" },
    "odpt:trainInformationText": { ja: "東海道線は、三島駅での信号点検の影響で、熱海〜沼津駅間に遅れが出ています。" }
  }, index);
  assert(numazu !== null, "JR東海 東海道線（熱海〜沼津）は対象内");
  assertEq(numazu.lineEn, "Tōkaidō Line", "JR東海 東海道線の英語名マクロン");

  const nagoyaOnly = VisFeed.normalizeOdptTrainInfo({
    "@type": "odpt:TrainInformation",
    "odpt:operator": "odpt.Operator:JR-Central",
    "odpt:railway": "odpt.Railway:JR-Central.Tokaido",
    "odpt:trainInformationStatus": { ja: "遅延" },
    "odpt:trainInformationText": { ja: "名古屋〜米原駅間の上下線に遅れが出ています。" }
  }, index);
  assertEq(nagoyaOnly, null, "JR東海 東海道線（名古屋〜米原のみ）は対象外");

  const osakaLoop = VisFeed.normalizeOdptTrainInfo({
    "@type": "odpt:TrainInformation",
    "odpt:operator": "odpt.Operator:JR-West",
    "odpt:railway": "odpt.Railway:JR-West.OsakaLoop",
    "odpt:trainInformationStatus": { ja: "遅延" },
    "odpt:trainInformationText": { ja: "大阪環状線は遅れが出ています。" }
  }, index);
  assertEq(osakaLoop, null, "関東外路線（大阪環状線）は対象外");

  const normalRec = VisFeed.normalizeOdptTrainInfo({
    "@type": "odpt:TrainInformation",
    "odpt:operator": "odpt.Operator:JR-East",
    "odpt:railway": "odpt.Railway:JR-East.Tokaido",
    "odpt:trainInformationStatus": { ja: "平常運転" },
    "odpt:trainInformationText": { ja: "現在、平常通り運転しています。" }
  }, index);
  assertEq(normalRec, null, "平常運転は除外");

  const shinkansen = VisFeed.normalizeOdptTrainInfo({
    "@type": "odpt:TrainInformation",
    "odpt:operator": "odpt.Operator:JR-Central",
    "odpt:railway": "odpt.Railway:JR-Central.TokaidoShinkansen",
    "odpt:trainInformationStatus": { ja: "運転見合わせ" },
    "odpt:trainInformationText": { ja: "東海道新幹線は、大雨の影響で、東京〜新大阪駅間の上下線で運転を見合わせています。" }
  }, index);
  assert(shinkansen !== null, "東京発着新幹線（東海道新幹線）は対象内");
  assertEq(shinkansen.heading, "【東海道新幹線 運転見合わせ Tōkaidō Shinkansen Service suspended】", "東海道新幹線 見出し");
}

// 4. VisFeedManager のテスト発信・差分通知
{
  const mgr = new VisFeed.VisFeedManager({ provider: "static-empty", catalog });
  const events = [];
  mgr.subscribe((ev) => events.push(ev));
  mgr.dispatchTestNow({ sampleIndex: 0 });
  assertEq(events.length, 1, "テストVIS発火でリスナー1回呼出");
  assertEq(events[0].type, "vis_interrupt", "イベント種別 vis_interrupt");
  assertEq(mgr.getActiveItems().length, 1, "アクティブVIS1件");

  // 2回目（別サンプル）で差し替わり、再度割り込み通知が出る
  mgr.dispatchTestNow({ sampleIndex: 1 });
  assertEq(events.length, 2, "2回目テストVIS発火");
  assertEq(events[1].primaryItem.lineJp, "京急線", "2回目は京急線");
}

// 5. VISチャイム合成DSPの数値検証
{
  for (const cfg of [
    { mode: "speaker", cabinLevel: 0.0, label: "speaker(cabin=0)" },
    { mode: "speaker", cabinLevel: 1.0, label: "speaker(cabin=1)" },
    { mode: "rom", cabinLevel: 0.0, label: "rom" },
    { mode: "dry", cabinLevel: 0.0, label: "dry" }
  ]) {
    const res = VisChimeSynth.synthesizeVisChime({
      sr: 44100,
      durationS: 2.6,
      tuning: "measured",
      mode: cfg.mode,
      cabinLevel: cfg.cabinLevel
    });
    assertEq(res.sampleRate, 44100, `${cfg.label}: sampleRate`);
    assertEq(res.samples.length, Math.floor(2.6 * 44100), `${cfg.label}: サンプル数`);
    let peak = 0;
    let rmsSum = 0;
    let bad = 0;
    for (let i = 0; i < res.samples.length; i++) {
      const v = res.samples[i];
      if (!Number.isFinite(v)) { bad++; continue; }
      const a = Math.abs(v);
      if (a > peak) peak = a;
      rmsSum += v * v;
    }
    const rms = Math.sqrt(rmsSum / res.samples.length);
    assertEq(bad, 0, `${cfg.label}: NaN/Infなし`);
    assert(Math.abs(peak - 0.891) < 0.005, `${cfg.label}: ピーク -1dBFS 付近 (actual=${peak.toFixed(4)})`);
    assert(rms > 0.05 && rms < 0.5, `${cfg.label}: RMS適正範囲 (actual=${rms.toFixed(4)})`);
  }
}

// 6. ride/index.html のUI要件とJS構文チェック
{
  const html = fs.readFileSync(path.join(rideDir, "index.html"), "utf8");
  assert(!html.includes("testDoorOpenBtn") && !html.includes("testDoorCloseBtn"), "ドア開閉ボタン廃止確認");
  assert(html.includes("testVisDispatchBtn"), "VIS発信ボタン存在確認");
  assert(html.includes("vis-chime-synth.js") && html.includes("vis-feed.js"), "VIS関連スクリプト読込確認");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert(scripts.length > 0, "インラインスクリプト検出");
  for (let i = 0; i < scripts.length; i++) {
    try {
      new vm.Script(scripts[i][1], { filename: `ride/index.html#script${i}` });
    } catch (err) {
      failures.push(`ride/index.html 構文エラー: ${err.message}`);
    }
  }
}

if (failures.length) {
  console.error("VIS VERIFICATION FAILED:\n- " + failures.join("\n- "));
  process.exit(1);
}
console.log("ALL VIS VERIFICATION PASSED (" + catalog.lines.length + " lines, 4 DSP modes, UI syntax OK)");
