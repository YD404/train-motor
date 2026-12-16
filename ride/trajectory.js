/**
 * 速度軌跡生成エンジン（計画4.1〜4.4）
 *
 * 純粋関数のみ。ブラウザ（window.RideTrajectory）とNode（module.exports）の両方で使える。
 *
 * 入力（内部形式、時刻表ソース・ODPT変換後の共通形式）:
 *   train = {
 *     id, trainNumber, typeLabel, trainName, destinationLabel, originLabel,
 *     viaUenoTokyo, direction: "down"|"up"（省略時は停車駅順から推定）,
 *     stops: [ { station: 駅index, dep: 発時刻秒|null, arr: 着時刻秒|null }, ... ]  // 走行順
 *   }
 *   時刻は運用日基準の連続秒（4:00境界、0:00〜3:59 は 24:00〜27:59 として渡す。
 *   4:00未満の値が来た場合は +24h して正規化する）。
 *
 * 出力 stateAt(prepared, tSec):
 *   { active, km, stationFloat, speedKmh, accKmhS, torque, phase,
 *     fromStation, toStation, nextStation, nextStopStation, nextArrivalSec,
 *     dwellStation|null, relaxedLimit }
 *   phase: "停車" | "加速" | "巡航" | "惰行" | "減速"
 */
