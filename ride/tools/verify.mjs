/**
 * 自動検証（計画6章）: サンプルダイヤ全列車・全ブロックを1秒刻みで検証する。
 * 実行: node ride/tools/verify.mjs
 * 終了コード: 違反があれば 1
 */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const Stations = require("../stations.js");
const Trajectory = require("../trajectory.js");
const Datasource = require("../datasource.js");

let violations = [];
let stats = {
  trains: 0, blocks: 0, samples: 0,
  relaxedBlocks: 0, longDwellBlocks: 0, estimatedBlocks: 0,
  maxSpeedKmh: 0, maxArrivalErrSec: 0
};

function check(cond, msg) {
  if (!cond) violations.push(msg);
}

function verifyTrain(train, label) {
  const prep = Trajectory.prepareTrain(train);
  stats.trains++;
  stats.blocks += prep.blocks.length;
  const dirSign = prep.dirSign;

  for (const block of prep.blocks) {
    if (block.profile.relaxedLimit) stats.relaxedBlocks++;
    if (block.longDwell) stats.longDwellBlocks++;
    if (block.estimatedArrival) stats.estimatedBlocks++;
    // 推定到着一致: arrSec 時点で到着駅・速度0
    const atArr = Trajectory.stateAt(prep, block.arrSec);
    check(atArr.active, `${label} ${train.id}: 到着時刻に非アクティブ`);
    if (atArr.active) {
      const kmErr = Math.abs(atArr.km - block.kmTo);
      check(kmErr < 0.01, `${label} ${train.id}: 到着位置誤差 ${kmErr.toFixed(3)}km`);
      check(atArr.speedKmh < 0.5, `${label} ${train.id}: 到着時速度 ${atArr.speedKmh.toFixed(1)}km/h`);
    }
    // 長時間停車ブロックで異常低速走行がないこと（平均速度が標準の60%以上）
    if (block.longDwell) {
      const avg = block.distKm * 3600 / (block.arrSec - block.depSec);
      const stdAvg = block.distKm * 3600 / Trajectory.standardRunSec(block.distKm, block.limitKmh);
      check(avg >= stdAvg * 0.6,
        `${label} ${train.id}: 長時間停車区間の平均速度 ${avg.toFixed(1)} < 標準 ${stdAvg.toFixed(1)} の60%`);
    }
    // 上限速度: 緩和ブロック以外で超過しない
    if (!block.profile.relaxedLimit) {
      check(block.profile.peakKmh <= block.limitKmh + 1e-6,
        `${label} ${train.id}: peak ${block.profile.peakKmh.toFixed(1)} > 上限 ${block.limitKmh}`);
    }
  }

  // 1秒刻み走査
  let prevKm = null;
  for (let t = Math.floor(prep.startSec); t <= prep.endSec; t += 1) {
    const st = Trajectory.stateAt(prep, t);
    if (!st.active) continue;
    stats.samples++;
    check(Number.isFinite(st.km) && Number.isFinite(st.speedKmh) &&
          Number.isFinite(st.torque) && Number.isFinite(st.accKmhS),
      `${label} ${train.id} t=${t}: 非有限値`);
    check(st.speedKmh >= 0, `${label} ${train.id} t=${t}: 負速度 ${st.speedKmh}`);
    check(st.km >= -0.001 && st.km <= 104.601, `${label} ${train.id} t=${t}: 範囲外 km=${st.km}`);
    if (prevKm != null) {
      const moved = (st.km - prevKm) * dirSign;
      check(moved >= -1e-9, `${label} ${train.id} t=${t}: 位置逆行 ${moved.toFixed(6)}km`);
    }
    prevKm = st.km;
    if (st.speedKmh > stats.maxSpeedKmh) stats.maxSpeedKmh = st.speedKmh;
    if (st.phase === "停車") {
      check(st.speedKmh === 0 && st.torque === 0,
        `${label} ${train.id} t=${t}: 停車中に速度/トルク非0`);
    }
    if (violations.length > 50) return prep;
  }
  return prep;
}

