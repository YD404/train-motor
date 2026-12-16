/**
 * 自動検証: 実データ（平日・土休日全列車）＋全収録路線の整合性＋ODPTアダプタ＋エッジケースを検証する。
 * 実行: node ride/tools/verify.mjs
 * 終了コード: 違反があれば 1
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RIDE_DIR = path.resolve(__dirname, "..");

const Stations = require("../stations.js");
const Trajectory = require("../trajectory.js");
const Datasource = require("../datasource.js");

let violations = [];
let stats = {
  trains: 0, blocks: 0, samples: 0,
  relaxedBlocks: 0, longDwellBlocks: 0, estimatedBlocks: 0,
  maxSpeedKmh: 0
};

function check(cond, msg) {
  if (!cond) violations.push(msg);
}

function verifyTrain(train, label, geometry) {
  const prep = Trajectory.prepareTrain(train, { geometry });
  stats.trains++;
  stats.blocks += prep.blocks.length;
  const dirSign = prep.dirSign;
  const maxKm = geometry.totalKm;

  for (const block of prep.blocks) {
    if (block.profile.relaxedLimit) stats.relaxedBlocks++;
    if (block.longDwell) stats.longDwellBlocks++;
    if (block.estimatedArrival) stats.estimatedBlocks++;
    const atArr = Trajectory.stateAt(prep, block.arrSec);
    check(atArr.active, `${label} ${train.id}: 到着時刻に非アクティブ`);
    if (atArr.active) {
      const kmErr = Math.abs(atArr.km - block.kmTo);
      check(kmErr < 0.01, `${label} ${train.id}: 到着位置誤差 ${kmErr.toFixed(3)}km`);
      check(atArr.speedKmh < 0.5, `${label} ${train.id}: 到着時速度 ${atArr.speedKmh.toFixed(1)}km/h`);
    }
    if (block.longDwell) {
      const avg = block.distKm * 3600 / (block.arrSec - block.depSec);
      const stdAvg = block.distKm * 3600 / Trajectory.standardRunSec(block.distKm, block.limitKmh);
      check(avg >= stdAvg * 0.6,
        `${label} ${train.id}: 長時間停車区間の平均速度 ${avg.toFixed(1)} < 標準 ${stdAvg.toFixed(1)} の60%`);
    }
    if (!block.profile.relaxedLimit) {
      check(block.profile.peakKmh <= block.limitKmh + 1e-6,
        `${label} ${train.id}: peak ${block.profile.peakKmh.toFixed(1)} > 上限 ${block.limitKmh}`);
    }
  }

  let prevKm = null;
  for (let t = Math.floor(prep.startSec); t <= prep.endSec; t += 1) {
    const st = Trajectory.stateAt(prep, t);
    if (!st.active) continue;
    stats.samples++;
    check(Number.isFinite(st.km) && Number.isFinite(st.speedKmh) &&
          Number.isFinite(st.torque) && Number.isFinite(st.accKmhS),
      `${label} ${train.id} t=${t}: 非有限値`);
    check(st.speedKmh >= 0, `${label} ${train.id} t=${t}: 負速度 ${st.speedKmh}`);
    check(st.km >= -0.001 && st.km <= maxKm + 0.001, `${label} ${train.id} t=${t}: 範囲外 km=${st.km}`);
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

const catalog = await Datasource.loadCatalog("data/lines.json", RIDE_DIR);
check(Array.isArray(catalog.lines) && catalog.lines.length >= 3, "路線カタログに3路線以上収録されていること");

// 1. 全収録路線のJSONデータ存在・妥当性チェック（高崎線・宇都宮線含む）
const lineSummary = [];
for (const line of catalog.lines) {
  const cals = (line.timetableSource && line.timetableSource.calendars) || {};
  for (const [calId, calCfg] of Object.entries(cals)) {
    const p = path.join(RIDE_DIR, calCfg.url);
    check(fs.existsSync(p), `時刻表JSONが存在すること: ${calCfg.url}`);
    if (fs.existsSync(p)) {
      const raw = JSON.parse(fs.readFileSync(p, "utf8"));
      check(Array.isArray(raw.trains) && raw.trains.length > 0, `${line.id}/${calId}: 列車が1本以上存在`);
      lineSummary.push(`${line.name}(${calId}): ${raw.trains.length}本`);
    }
  }
}

// 2. アクティブ路線（東海道線）の平日・土休日全列車を1秒刻みで検証
let activeSummary = [];
for (const line of catalog.lines.filter((l) => l.active)) {
  for (const calId of Object.keys(line.timetableSource.calendars)) {
    const src = await Datasource.loadLineSource(catalog, {
      lineId: line.id,
      calendarId: calId,
      baseDir: RIDE_DIR
    });
    check(!src.isSample, `${line.id}/${calId}: 実データとしてロードされること`);
    check(src.preparedTrains.length > 100, `${line.id}/${calId}: 列車本数が十分であること (${src.preparedTrains.length})`);
    activeSummary.push(`${line.name}(${calId}): ${src.preparedTrains.length}本`);
    for (const pt of src.preparedTrains) {
      verifyTrain(pt, `${line.id}/${calId}`, src.geometry);
    }

    // 併結列車重複チェック（5031M サンライズが1本に統合されていること）
    const sunriseDown = src.preparedTrains.filter((t) => t.trainNumber === "5031M");
    check(sunriseDown.length === 1, `${line.id}/${calId}: 5031M が1本に統合されていること (${sunriseDown.length})`);

    // 直通延長ルート検証（地図範囲外へ継続する全列車の軌跡整合性＋終点到着後保持）
    const extIds = Object.keys(src.extendedPreparedById || {});
    check(extIds.length > 100, `${line.id}/${calId}: 地図外直通延長列車が構築されていること (${extIds.length})`);
    for (const id of extIds) {
      const extPt = src.extendedPreparedById[id];
      check(extPt.blocks.length >= 2, `${line.id}/${calId} ext ${id}: 延長ブロック数が2以上`);
      // 終点到着時刻の10分後でも ridingStateAt が終点停車状態（active: true, arrivedTerminal: true）を返すこと
      const afterEnd = src.ridingStateAt(id, extPt.endSec + 600);
      check(afterEnd && afterEnd.active && afterEnd.arrivedTerminal && afterEnd.speedKmh === 0 && afterEnd.phase === "停車",
        `${line.id}/${calId} ext ${id}: 終点到着後も停車状態で保持されること`);
      // 地図外区間走行中に outOfMap が true で速度・距離が有限値であること
      let sawOutOfMap = false;
      for (let t = Math.floor(extPt.startSec); t <= extPt.endSec; t += 15) {
        const rs = src.ridingStateAt(id, t);
        check(rs && rs.active && Number.isFinite(rs.km) && Number.isFinite(rs.speedKmh) && rs.speedKmh >= 0,
          `${line.id}/${calId} ext ${id} t=${t}: 延長走行状態が有効であること`);
        if (rs && rs.outOfMap) sawOutOfMap = true;
      }
      check(sawOutOfMap, `${line.id}/${calId} ext ${id}: 地図範囲外走行状態が観測できること`);
    }

    // 地図内完結列車でも終点到着後に自動消滅せず終点停車状態で保持されること
    const inMapOnly = src.preparedTrains.find((t) => !src.extendedPreparedById[t.id]);
    check(!!inMapOnly, `${line.id}/${calId}: 地図内完結列車が存在すること`);
    if (inMapOnly) {
      const afterInMap = src.ridingStateAt(inMapOnly.id, inMapOnly.endSec + 600);
      check(afterInMap && afterInMap.active && afterInMap.arrivedTerminal && afterInMap.speedKmh === 0 && !afterInMap.outOfMap,
        `${line.id}/${calId} ${inMapOnly.id}: 地図内終点到着後もそのまま停車保持されること`);
    }
  }
}

// 3. ODPTアダプタ互換テスト（疑似ODPTレスポンスから同じ区間射影が動くこと）
{
  const tokaidoCfg = Datasource.findLineConfig(catalog, catalog.defaultLineId);
  const geom = Stations.createLineGeometry(tokaidoCfg, catalog.stationAliases);
  const mockOdpt = [{
    "owl:sameAs": "odpt.TrainTimetable:JR-East.Tokaido.1521E.Weekday",
    "odpt:railway": "odpt.Railway:JR-East.Tokaido",
    "odpt:railDirection": "odpt.RailDirection:Outbound",
    "odpt:trainNumber": "1521E",
    "odpt:trainType": "odpt.TrainType:JR-East.Local",
    "odpt:originStation": ["odpt.Station:JR-East.Utsunomiya.Utsunomiya"],
    "odpt:destinationStation": ["odpt.Station:JR-East.Tokaido.Atami"],
    "odpt:trainTimetableObject": [
      { "odpt:departureStation": "東京", "odpt:departureTime": "06:30" },
      { "odpt:departureStation": "新橋", "odpt:departureTime": "06:34" },
      { "odpt:arrivalStation": "品川", "odpt:arrivalTime": "06:42" }
    ]
  }];
  const adapted = Datasource.adaptOdptTrainTimetables(mockOdpt, {
    lineId: tokaidoCfg.id,
    lineName: tokaidoCfg.name,
    calendarId: "weekday",
    calendarLabel: "平日"
  });
  const projected = Datasource.projectTimetableToCorridor(adapted, tokaidoCfg, {
    geometry: geom,
    stationAliases: catalog.stationAliases
  });
  check(projected.trains.length === 1, "ODPTアダプタ経由で列車が射影されること");
  check(projected.trains[0].stops.length === 3, "ODPTアダプタ経由で3停車駅が一致すること");
}

// 4. カレンダー自動判定テスト（平日・土日・祝日・午前4時境界）
check(Datasource.detectCalendarId(new Date(2026, 11, 16, 12, 0)) === "weekday", "2026-12-16(水)昼は平日");
check(Datasource.detectCalendarId(new Date(2026, 11, 19, 12, 0)) === "holiday", "2026-12-19(土)昼は土休日");
check(Datasource.detectCalendarId(new Date(2026, 11, 20, 12, 0)) === "holiday", "2026-12-20(日)昼は土休日");
check(Datasource.detectCalendarId(new Date(2026, 11, 21, 1, 30)) === "holiday", "2026-12-21(月)01:30は日曜運用日で土休日");
check(Datasource.detectCalendarId(new Date(2026, 10, 23, 12, 0)) === "holiday", "2026-11-23(勤労感謝の日)は土休日");

// 5. エッジケース（合成）
const defaultGeom = Stations.getActiveGeometry();
const edgeCases = [
  {
    id: "edge-triangle", typeLabel: "試験", destinationLabel: "新橋", direction: "down",
    stops: [{ station: 0, dep: 36000, arr: null }, { station: 1, dep: null, arr: 36070 }]
  },
  {
    id: "edge-relax", typeLabel: "試験", destinationLabel: "横浜", direction: "down",
    stops: [{ station: 2, dep: 36000, arr: null }, { station: 4, dep: null, arr: 36000 + 600 }]
  },
  {
    id: "edge-pass-longdwell", typeLabel: "試験", destinationLabel: "小田原", direction: "down",
    stops: [
      { station: 6, dep: 36000, arr: null },
      { station: 7, dep: 36480, arr: null },
      { station: 10, dep: 37200, arr: null },
      { station: 13, dep: 38400, arr: null },
      { station: 15, dep: null, arr: 39000 }
    ]
  },
  {
    id: "edge-up-late", typeLabel: "試験", destinationLabel: "東京", direction: "up",
    stops: [
      { station: 20, dep: 24 * 3600 + 600, arr: null },
      { station: 19, dep: 24 * 3600 + 1080, arr: null },
      { station: 15, dep: 24 * 3600 + 2400, arr: null },
      { station: 0, dep: null, arr: 25 * 3600 + 3600 }
    ]
  },
  {
    id: "edge-after-midnight", typeLabel: "試験", destinationLabel: "熱海", direction: "down",
    stops: [
      { station: 15, dep: 1800, arr: null },
      { station: 20, dep: null, arr: 4200 }
    ]
  }
];
for (const train of edgeCases) verifyTrain(train, "edge", defaultGeom);

{
  const prep = Trajectory.prepareTrain(edgeCases[1], { geometry: defaultGeom });
  check(prep.blocks.some((b) => b.profile.relaxedLimit), "edge-relax: 上限緩和が記録されていない");
}
{
  const prep = Trajectory.prepareTrain(edgeCases[2], { geometry: defaultGeom });
  let sawPassing = false;
  for (let t = prep.startSec; t <= prep.endSec; t += 5) {
    const st = Trajectory.stateAt(prep, t);
    if (st.active && st.nextStation === 8 && st.speedKmh > 30) sawPassing = true;
  }
  check(sawPassing, "edge-pass: 通過駅（辻堂）の通過状態が観測できない");
}

// 6. 広域直通ネットワークコリドー検証（デフォルト宇都宮線〜沼津・高崎線・伊東線・湘南新宿ライン・全8組合せ）
let networkSummary = [];
{
  const defSpec = Datasource.getDefaultRouteSpec(catalog);
  check(defSpec.north === "utsunomiya" && defSpec.core === "utl" && defSpec.south === "tokaido",
    `デフォルト路線が宇都宮線ー東海道線（沼津）であること: ${JSON.stringify(defSpec)}`);

  for (const calId of ["weekday", "holiday"]) {
    const netDef = await Datasource.loadNetworkCorridor(catalog, defSpec, {
      calendarId: calId,
      baseDir: RIDE_DIR,
      activateStations: false
    });
    const stNames = netDef.geometry.STATIONS.map((s) => s.name);
    check(stNames[0] === "宇都宮" && stNames[stNames.length - 1] === "沼津",
      `network/${calId} default ends: ${stNames[0]}..${stNames[stNames.length - 1]}`);
    check(stNames.includes("宇都宮") && stNames.includes("大宮") && stNames.includes("東京") && stNames.includes("熱海") && stNames.includes("沼津"),
      `network/${calId} default contains core stations`);
    check(netDef.transfers.length === 5, `network/${calId} transfers count: ${netDef.transfers.length}`);

    // 全統合列車の軌跡整合性チェック
    const allNet = Object.values(netDef.allPreparedById);
    check(allNet.length > 700, `network/${calId} unified trains >= 700 (${allNet.length})`);
    for (const pt of allNet) {
      let prevKm = null;
      for (let t = Math.floor(pt.startSec); t <= pt.endSec; t += 15) {
        const st = Trajectory.stateAt(pt, t);
        if (!st.active) continue;
        check(Number.isFinite(st.km) && Number.isFinite(st.speedKmh) && st.speedKmh >= 0,
          `network/${calId} ${pt.id} t=${t}: 非有限値/負速度`);
        if (prevKm != null) {
          check((st.km - prevKm) * pt.dirSign >= -1e-6, `network/${calId} ${pt.id} t=${t}: 位置逆行`);
        }
        prevKm = st.km;
      }
      const sch = netDef.getTrainSchedule(pt.id);
      check(sch && sch.stops.length >= 2, `network/${calId} ${pt.id}: 時刻表取得可能`);
    }

    // 全12ルート切替（宇都宮/高崎 × 上野東京/湘南新宿 × 沼津/伊東/横須賀）の検証
    for (const north of ["utsunomiya", "takasaki"]) {
      for (const core of ["utl", "ssl"]) {
        for (const south of ["tokaido", "ito", "yokosuka"]) {
          const sw = netDef.switchRoute({ north, core, south }, { activateStations: false });
          const names = sw.geometry.STATIONS.map((s) => s.name);
          check(north === "utsunomiya" ? names[0] === "宇都宮" : names[0] === "新前橋",
            `switch ${north}/${core}/${south}: 北側終端 (${names[0]})`);
          check(core === "ssl" ? names.includes("新宿") : names.includes("東京"),
            `switch ${north}/${core}/${south}: 都心駅`);
          const expectedEnd = south === "ito" ? "伊東" : (south === "yokosuka" ? "久里浜" : "沼津");
          check(names[names.length - 1] === expectedEnd,
            `switch ${north}/${core}/${south}: 南側終端 (${names[names.length - 1]})`);
          if (south === "yokosuka") {
            check(names.includes("北鎌倉") && names.includes("鎌倉") && names.includes("逗子") && names.includes("横須賀") && !names.includes("熱海"),
              `switch ${north}/${core}/${south}: 横須賀線駅構成`);
            check(sw.routeSegments.some((s) => s.colorKey === "yokosuka"),
              `switch ${north}/${core}/${south}: 横須賀線カラー(yokosuka)`);
          }
          if (core === "utl") {
            check(sw.routeSegments.some((s) => s.colorKey === "utl"),
              `switch ${north}/${core}/${south}: 上野東京ラインカラー(utl)`);
          }
          check(sw.preparedTrains.length > 350,
            `switch ${north}/${core}/${south} (${calId}): 列車本数 ${sw.preparedTrains.length}`);
          // 9:00時点で都心・全体で列車が稼働しワープがないこと
          const active = sw.statesAt(9 * 3600);
          check(active.length > 25, `switch ${north}/${core}/${south} (${calId}): 09:00稼働列車 ${active.length}`);
          for (const a of active) {
            check(!a.outOfMap && a.km >= sw.geometry.minKm - 0.01 && a.km <= sw.geometry.maxKm + 0.01,
              `switch ${north}/${core}/${south}: マップ範囲内であること km=${a.km}`);
          }
        }
      }
    }
    networkSummary.push(`${calId}: 統合${allNet.length}本`);
  }
}

console.log("=== 乗車モーター音システム 自動検証 ===");
console.log("収録全路線データ: " + lineSummary.join(" / "));
console.log("稼働区間検証対象: " + activeSummary.join(" / "));
console.log("広域直通ネットワーク: " + networkSummary.join(" / "));
console.log(`検証列車総数: ${stats.trains} / 走行ブロック数: ${stats.blocks}`);
console.log(`1秒刻みサンプル数: ${stats.samples}`);
console.log(`着時刻推定ブロック: ${stats.estimatedBlocks} / 長時間停車ブロック: ${stats.longDwellBlocks} / 上限緩和ブロック: ${stats.relaxedBlocks}`);
console.log(`観測最高速度: ${stats.maxSpeedKmh.toFixed(1)} km/h`);
if (violations.length) {
  console.log(`違反: ${violations.length} 件`);
  for (const v of violations.slice(0, 20)) console.log("  - " + v);
  process.exit(1);
}
console.log("違反: 0 件（全チェック通過）");
