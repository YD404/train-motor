/**
 * 速度軌跡生成エンジン（計画4.1〜4.4）
 *
 * 純粋関数のみ。ブラウザ（window.RideTrajectory）とNode（module.exports）の両方で使える。
 *
 * 入力（内部形式、ODPT変換後の想定形式）:
 *   train = {
 *     id, typeLabel, destinationLabel, direction: "down"|"up"（省略時は停車駅順から推定）,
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

  var Stations = (typeof module !== "undefined" && module.exports)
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
   * 実データ取得後は時刻表の駅間所要時間中央値から導出した値へ差し替える前提の初期値。
   */
  function standardRunSec(distKm, limitKmh, opts) {
    var o = Object.assign({}, DEFAULTS, opts || {});
    var vp = Math.min(limitKmh, o.cruiseTargetKmh);
    var a = o.accelKmhS, d = o.decelKmhS;
    // 加減速で稼ぐ距離 km
    var rampDist = (vp * vp / 2) * (1 / a + 1 / d) / 3600;
    if (distKm >= rampDist) {
      return vp / a + vp / d + (distKm - rampDist) * 3600 / vp;
    }
    // 三角プロファイル
    var vPeak = Math.sqrt(2 * distKm * 3600 / (1 / a + 1 / d));
    return vPeak * (1 / a + 1 / d);
  }

  /**
   * 1走行ブロックの速度プロファイルを解く。
   * 距離 distKm を runSec 秒で、初速・終速0で走る。
   * フェーズ: 加速(a) → 巡航/惰行(peak→brakeStartへ線形) → 減速(d)
   * 返り値: { peakKmh, brakeStartKmh, tAccel, tCruise, tBrake, a, d, coast,
   *           relaxedLimit, earlyWaitSec }
   * earlyWaitSec: 三角プロファイルでも時間が余る場合に到着駅で待つ秒数
   *   （位置は到着駅で停車として扱い、到着時刻の一致を保つ）
   */
  function solveProfile(distKm, runSec, limitKmh, opts) {
    var o = Object.assign({}, DEFAULTS, opts || {});
    var D = distKm * 3600; // km/h・秒 単位の距離

    function solveWith(a, d, limit, droop) {
      // 未知数 peak, tCruise。brakeStart = droop * peak
      // T = peak/a + tCruise + droop*peak/d
      // D = peak^2/(2a) + (peak+droop*peak)/2 * tCruise + (droop*peak)^2/(2d)
      var kT = 1 / a + droop / d;
      var kD = 1 / (2 * a) + droop * droop / (2 * d);
      var mid = (1 + droop) / 2;
      // tCruise = T - kT*peak を代入: D = kD*peak^2 + mid*peak*(T - kT*peak)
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

    // まず巡航（droop=1）で解き、peakが上限の95%未満で巡航が長ければ惰行（droop=0.94）で解き直す
    var sol = solveWith(o.accelKmhS, o.decelKmhS, limitKmh, 1);
    if (sol && sol.tCruise >= 0 && sol.peak <= limitKmh) {
      if (sol.tCruise > 30 && sol.peak < 0.95 * limitKmh) {
        var coastSol = solveWith(o.accelKmhS, o.decelKmhS, limitKmh, 0.94);
        if (coastSol && coastSol.tCruise >= 0 && coastSol.peak <= limitKmh) sol = coastSol;
      }
      return finalize(sol, false);
    }
    if (sol && sol.tCruise < 0 && sol.peak <= limitKmh) {
      // 三角プロファイル: tCruise=0 として距離からpeakを決める（余りは到着駅で待つ）
      var a0 = o.accelKmhS, d0 = o.decelKmhS;
      var peakTri = Math.sqrt(2 * D / (1 / a0 + 1 / d0));
      if (peakTri <= limitKmh) {
        return finalize({ peak: peakTri, tCruise: 0, a: a0, d: d0, droop: 1, limit: limitKmh }, false);
      }
    }
    // 破綻吸収: 加減速度引き上げ → 最高速度一時緩和（計画4.3。停車短縮は到着推定側で実施済み）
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
    // 最終フォールバック: 到着一致を優先し、必要量まで上限緩和→加減速度引き上げを続ける
    // （物理的に不可能な時刻表入力でも位置・到着の整合を壊さない。緩和として報告される）
    var sCap = solveWith(o.accelCapKmhS, o.decelCapKmhS, Infinity, 1);
    if (sCap && sCap.tCruise >= 0) return finalize(sCap, true);
    var scales = [1.5, 2, 3, 5, 10, 30];
    for (var j = 0; j < scales.length; j++) {
      var s3 = solveWith(o.accelCapKmhS * scales[j], o.decelCapKmhS * scales[j], Infinity, 1);
      if (s3 && s3.tCruise >= 0) return finalize(s3, true);
    }
    // ここには到達しない想定（平均速度そのもので巡航）
    var vAvg = D / runSec;
    return finalize({ peak: vAvg, tCruise: runSec, a: o.accelCapKmhS * 30, d: o.decelCapKmhS * 30, droop: 1, limit: limitKmh }, true);
  }

  /**
   * 列車を走行ブロック列へ変換する。
   * 着時刻欠落時は計画4.2の推定（次駅到着=当駅発+標準走行時間、残りは次駅停車。
   * 90秒超は長時間停車として全量停車、負値は最小停車まで短縮して走行圧縮）。
   */
  function prepareTrain(train, opts) {
    var o = Object.assign({}, DEFAULTS, opts || {});
    var stops = train.stops.map(function (s) {
      return {
        station: s.station,
        dep: normalizeServiceSec(s.dep),
        arr: normalizeServiceSec(s.arr)
      };
    });
    var direction = train.direction ||
      (stops[stops.length - 1].station >= stops[0].station ? "down" : "up");
    var dirSign = direction === "down" ? 1 : -1;

    var blocks = [];
    for (var i = 0; i < stops.length - 1; i++) {
      var A = stops[i], B = stops[i + 1];
      var kmA = Stations.STATIONS[A.station].km;
      var kmB = Stations.STATIONS[B.station].km;
      var distKm = Math.abs(kmB - kmA);
      var limit = Stations.blockLimitKmh(A.station, B.station);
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
          // 標準より速い: 停車を最小まで短縮し、走行時間を圧縮して解く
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
      blocks.push({
        fromStation: A.station,
        toStation: B.station,
        kmFrom: kmA,
        kmTo: kmB,
        distKm: distKm,
        limitKmh: limit,
        depSec: depA,
        arrSec: depA + runSec,
        dwellAfterSec: dwellB,
        estimatedArrival: estimated,
        longDwell: longDwell,
        profile: profile
      });
    }

    var first = stops[0], last = stops[stops.length - 1];
    var startSec = first.arr != null ? first.arr
      : (first.dep != null ? first.dep - 60 : (blocks[0] ? blocks[0].depSec : 0));
    var endSec = blocks.length ? blocks[blocks.length - 1].arrSec
      : (last.arr != null ? last.arr : last.dep);
    // 終端駅で発時刻のみ（区間外へ直通）なら発車時点で範囲外
    if (last.arr == null && last.dep != null && blocks.length) {
      endSec = Math.max(endSec, last.dep);
    }

    return {
      id: train.id,
      typeLabel: train.typeLabel || "普通",
      destinationLabel: train.destinationLabel || "",
      direction: direction,
      dirSign: dirSign,
      stops: stops,
      blocks: blocks,
      startSec: startSec,
      endSec: endSec,
      opts: o
    };
  }

  // ブロック内 t 秒（発車から）の生状態（トルクランプ前）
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
      // 到着済み（earlyWait含む）: 到着駅で停車
      distKm = block.distKm;
      speed = 0;
      acc = 0;
      phase = "停車";
      torque = 0;
    }
    return { distKm: Math.min(distKm, block.distKm), speedKmh: speed, accKmhS: acc, phase: phase, torque: torque };
  }

  function stateAt(prepared, tSecRaw) {
    var o = prepared.opts;
    var t = normalizeServiceSec(tSecRaw);
    if (t < prepared.startSec || t > prepared.endSec || !prepared.blocks.length) {
      return { active: false };
    }
    var dirSign = prepared.dirSign;

    // 停車中か走行中かを判定
    for (var i = 0; i < prepared.blocks.length; i++) {
      var block = prepared.blocks[i];
      var nextBlock = prepared.blocks[i + 1] || null;
      var dwellEnd = nextBlock ? nextBlock.depSec : prepared.endSec;

      if (t < block.depSec) {
        // 始発駅で発車待ち
        return dwellState(prepared, block.fromStation, block, t);
      }
      if (t <= block.arrSec) {
        var rel = t - block.depSec;
        var raw = blockStateAt(block, rel);
        // トルクランプ（計画4.4）: フェーズ境界から torqueRampSec の間を平滑化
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
        // 低速域の回生失効フェード（計画4.4）
        if (torque < 0) torque *= clamp(raw.speedKmh / o.regenFadeHiKmh, 0, 1);

        var km = block.kmFrom + dirSign * raw.distKm;
        return {
          active: true,
          km: km,
          stationFloat: Stations.stationFloatFromKm(km),
          speedKmh: raw.speedKmh,
          accKmhS: raw.accKmhS,
          torque: torque,
          phase: raw.phase,
          fromStation: block.fromStation,
          toStation: block.toStation,
          nextStation: nextStationIndex(km, dirSign),
          nextStopStation: block.toStation,
          nextArrivalSec: block.arrSec,
          dwellStation: raw.phase === "停車" ? block.toStation : null,
          relaxedLimit: block.profile.relaxedLimit,
          blockIndex: i
        };
      }
      if (t <= dwellEnd) {
        return dwellState(prepared, block.toStation, nextBlock || block, t, block);
      }
    }
    return { active: false };
  }

  function dwellState(prepared, stationIdx, nextBlock, t, arrivedBlock) {
    var km = Stations.STATIONS[stationIdx].km;
    return {
      active: true,
      km: km,
      stationFloat: stationIdx,
      speedKmh: 0,
      accKmhS: 0,
      torque: 0,
      phase: "停車",
      fromStation: stationIdx,
      toStation: nextBlock ? nextBlock.toStation : stationIdx,
      nextStation: nextBlock ? nextBlock.toStation : stationIdx,
      nextStopStation: nextBlock ? nextBlock.toStation : stationIdx,
      nextArrivalSec: nextBlock && nextBlock !== arrivedBlock ? nextBlock.arrSec : t,
      dwellStation: stationIdx,
      relaxedLimit: false,
      blockIndex: arrivedBlock ? prepared.blocks.indexOf(arrivedBlock) : -1
    };
  }

  function nextStationIndex(km, dirSign) {
    var st = Stations.STATIONS;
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
    stateAt: stateAt
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RideTrajectory = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