// 1. サンプルダイヤ全列車
const sample = Datasource.generateSampleTimetable();
for (const train of sample.trains) verifyTrain(train, "sample");

// 2. エッジケース（合成）
const edgeCases = [
  { // 三角プロファイル: 短距離・短時間
    id: "edge-triangle", typeLabel: "試験", destinationLabel: "新橋", direction: "down",
    stops: [{ station: 0, dep: 36000, arr: null }, { station: 1, dep: null, arr: 36070 }]
  },
  { // 必要平均速度が上限超過: 緩和で吸収されるはず
    id: "edge-relax", typeLabel: "試験", destinationLabel: "横浜", direction: "down",
    stops: [{ station: 2, dep: 36000, arr: null }, { station: 4, dep: null, arr: 36000 + 600 }]
  },
  { // 通過駅あり（快速型）+ 長時間停車（発時刻のみ）
    id: "edge-pass-longdwell", typeLabel: "試験", destinationLabel: "小田原", direction: "down",
    stops: [
      { station: 6, dep: 36000, arr: null },
      { station: 7, dep: 36480, arr: null },
      { station: 10, dep: 37200, arr: null },
      { station: 13, dep: 38400, arr: null },
      { station: 15, dep: null, arr: 39000 }
    ]
  },
  { // 上り + 24時超
    id: "edge-up-late", typeLabel: "試験", destinationLabel: "東京", direction: "up",
    stops: [
      { station: 20, dep: 24 * 3600 + 600, arr: null },
      { station: 19, dep: 24 * 3600 + 1080, arr: null },
      { station: 15, dep: 24 * 3600 + 2400, arr: null },
      { station: 0, dep: null, arr: 25 * 3600 + 3600 }
    ]
  },
  { // 0:xx表記（4:00境界の正規化）
    id: "edge-after-midnight", typeLabel: "試験", destinationLabel: "熱海", direction: "down",
    stops: [
      { station: 15, dep: 1800, arr: null },
      { station: 20, dep: null, arr: 4200 }
    ]
  }
];
for (const train of edgeCases) verifyTrain(train, "edge");

// 緩和ケースが実際に緩和として記録されること
{
  const prep = Trajectory.prepareTrain(edgeCases[1]);
  check(prep.blocks.some(b => b.profile.relaxedLimit),
    "edge-relax: 上限緩和が記録されていない");
}
// 通過駅: 快速型ブロックで辻堂(8)を通過判定できること（nextStation が通過駅を指す瞬間がある）
{
  const prep = Trajectory.prepareTrain(edgeCases[2]);
  let sawPassing = false;
  for (let t = prep.startSec; t <= prep.endSec; t += 5) {
    const st = Trajectory.stateAt(prep, t);
    if (st.active && st.nextStation === 8 && st.speedKmh > 30) sawPassing = true;
  }
  check(sawPassing, "edge-pass: 通過駅（辻堂）の通過状態が観測できない");
}

console.log("=== 東海道線乗車モーター音システム 自動検証 ===");
console.log(`列車数: ${stats.trains}（サンプル ${sample.trains.length} + エッジ ${edgeCases.length}）`);
console.log(`走行ブロック数: ${stats.blocks}`);
console.log(`1秒刻みサンプル数: ${stats.samples}`);
console.log(`着時刻推定ブロック: ${stats.estimatedBlocks} / 長時間停車ブロック: ${stats.longDwellBlocks} / 上限緩和ブロック: ${stats.relaxedBlocks}`);
console.log(`観測最高速度: ${stats.maxSpeedKmh.toFixed(1)} km/h`);
if (violations.length) {
  console.log(`違反: ${violations.length} 件`);
  for (const v of violations.slice(0, 20)) console.log("  - " + v);
  process.exit(1);
}
console.log("違反: 0 件（全チェック通過）");