(function (root) {
  "use strict";

  var DefaultStations = (typeof module !== "undefined" && module.exports)
    ? require("./stations.js")
    : root.RideStations;

  var DEFAULTS = {
    accelKmhS: 2.0,        // 標準加速（E231起動加速度2.3に対し余裕側）
    decelKmhS: 2.5,        // 標準減速
    accelCapKmhS: 3.0,     // 破綻吸収時の加速度上限
    decelCapKmhS: 4.2,     // 破綻吸収時の減速度上限（常用最大）
    limitRelaxMax: 1.25,   // 最高速度一時緩和の上限倍率
    cruiseTargetKmh: 100,  // 標準走行時間の巡航目標
    minDwellSec: 15,
    defaultArrOnlyDwellSec: 30, // 中間駅が着時刻のみ表記の場合の標準停車時間
    longDwellSec: 90,
    torqueRampSec: 0.4,
    regenFadeHiKmh: 8     // これ以下で回生トルクを0へフェード
  };

  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }

  function normalizeServiceSec(sec) {
    if (sec == null) return null;
    var s = sec;
    while (s < 4 * 3600) s += 24 * 3600;
    return s;
  }

  /**
   * 標準走行時間（秒）: 加速→巡航→減速の台形で距離を走る時間。
   */
  function standardRunSec(distKm, limitKmh, opts) {
    var o = Object.assign({}, DEFAULTS, opts || {});
    var vp = Math.min(limitKmh, o.cruiseTargetKmh);
    var a = o.accelKmhS, d = o.decelKmhS;
    var rampDist = (vp * vp / 2) * (1 / a + 1 / d) / 3600;
    if (distKm >= rampDist) {
      return vp / a + vp / d + (distKm - rampDist) * 3600 / vp;
    }
    var vPeak = Math.sqrt(2 * distKm * 3600 / (1 / a + 1 / d));
    return vPeak * (1 / a + 1 / d);
  }

  /**
   * 1走行ブロックの速度プロファイルを解く。
   * 距離 distKm を runSec 秒で、初速・終速0で走る。
   * フェーズ: 加速(a) → 巡航/惰行(peak→brakeStartへ線形) → 減速(d)
   */
  function solveProfile(distKm, runSec, limitKmh, opts) {
    var o = Object.assign({}, DEFAULTS, opts || {});
    var D = distKm * 3600; // km/h・秒 単位の距離

    function solveWith(a, d, limit, droop) {
      var kT = 1 / a + droop / d;
      var kD = 1 / (2 * a) + droop * droop / (2 * d);
      var mid = (1 + droop) / 2;
      var A = kD - mid * kT;
      var B = mid * runSec;
      var peak;
      if (Math.abs(A) < 1e-12) {
        peak = D / B;
      } else {
        var disc = B * B + 4 * A * D;
        if (disc < 0) return null;
        peak = (-B + Math.sqrt(disc)) / (2 * A);
        if (!(peak > 0)) peak = (-B - Math.sqrt(disc)) / (2 * A);
      }
      if (!(peak > 0) || !isFinite(peak)) return null;
      var tCruise = runSec - kT * peak;
      return { peak: peak, tCruise: tCruise, a: a, d: d, droop: droop, limit: limit };
    }

    function finalize(sol, relaxed) {
      var tAccel = sol.peak / sol.a;
      var brakeStart = sol.droop * sol.peak;
      var tBrake = brakeStart / sol.d;
      var tCruise = Math.max(0, sol.tCruise);
      var earlyWait = Math.max(0, runSec - (tAccel + tCruise + tBrake));
      return {
        peakKmh: sol.peak,
        brakeStartKmh: brakeStart,
        tAccel: tAccel,
        tCruise: tCruise,
        tBrake: tBrake,
        a: sol.a,
        d: sol.d,
        coast: sol.droop < 1,
        relaxedLimit: !!relaxed,
        earlyWaitSec: earlyWait
      };
    }

    var sol = solveWith(o.accelKmhS, o.decelKmhS, limitKmh, 1);
    if (sol && sol.tCruise >= 0 && sol.peak <= limitKmh) {
      if (sol.tCruise > 30 && sol.peak < 0.95 * limitKmh) {
        var coastSol = solveWith(o.accelKmhS, o.decelKmhS, limitKmh, 0.94);
        if (coastSol && coastSol.tCruise >= 0 && coastSol.peak <= limitKmh) sol = coastSol;
      }
      return finalize(sol, false);
    }
    if (sol && sol.tCruise < 0 && sol.peak <= limitKmh) {
      var a0 = o.accelKmhS, d0 = o.decelKmhS;
      var peakTri = Math.sqrt(2 * D / (1 / a0 + 1 / d0));
      if (peakTri <= limitKmh) {
        return finalize({ peak: peakTri, tCruise: 0, a: a0, d: d0, droop: 1, limit: limitKmh }, false);
      }
    }
    var attempts = [
      { a: o.accelCapKmhS, d: o.decelCapKmhS, limit: limitKmh, relaxed: false },
      { a: o.accelCapKmhS, d: o.decelCapKmhS, limit: limitKmh * 1.1, relaxed: true },
      { a: o.accelCapKmhS, d: o.decelCapKmhS, limit: limitKmh * o.limitRelaxMax, relaxed: true }
    ];
    for (var i = 0; i < attempts.length; i++) {
      var at = attempts[i];
      var s2 = solveWith(at.a, at.d, at.limit, 1);
      if (s2 && s2.tCruise >= 0 && s2.peak <= at.limit) return finalize(s2, at.relaxed);
      if (s2 && s2.tCruise < 0) {
        var peakTri2 = Math.sqrt(2 * D / (1 / at.a + 1 / at.d));
        if (peakTri2 <= at.limit) {
          return finalize({ peak: peakTri2, tCruise: 0, a: at.a, d: at.d, droop: 1, limit: at.limit }, at.relaxed);
        }
      }
    }
    var sCap = solveWith(o.accelCapKmhS, o.decelCapKmhS, Infinity, 1);
    if (sCap && sCap.tCruise >= 0) return finalize(sCap, true);
    var scales = [1.5, 2, 3, 5, 10, 30];
    for (var j = 0; j < scales.length; j++) {
      var s3 = solveWith(o.accelCapKmhS * scales[j], o.decelCapKmhS * scales[j], Infinity, 1);
      if (s3 && s3.tCruise >= 0) return finalize(s3, true);
    }
    var vAvg = D / runSec;
    return finalize({ peak: vAvg, tCruise: runSec, a: o.accelCapKmhS * 30, d: o.decelCapKmhS * 30, droop: 1, limit: limitKmh }, true);
  }

  /**
   * 列車を走行ブロック列へ変換する。
   * - 着時刻欠落（発時刻のみ）: 次駅到着=当駅発+標準走行時間、残りを次駅停車として推定。
   * - 発時刻欠落（中間駅で着時刻のみ）: 次駅までの余裕から標準停車時間（最大30秒）を推定し、
   *   到着時刻の一致を保ちながら自然な停車時間を確保する。
   */
  function prepareTrain(train, opts) {
    var o = Object.assign({}, DEFAULTS, opts || {});
    var geom = (opts && opts.geometry) ? opts.geometry : DefaultStations;
    var stationList = geom.STATIONS;

    var stops = train.stops.map(function (s) {
      return {
        station: s.station,
        dep: normalizeServiceSec(s.dep),
        arr: normalizeServiceSec(s.arr),
        estimated: !!s.estimated,
        lineHint: s.lineHint || null,
        forceOutOfMapToNext: !!s.forceOutOfMapToNext,
        forceOutOfMapFromPrev: !!s.forceOutOfMapFromPrev
      };
    });

    // 中間駅で「着時刻のみ」表記の駅に自然な発車時刻を補完（紙時刻表の上り品川・新橋等）
    for (var si = 1; si < stops.length - 1; si++) {
      var cur = stops[si];
      var nxt = stops[si + 1];
      if (cur.arr != null && cur.dep == null) {
        var nextTime = nxt.arr != null ? nxt.arr : nxt.dep;
        if (nextTime != null) {
          var dKm = Math.abs(stationList[nxt.station].km - stationList[cur.station].km);
          var lim = geom.blockLimitKmh(cur.station, nxt.station);
          var stdNext = standardRunSec(dKm, lim, o);
          var avail = nextTime - cur.arr;
          var slack = avail - stdNext;
          var estDwell = 0;
          if (slack >= o.defaultArrOnlyDwellSec) {
            estDwell = o.defaultArrOnlyDwellSec;
          } else if (slack >= o.minDwellSec) {
            estDwell = Math.floor(slack);
          } else if (avail > 30) {
            estDwell = Math.min(o.minDwellSec, Math.max(0, Math.floor(avail - 20)));
          }
          if (estDwell > 0) {
            cur.dep = cur.arr + estDwell;
          }
        }
      }
    }

    var direction = train.direction ||
      (stops[stops.length - 1].station >= stops[0].station ? "down" : "up");
    var firstKm = stationList[stops[0].station].km;
    var lastKm = stationList[stops[stops.length - 1].station].km;
    var dirSign = lastKm !== firstKm
      ? (lastKm > firstKm ? 1 : -1)
      : (direction === "down" ? 1 : -1);

    var blocks = [];
    for (var i = 0; i < stops.length - 1; i++) {
      var A = stops[i], B = stops[i + 1];
      var stA = stationList[A.station];
      var stB = stationList[B.station];
      var kmA = stA.km;
      var kmB = stB.km;
      var distKm = Math.abs(kmB - kmA);
      var limit = geom.blockLimitKmh(A.station, B.station);
      var depA = A.dep != null ? A.dep : A.arr;
      var arrB, dwellB, estimated = false, longDwell = false;
      if (B.arr != null) {
        arrB = B.arr;
        dwellB = B.dep != null ? Math.max(0, B.dep - B.arr) : 0;
      } else if (B.dep != null) {
        estimated = true;
        var std = standardRunSec(distKm, limit, o);
        var arrEst = depA + std;
        var dwellEst = B.dep - arrEst;
        if (dwellEst < o.minDwellSec) {
          dwellB = Math.max(0, Math.min(o.minDwellSec, B.dep - depA - 10));
          arrB = B.dep - dwellB;
        } else {
          arrB = arrEst;
          dwellB = dwellEst;
          longDwell = dwellEst > o.longDwellSec;
        }
      } else {
        estimated = true;
        arrB = depA + standardRunSec(distKm, limit, o);
        dwellB = 0;
      }
      var runSec = Math.max(10, arrB - depA);
      var profile = solveProfile(distKm, runSec, limit, o);
      var isOutOfMapBlock = (stA.inMap === false || stB.inMap === false) ||
        (A.forceOutOfMapToNext === true) ||
        (B.forceOutOfMapFromPrev === true);
      blocks.push({
        fromStation: A.station,
        toStation: B.station,
        fromStationName: stA.name,
        toStationName: stB.name,
        kmFrom: kmA,
        kmTo: kmB,
        distKm: distKm,
        limitKmh: limit,
        depSec: depA,
        arrSec: depA + runSec,
        dwellAfterSec: dwellB,
        estimatedArrival: estimated,
        longDwell: longDwell,
        outOfMap: isOutOfMapBlock,
        lineHint: B.lineHint || stB.line || stA.line || null,
        profile: profile
      });
    }

    var first = stops[0], last = stops[stops.length - 1];
    var startSec = first.arr != null ? first.arr
      : (first.dep != null ? first.dep - 60 : (blocks[0] ? blocks[0].depSec : 0));
    var endSec = blocks.length ? blocks[blocks.length - 1].arrSec
      : (last.arr != null ? last.arr : last.dep);
    if (last.arr == null && last.dep != null && blocks.length) {
      endSec = Math.max(endSec, last.dep);
    }

    return {
      id: train.id,
      trainNumber: train.trainNumber || "",
      typeLabel: train.typeLabel || "普通",
      trainName: train.trainName || train.typeLabel || "普通",
      originLabel: train.originLabel || "",
      destinationLabel: train.destinationLabel || "",
      viaUenoTokyo: train.viaUenoTokyo != null ? !!train.viaUenoTokyo : null,
      direction: direction,
      dirSign: dirSign,
      stops: stops,
      blocks: blocks,
      startSec: startSec,
      endSec: endSec,
      geometry: geom,
      mapMinKm: o.mapMinKm != null ? o.mapMinKm : (geom.minKm != null ? geom.minKm : 0),
      mapTotalKm: o.mapTotalKm != null ? o.mapTotalKm : geom.totalKm,
      opts: o
    };
  }

  function blockStateAt(block, t) {
    var p = block.profile;
    var distKm, speed, acc, phase, torque;
    if (t < p.tAccel) {
      speed = p.a * t;
      distKm = (p.a * t * t / 2) / 3600;
      acc = p.a;
      phase = "加速";
      torque = clamp(0.9 * (p.a / 2.3), 0, 1);
    } else if (t < p.tAccel + p.tCruise) {
      var tc = t - p.tAccel;
      var v0 = p.peakKmh, v1 = p.brakeStartKmh;
      var slope = p.tCruise > 0 ? (v1 - v0) / p.tCruise : 0;
      speed = v0 + slope * tc;
      distKm = (p.peakKmh * p.tAccel / 2 + v0 * tc + slope * tc * tc / 2) / 3600;
      acc = slope;
      phase = p.coast ? "惰行" : "巡航";
      torque = p.coast ? 0 : 0.15;
    } else if (t < p.tAccel + p.tCruise + p.tBrake) {
      var tb = t - p.tAccel - p.tCruise;
      var vb = p.brakeStartKmh;
      speed = Math.max(0, vb - p.d * tb);
      var cruiseDist = (p.peakKmh + p.brakeStartKmh) / 2 * p.tCruise;
      distKm = (p.peakKmh * p.tAccel / 2 + cruiseDist + vb * tb - p.d * tb * tb / 2) / 3600;
      acc = speed > 0 ? -p.d : 0;
      phase = "減速";
      torque = -clamp(0.75 * (p.d / 2.5), 0, 1);
    } else {
      distKm = block.distKm;
      speed = 0;
      acc = 0;
      phase = "停車";
      torque = 0;
    }
    return { distKm: Math.min(distKm, block.distKm), speedKmh: speed, accKmhS: acc, phase: phase, torque: torque };
  }

  function stateAt(prepared, tSecRaw, opts) {
    var o = prepared.opts;
    var geom = prepared.geometry || DefaultStations;
    var holdEndpoints = !!(opts && opts.holdEndpoints);
    var t = normalizeServiceSec(tSecRaw);
    if (!prepared.blocks.length) {
      return { active: false };
    }
    if (t < prepared.startSec) {
      if (!holdEndpoints) return { active: false };
      var firstBlock = prepared.blocks[0];
      var preState = dwellState(prepared, firstBlock.fromStation, firstBlock, t, null);
      preState.beforeDeparture = true;
      preState.arrivedTerminal = false;
      return preState;
    }
    if (t > prepared.endSec) {
      if (!holdEndpoints) return { active: false };
      var lastBlock = prepared.blocks[prepared.blocks.length - 1];
      var postState = dwellState(prepared, lastBlock.toStation, null, t, lastBlock);
      postState.beforeDeparture = false;
      postState.arrivedTerminal = true;
      return postState;
    }
    var dirSign = prepared.dirSign;

    for (var i = 0; i < prepared.blocks.length; i++) {
      var block = prepared.blocks[i];
      var nextBlock = prepared.blocks[i + 1] || null;
      var dwellEnd = nextBlock ? nextBlock.depSec : prepared.endSec;

      if (t < block.depSec) {
        return dwellState(prepared, block.fromStation, block, t);
      }
      if (t <= block.arrSec) {
        var rel = t - block.depSec;
        var raw = blockStateAt(block, rel);
        var torque = raw.torque;
        var bounds = [block.profile.tAccel,
                      block.profile.tAccel + block.profile.tCruise,
                      block.profile.tAccel + block.profile.tCruise + block.profile.tBrake];
        for (var b = 0; b < bounds.length; b++) {
          var bt = bounds[b];
          if (rel > bt && rel < bt + o.torqueRampSec) {
            var before = blockStateAt(block, Math.max(0, bt - 0.01)).torque;
            var after = blockStateAt(block, bt + 0.01).torque;
            var x = (rel - bt) / o.torqueRampSec;
            var smooth = x * x * (3 - 2 * x);
            torque = before + (after - before) * smooth;
          }
        }
        if (torque < 0) torque *= clamp(raw.speedKmh / o.regenFadeHiKmh, 0, 1);

        var km = block.kmFrom + dirSign * raw.distKm;
        var mapMinKm = prepared.mapMinKm != null ? prepared.mapMinKm : 0;
        var mapMaxKm = prepared.mapTotalKm != null ? prepared.mapTotalKm : geom.totalKm;
        var outOfMap = !!block.outOfMap || km < mapMinKm - 0.001 || km > mapMaxKm + 0.001;
        var toStObj = geom.STATIONS[block.toStation];
        var fromStObj = geom.STATIONS[block.fromStation];
        return {
          active: true,
          km: km,
          stationFloat: geom.stationFloatFromKm(km),
          speedKmh: raw.speedKmh,
          accKmhS: raw.accKmhS,
          torque: torque,
          phase: raw.phase,
          fromStation: block.fromStation,
          toStation: block.toStation,
          fromStationName: fromStObj ? fromStObj.name : "",
          toStationName: toStObj ? toStObj.name : "",
          nextStation: nextStationIndex(geom, km, dirSign),
          nextStopStation: block.toStation,
          nextStopStationName: toStObj ? toStObj.name : "",
          nextArrivalSec: block.arrSec,
          dwellStation: raw.phase === "停車" ? block.toStation : null,
          dwellStationName: raw.phase === "停車" && toStObj ? toStObj.name : null,
          relaxedLimit: block.profile.relaxedLimit,
          outOfMap: outOfMap,
          lineHint: block.lineHint || (toStObj && toStObj.line) || null,
          arrivedTerminal: false,
          beforeDeparture: false,
          blockIndex: i
        };
      }
      if (t <= dwellEnd) {
        return dwellState(prepared, block.toStation, nextBlock || block, t, block);
      }
    }
    return { active: false };
  }

  function ridingStateAt(prepared, tSecRaw) {
    return stateAt(prepared, tSecRaw, { holdEndpoints: true });
  }

  function dwellState(prepared, stationIdx, nextBlock, t, arrivedBlock) {
    var geom = prepared.geometry || DefaultStations;
    var stObj = geom.STATIONS[stationIdx];
    var km = stObj.km;
    var nextIdx = nextBlock ? nextBlock.toStation : stationIdx;
    var nextObj = geom.STATIONS[nextIdx];
    var mapMinKm = prepared.mapMinKm != null ? prepared.mapMinKm : 0;
    var mapMaxKm = prepared.mapTotalKm != null ? prepared.mapTotalKm : geom.totalKm;
    var outOfMap = (stObj && stObj.inMap === false) || km < mapMinKm - 0.001 || km > mapMaxKm + 0.001;
    return {
      active: true,
      km: km,
      stationFloat: stationIdx,
      speedKmh: 0,
      accKmhS: 0,
      torque: 0,
      phase: "停車",
      fromStation: stationIdx,
      toStation: nextIdx,
      fromStationName: stObj ? stObj.name : "",
      toStationName: nextObj ? nextObj.name : "",
      nextStation: nextIdx,
      nextStopStation: nextIdx,
      nextStopStationName: nextObj ? nextObj.name : "",
      nextArrivalSec: nextBlock && nextBlock !== arrivedBlock ? nextBlock.arrSec : t,
      dwellStation: stationIdx,
      dwellStationName: stObj ? stObj.name : "",
      relaxedLimit: false,
      outOfMap: outOfMap,
      lineHint: (stObj && stObj.line) || (nextBlock && nextBlock.lineHint) || null,
      arrivedTerminal: false,
      beforeDeparture: false,
      blockIndex: arrivedBlock ? prepared.blocks.indexOf(arrivedBlock) : -1
    };
  }

  function nextStationIndex(geom, km, dirSign) {
    var st = geom.STATIONS;
    if (dirSign > 0) {
      for (var i = 0; i < st.length; i++) if (st[i].km > km + 1e-9) return i;
      return st.length - 1;
    }
    for (var j = st.length - 1; j >= 0; j--) if (st[j].km < km - 1e-9) return j;
    return 0;
  }

  var api = {
    DEFAULTS: DEFAULTS,
    normalizeServiceSec: normalizeServiceSec,
    standardRunSec: standardRunSec,
    solveProfile: solveProfile,
    prepareTrain: prepareTrain,
    stateAt: stateAt,
    ridingStateAt: ridingStateAt
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RideTrajectory = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
