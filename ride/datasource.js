/**
 * データ源インターフェース（計画3章）
 *
 * 内部形式（ODPT列車時刻表をサーバー側で変換した後の想定形式）:
 *   timetable = {
 *     sourceLabel: string,          // 例 "ODPT JR東日本列車時刻表（平日）" / "サンプルデータ"
 *     isSample: boolean,
 *     trains: [ {
 *       id, typeLabel, destinationLabel, direction: "down"|"up",
 *       stops: [ { station, dep|null, arr|null }, ... ]   // 走行順、時刻は運用日連続秒
 *     } ]
 *   }
 *
 * 実データ差し替え口:
 *   サーバー側（スペースのバックエンドまたはPiプロキシ）がODPTから取得・変換し、
 *   列車状態まで計算して配信するのが本番形（計画3.1）。
 *   ローカル開発では createTimetableSource(timetable) に内部形式を渡せば同じ
 *   statesAt(tSec) インターフェースで動く。時刻表JSON自体はリポジトリへ同梱しない。
 *
 * サンプルダイヤ生成器:
 *   ODPT実データ未取得のため、標準走行時間から機械生成した架空ダイヤを返す。
 *   実在の時刻表ではない。画面上にも「サンプルデータ」と明示すること。
 */
(function (root) {
  "use strict";

  var Stations = (typeof module !== "undefined" && module.exports)
    ? require("./stations.js") : root.RideStations;
  var Trajectory = (typeof module !== "undefined" && module.exports)
    ? require("./trajectory.js") : root.RideTrajectory;

  function createTimetableSource(timetable) {
    var prepared = timetable.trains.map(function (t) {
      return Trajectory.prepareTrain(t);
    });
    return {
      sourceLabel: timetable.sourceLabel,
      isSample: !!timetable.isSample,
      preparedTrains: prepared,
      statesAt: function (tSec) {
        var out = [];
        for (var i = 0; i < prepared.length; i++) {
          var st = Trajectory.stateAt(prepared[i], tSec);
          if (!st.active) continue;
          st.trainId = prepared[i].id;
          st.typeLabel = prepared[i].typeLabel;
          st.destinationLabel = prepared[i].destinationLabel;
          st.direction = prepared[i].direction;
          out.push(st);
        }
        return out;
      }
    };
  }

  // ---- サンプルダイヤ生成（架空・機械生成） ----

  function buildStops(stationIdxList, firstDepSec, dwellSec, runScale, longDwellAt) {
    var stops = [];
    var t = firstDepSec;
    for (var i = 0; i < stationIdxList.length; i++) {
      var idx = stationIdxList[i];
      var isFirst = i === 0;
      var isLast = i === stationIdxList.length - 1;
      if (isFirst) {
        stops.push({ station: idx, dep: t, arr: null });
      } else if (isLast) {
        stops.push({ station: idx, dep: null, arr: t });
      } else {
        // 中間駅は発時刻のみ（着時刻欠落の推定経路を通す）
        stops.push({ station: idx, dep: t, arr: null });
      }
      if (!isLast) {
        var next = stationIdxList[i + 1];
        var dist = Math.abs(Stations.STATIONS[next].km - Stations.STATIONS[idx].km);
        var limit = Stations.blockLimitKmh(idx, next);
        var run = Math.round(Trajectory.standardRunSec(dist, limit) * runScale / 10) * 10;
        var dwell = dwellSec;
        if (Stations.STATIONS[next].name === "横浜" || Stations.STATIONS[next].name === "小田原") dwell = 60;
        if (longDwellAt != null && next === longDwellAt) dwell = 300; // 待避想定の長時間停車
        t = t + run + (i + 1 === stationIdxList.length - 1 ? 0 : dwell);
      }
    }
    return stops;
  }

  function generateSampleTimetable() {
    var trains = [];
    var allDown = Stations.STATIONS.map(function (_, i) { return i; });
    var allUp = allDown.slice().reverse();
    var rapidDown = [6, 7, 9, 10, 13, 15];       // 大船・藤沢・茅ヶ崎・平塚・国府津・小田原
    var rapidUp = rapidDown.slice().reverse();
    var n = 0;

    // 普通（サンプル）: 5:00〜24:00、10分間隔、上下
    for (var dep = 5 * 3600; dep <= 24 * 3600; dep += 600) {
      n++;
      trains.push({
        id: "sample-local-down-" + n,
        typeLabel: "普通（サンプル）",
        destinationLabel: "熱海",
        direction: "down",
        stops: buildStops(allDown, dep, 30, 1.05, n % 6 === 0 ? 13 : null)
      });
      trains.push({
        id: "sample-local-up-" + n,
        typeLabel: "普通（サンプル）",
        destinationLabel: "東京・大宮方面",
        direction: "up",
        stops: buildStops(allUp, dep + 300, 30, 1.05, n % 6 === 3 ? 10 : null)
      });
    }
    // 快速（サンプル）: 大船〜小田原、30分間隔、上下（湘南新宿ライン大船以南の部分区間想定）
    for (var dep2 = 5 * 3600 + 900; dep2 <= 23 * 3600; dep2 += 1800) {
      n++;
      trains.push({
        id: "sample-rapid-down-" + n,
        typeLabel: "快速（サンプル）",
        destinationLabel: "小田原",
        direction: "down",
        stops: buildStops(rapidDown, dep2, 30, 1.0, null)
      });
      trains.push({
        id: "sample-rapid-up-" + n,
        typeLabel: "快速（サンプル）",
        destinationLabel: "新宿方面",
        direction: "up",
        stops: buildStops(rapidUp, dep2 + 900, 30, 1.0, null)
      });
    }
    // 深夜帯（24時超）確認用
    trains.push({
      id: "sample-late-down",
      typeLabel: "普通（サンプル）",
      destinationLabel: "小田原",
      direction: "down",
      stops: buildStops(allDown.slice(0, 16), 24 * 3600 + 1800, 30, 1.05, null)
    });

    return {
      sourceLabel: "サンプルデータ（標準走行時間から機械生成した架空ダイヤ）",
      isSample: true,
      trains: trains
    };
  }

  var api = {
    createTimetableSource: createTimetableSource,
    generateSampleTimetable: generateSampleTimetable
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RideDatasource = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
