/**
 * 時刻表データ源・マルチ路線プロバイダ層
 *
 * 路線定義（ride/data/lines.json）と時刻表データ（static-json / 将来のODPT API）を
 * 統一インターフェースへ変換し、statesAt(tSec) で列車状態を返す。
 * 路線名・駅一覧・ダイヤファイルパスはコードへハードコードしない。
 *
 * プロバイダ拡張:
 *   registerProvider(name, async (lineConfig, calendarId, opts) => rawTimetable)
 *   - 既定組み込み: "static-json"（ride/data/timetables/*.json）
 *   - ODPT互換組み込み: "odpt-api"（odpt:TrainTimetable[] を adaptOdptTrainTimetables で変換）
 */
(function (root) {
  "use strict";

  var isNode = (typeof module !== "undefined" && module.exports);
  var Stations = isNode ? require("./stations.js") : root.RideStations;
  var Trajectory = isNode ? require("./trajectory.js") : root.RideTrajectory;

  // ---- 時刻・カレンダーユーティリティ ----

  function parseHmToSec(hm) {
    if (hm == null || hm === "") return null;
    if (typeof hm === "number" && isFinite(hm)) return hm;
    var m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(hm).trim());
    if (!m) return null;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + (m[3] ? Number(m[3]) : 0);
  }

  // 春分日・秋分日の簡易計算式（1980〜2099年対応）
  function vernalEquinoxDay(y) {
    return Math.floor(20.8431 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
  }
  function autumnEquinoxDay(y) {
    return Math.floor(23.2488 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
  }
  function nthWeekdayDay(y, m, weekday, n) {
    var first = new Date(y, m - 1, 1).getDay();
    var diff = (weekday - first + 7) % 7;
    return 1 + diff + (n - 1) * 7;
  }

  function isBaseJapaneseHoliday(y, m, d) {
    if (m === 1 && d === 1) return true;                                  // 元日
    if (m === 1 && d === nthWeekdayDay(y, 1, 1, 2)) return true;          // 成人の日
    if (m === 2 && d === 11) return true;                                 // 建国記念の日
    if (m === 2 && d === 23) return true;                                 // 天皇誕生日
    if (m === 3 && d === vernalEquinoxDay(y)) return true;                // 春分の日
    if (m === 4 && d === 29) return true;                                 // 昭和の日
    if (m === 5 && (d === 3 || d === 4 || d === 5)) return true;          // 憲法記念日・みどりの日・こどもの日
    if (m === 7 && d === nthWeekdayDay(y, 7, 1, 3)) return true;          // 海の日
    if (m === 8 && d === 11) return true;                                 // 山の日
    if (m === 9 && d === nthWeekdayDay(y, 9, 1, 3)) return true;          // 敬老の日
    if (m === 9 && d === autumnEquinoxDay(y)) return true;                // 秋分の日
    if (m === 10 && d === nthWeekdayDay(y, 10, 1, 2)) return true;        // スポーツの日
    if (m === 11 && (d === 3 || d === 23)) return true;                   // 文化の日・勤労感謝の日
    return false;
  }

  function isJapaneseHoliday(y, m, d) {
    if (isBaseJapaneseHoliday(y, m, d)) return true;
    // 振替休日（日曜の祝日と連続する祝日の翌日）
    var cur = new Date(y, m - 1, d);
    for (var back = 1; back <= 4; back++) {
      var prev = new Date(y, m - 1, d - back);
      var py = prev.getFullYear(), pm = prev.getMonth() + 1, pd = prev.getDate();
      if (!isBaseJapaneseHoliday(py, pm, pd)) break;
      if (prev.getDay() === 0) return true;
    }
    // 国民の休日（前日と翌日が祝日）
    var prev1 = new Date(y, m - 1, d - 1);
    var next1 = new Date(y, m - 1, d + 1);
    if (isBaseJapaneseHoliday(prev1.getFullYear(), prev1.getMonth() + 1, prev1.getDate()) &&
        isBaseJapaneseHoliday(next1.getFullYear(), next1.getMonth() + 1, next1.getDate())) {
      return true;
    }
    return false;
  }

  /**
   * 運用日（午前4時境界）に基づき "weekday" または "holiday" を返す。
   */
  function detectCalendarId(dateObj) {
    var d = dateObj ? new Date(dateObj.getTime()) : new Date();
    if (d.getHours() < 4) {
      d.setDate(d.getDate() - 1);
    }
    var dow = d.getDay();
    if (dow === 0 || dow === 6) return "holiday";
    if (isJapaneseHoliday(d.getFullYear(), d.getMonth() + 1, d.getDate())) return "holiday";
    return "weekday";
  }

  // ---- JSON読み込み抽象化（ブラウザ: fetch / Node: fs） ----

  function loadJsonResource(urlOrRelPath, baseDir) {
    if (isNode && !/^https?:\/\//i.test(urlOrRelPath)) {
      var fs = require("fs");
      var path = require("path");
      var rootDir = baseDir || __dirname;
      var absPath = path.isAbsolute(urlOrRelPath) ? urlOrRelPath : path.join(rootDir, urlOrRelPath);
      return Promise.resolve(JSON.parse(fs.readFileSync(absPath, "utf8")));
    }
    var targetUrl = baseDir ? (baseDir.replace(/\/+$/, "") + "/" + urlOrRelPath.replace(/^\/+/, "")) : urlOrRelPath;
    return fetch(targetUrl).then(function (res) {
      if (!res.ok) throw new Error("Failed to load " + targetUrl + " (HTTP " + res.status + ")");
      return res.json();
    });
  }

  // ---- ODPT v4 アダプタ ----

  var ODPT_TYPE_LABEL = {
    "Local": "普通",
    "Rapid": "快速",
    "SpecialRapid": "特別快速",
    "CommuterRapid": "通勤快速",
    "LimitedExpress": "特急",
    "Express": "急行"
  };

  function stripOdptPrefix(uri, stationTitleMap) {
    if (!uri) return "";
    if (stationTitleMap && stationTitleMap[uri]) return stationTitleMap[uri];
    var parts = String(uri).split(".");
    return parts[parts.length - 1] || String(uri);
  }

  /**
   * ODPT v4 の odpt:TrainTimetable 配列を本システムの標準時刻表形式へ変換する。
   */
  function adaptOdptTrainTimetables(odptList, opts) {
    var o = opts || {};
    var stMap = o.stationTitleMap || {};
    var typeMap = o.trainTypeTitleMap || {};
    var trains = (odptList || []).map(function (item, idx) {
      var dirUri = item["odpt:railDirection"] || "";
      var direction = /Inbound/i.test(dirUri) ? "up" : "down";
      var typeUri = item["odpt:trainType"] || "";
      var typeKey = stripOdptPrefix(typeUri);
      var trainType = typeMap[typeUri] || ODPT_TYPE_LABEL[typeKey] || typeKey || "普通";
      var trainNameObj = item["odpt:trainName"];
      var trainName = (trainNameObj && typeof trainNameObj === "object")
        ? (trainNameObj.ja || trainType)
        : (trainNameObj || trainType);
      var origins = item["odpt:originStation"] || [];
      var dests = item["odpt:destinationStation"] || [];
      var objs = item["odpt:trainTimetableObject"] || [];
      var stops = [];
      for (var i = 0; i < objs.length; i++) {
        var ob = objs[i];
        var stUri = ob["odpt:departureStation"] || ob["odpt:arrivalStation"];
        if (!stUri) continue;
        var stName = stripOdptPrefix(stUri, stMap);
        var entry = { s: stName };
        if (ob["odpt:arrivalTime"]) entry.a = ob["odpt:arrivalTime"];
        if (ob["odpt:departureTime"]) entry.d = ob["odpt:departureTime"];
        if (!entry.a && !entry.d) continue;
        if (stops.length && stops[stops.length - 1].s === stName) {
          if (entry.a) stops[stops.length - 1].a = entry.a;
          if (entry.d) stops[stops.length - 1].d = entry.d;
        } else {
          stops.push(entry);
        }
      }
      var stopSet = Object.create(null);
      for (var j = 0; j < stops.length; j++) stopSet[stops[j].s] = true;
      var origName = origins.length ? stripOdptPrefix(origins[0], stMap) : (stops[0] ? stops[0].s : "");
      var destName = dests.length ? stripOdptPrefix(dests[0], stMap) : (stops.length ? stops[stops.length - 1].s : "");
      return {
        id: item["owl:sameAs"] || ("odpt." + (item["odpt:trainNumber"] || idx) + "." + idx),
        trainNumber: item["odpt:trainNumber"] || "",
        direction: direction,
        odptRailDirection: dirUri,
        trainType: trainType,
        odptTrainType: typeUri,
        trainName: trainName,
        origin: origName,
        destination: destName,
        operationKind: "regular",
        operationNote: "",
        viaUenoTokyo: !!(stopSet["上野"] && stopSet["東京"]),
        stops: stops
      };
    });

    return {
      schemaVersion: "1.0",
      provider: "odpt-api",
      railway: o.odptRailway || "",
      lineId: o.lineId || "",
      lineName: o.lineName || "",
      calendarId: o.calendarId || "weekday",
      calendarLabel: o.calendarLabel || "",
      source: o.sourceLabel || "ODPT 列車時刻表",
      trains: trains
    };
  }

  // ---- プロバイダレジストリ ----

  var providers = Object.create(null);

  function registerProvider(name, loaderFn) {
    providers[name] = loaderFn;
  }

  registerProvider("static-json", function (lineConfig, calendarId, opts) {
    var srcCfg = lineConfig.timetableSource || {};
    var cals = srcCfg.calendars || {};
    var calEntry = cals[calendarId] || cals.weekday || cals[Object.keys(cals)[0]];
    if (!calEntry || !calEntry.url) {
      return Promise.reject(new Error("Timetable URL not configured for " + lineConfig.id + " / " + calendarId));
    }
    return loadJsonResource(calEntry.url, opts && opts.baseDir);
  });

  registerProvider("odpt-api", function (lineConfig, calendarId, opts) {
    var srcCfg = lineConfig.timetableSource || {};
    var cals = srcCfg.calendars || {};
    var calEntry = cals[calendarId] || cals.weekday || {};
    var endpoint = (calEntry && calEntry.endpoint) || srcCfg.endpoint;
    if (!endpoint) {
      return Promise.reject(new Error("ODPT endpoint not configured for " + lineConfig.id));
    }
    var params = [];
    if (lineConfig.odptRailway) params.push("odpt:railway=" + encodeURIComponent(lineConfig.odptRailway));
    if (calEntry && calEntry.odptCalendar) params.push("odpt:calendar=" + encodeURIComponent(calEntry.odptCalendar));
    if (opts && opts.consumerKey) params.push("acl:consumerKey=" + encodeURIComponent(opts.consumerKey));
    var url = endpoint + (endpoint.indexOf("?") >= 0 ? "&" : "?") + params.join("&");
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error("ODPT fetch failed (HTTP " + res.status + ")");
      return res.json();
    }).then(function (list) {
      return adaptOdptTrainTimetables(list, {
        odptRailway: lineConfig.odptRailway,
        lineId: lineConfig.id,
        lineName: lineConfig.name,
        calendarId: calendarId,
        calendarLabel: calEntry.label || calendarId,
        sourceLabel: srcCfg.sourceLabel || "ODPT 列車時刻表",
        stationTitleMap: srcCfg.stationTitleMap || {}
      });
    });
  });

  // ---- 区間射影（全線時刻表 -> 有効走行区間） ----

  function stopsSignature(stops) {
    var parts = [];
    for (var i = 0; i < stops.length; i++) {
      parts.push(stops[i].station + ":" + (stops[i].arr != null ? stops[i].arr : "") + "/" + (stops[i].dep != null ? stops[i].dep : ""));
    }
    return parts.join("|");
  }

  function joinTrainNames(a, b, typeLabel) {
    if (!a) return b || "";
    if (!b || a === b) return a;
    var prefix = typeLabel ? (typeLabel + " ") : "";
    var cleanB = (prefix && b.indexOf(prefix) === 0) ? b.slice(prefix.length) : b;
    return joinUniqueLabels(a, cleanB);
  }

  function inferSouthTag(stops, coreTag, northTag) {
    var hasIzukyu = false;
    var hasIto = false;
    var hasYokosuka = false;
    var hasTokaido = false;
    for (var i = 0; i < (stops || []).length; i++) {
      var s = stops[i];
      if (s.line === "izukyu") hasIzukyu = true;
      else if (s.line === "ito") hasIto = true;
      else if (s.line === "yokosuka") hasYokosuka = true;
      else if (s.line === "tokaido") {
        if (coreTag === "ssl" ? s.km > 46.6 : s.km > 0.1) {
          hasTokaido = true;
        }
      }
    }
    if (hasIzukyu) return "izukyu";
    if (hasIto) return "ito";
    if (hasYokosuka) return "yokosuka";
    if (hasTokaido) return "tokaido";
    if (coreTag === "ssl" && northTag === "utsunomiya") return "yokosuka";
    return null;
  }

  function joinUniqueLabels(a, b) {
    if (!a) return b || "";
    if (!b || a === b) return a;
    var items = a.split("・");
    if (items.indexOf(b) >= 0) return a;
    return a + "・" + b;
  }

  /**
   * 全線時刻表データを有効区間ジオメトリへ射影し、Trajectory入力形式へ変換する。
   */
  function projectTimetableToCorridor(rawTimetable, lineConfig, opts) {
    var o = opts || {};
    var aliases = o.stationAliases || {};
    var geometry = o.geometry || Stations.createLineGeometry(lineConfig, aliases);
    var includeExtra = !!o.includeExtra;
    var includeTimeChange = !!o.includeTimeChange;
    var mergeCoupled = o.mergeCoupled !== false;

    var projected = [];
    var coupledIndex = Object.create(null);

    var rawTrains = (rawTimetable && rawTimetable.trains) ? rawTimetable.trains : [];
    for (var i = 0; i < rawTrains.length; i++) {
      var rt = rawTrains[i];
      var opKind = rt.operationKind || "regular";
      if (opKind === "extra" && !includeExtra) continue;
      if (opKind === "timeChange" && !includeTimeChange) continue;

      var mapped = [];
      var rawStops = rt.stops || [];
      for (var j = 0; j < rawStops.length; j++) {
        var rs = rawStops[j];
        var stIdx = geometry.resolveStationIndex(rs.s != null ? rs.s : rs.station, aliases);
        if (stIdx < 0) continue;
        var arrSec = parseHmToSec(rs.a != null ? rs.a : rs.arr);
        var depSec = parseHmToSec(rs.d != null ? rs.d : rs.dep);
        if (arrSec == null && depSec == null) continue;
        if (mapped.length && mapped[mapped.length - 1].station === stIdx) {
          if (arrSec != null) mapped[mapped.length - 1].arr = arrSec;
          if (depSec != null) mapped[mapped.length - 1].dep = depSec;
        } else {
          mapped.push({ station: stIdx, arr: arrSec, dep: depSec });
        }
      }

      if (mapped.length < 2) continue;

      // 走行方向を区間内の駅順から決定し、逆行・同一駅重複を除外
      var firstIdx = mapped[0].station;
      var lastIdx = mapped[mapped.length - 1].station;
      if (firstIdx === lastIdx) continue;
      var dir = lastIdx > firstIdx ? "down" : "up";
      var dirSign = dir === "down" ? 1 : -1;

      var monotonic = true;
      for (var m = 1; m < mapped.length; m++) {
        if ((mapped[m].station - mapped[m - 1].station) * dirSign <= 0) {
          monotonic = false;
          break;
        }
      }
      if (!monotonic) continue;

      var destLabel = rt.destination || geometry.STATIONS[lastIdx].name;
      var typeLabel = rt.trainType || "普通";
      var trainName = rt.trainName || typeLabel;
      var trainNum = rt.trainNumber || "";

      // 併結列車（同一列車番号・同一時刻・同一停車駅、例: サンライズ出雲/瀬戸）を1本に統合
      if (mergeCoupled && trainNum) {
        var sig = dir + "|" + trainNum + "|" + stopsSignature(mapped);
        if (Object.prototype.hasOwnProperty.call(coupledIndex, sig)) {
          var existing = projected[coupledIndex[sig]];
          existing.destinationLabel = joinUniqueLabels(existing.destinationLabel, destLabel);
          if (trainName && existing.trainName !== trainName) {
            existing.trainName = joinTrainNames(existing.trainName, trainName, existing.typeLabel);
          }
          continue;
        }
        coupledIndex[sig] = projected.length;
      }

      var entry = {
        id: rt.id || (lineConfig.id + "." + dir + "." + i),
        trainNumber: trainNum,
        typeLabel: typeLabel,
        trainName: trainName,
        originLabel: rt.origin || geometry.STATIONS[firstIdx].name,
        destinationLabel: destLabel,
        viaUenoTokyo: rt.viaUenoTokyo != null ? !!rt.viaUenoTokyo : null,
        operationNote: rt.operationNote || "",
        direction: dir,
        stops: mapped,
        _rawTrain: rt
      };
      projected.push(entry);
    }

    var calLabel = rawTimetable.calendarLabel || (o.calendarId === "holiday" ? "土曜・休日" : "平日");
    var baseLabel = (lineConfig.timetableSource && lineConfig.timetableSource.sourceLabel) ||
      rawTimetable.source || "時刻表データ";

    return {
      sourceLabel: baseLabel + "（" + calLabel + "）",
      isSample: false,
      lineId: lineConfig.id,
      lineName: lineConfig.name,
      calendarId: rawTimetable.calendarId || o.calendarId || "weekday",
      calendarLabel: calLabel,
      edition: rawTimetable.edition || "",
      trains: projected
    };
  }

  // ---- 直通延長ルート構築（地図範囲外でも乗車継続するため） ----

  function canonicalStationName(name, aliases) {
    var s = String(name || "").trim();
    return (aliases && aliases[s]) ? aliases[s] : s;
  }

  function inferLineTag(lineId) {
    if (!lineId) return "";
    if (/Takasaki/i.test(lineId)) return "takasaki";
    if (/Utsunomiya/i.test(lineId)) return "utsunomiya";
    if (/Tokaido/i.test(lineId)) return "tokaido";
    return "";
  }

  function stopTimeSec(stop) {
    var t = stop.dep != null ? stop.dep : stop.arr;
    return t != null ? Trajectory.normalizeServiceSec(t) : null;
  }

  function rawStopSec(rs) {
    var a = parseHmToSec(rs.a != null ? rs.a : rs.arr);
    var d = parseHmToSec(rs.d != null ? rs.d : rs.dep);
    return {
      arr: a != null ? Trajectory.normalizeServiceSec(a) : null,
      dep: d != null ? Trajectory.normalizeServiceSec(d) : null
    };
  }

  function buildStationLookup(lineConfig, throughEntries, aliases) {
    var map = Object.create(null);
    var baseStations = Array.isArray(lineConfig && lineConfig.stations) ? lineConfig.stations : [];
    for (var i = 0; i < baseStations.length; i++) {
      var st = baseStations[i];
      var name = canonicalStationName(st.name, aliases);
      map[name] = {
        name: name,
        km: Number(st.km),
        limitToNextKmh: st.limitToNextKmh != null ? Number(st.limitToNextKmh) : 110,
        code: st.code || "",
        inMap: true,
        line: st.line || inferLineTag(lineConfig.id)
      };
    }
    var extStations = Array.isArray(lineConfig && lineConfig.extensionStations) ? lineConfig.extensionStations : [];
    for (var j = 0; j < extStations.length; j++) {
      var ex = extStations[j];
      var exName = canonicalStationName(ex.name, aliases);
      if (map[exName]) continue;
      map[exName] = {
        name: exName,
        km: Number(ex.km),
        limitToNextKmh: ex.limitToNextKmh != null ? Number(ex.limitToNextKmh) : 100,
        code: ex.code || "",
        inMap: false,
        line: ex.line || ""
      };
    }
    for (var k = 0; k < (throughEntries || []).length; k++) {
      var te = throughEntries[k];
      var sign = (te.throughCfg && te.throughCfg.coordSign != null) ? Number(te.throughCfg.coordSign) : -1;
      var lineTag = inferLineTag(te.lineConfig && te.lineConfig.id);
      var tStations = Array.isArray(te.lineConfig && te.lineConfig.stations) ? te.lineConfig.stations : [];
      for (var m = 0; m < tStations.length; m++) {
        var ts = tStations[m];
        var tsName = canonicalStationName(ts.name, aliases);
        if (map[tsName]) continue;
        map[tsName] = {
          name: tsName,
          km: Number(ts.km) * sign,
          limitToNextKmh: ts.limitToNextKmh != null ? Number(ts.limitToNextKmh) : 110,
          code: ts.code || "",
          inMap: false,
          line: ts.line || lineTag
        };
      }
    }
    return map;
  }

  function findThroughContinuation(rawTrain, dir, throughEntries, aliases) {
    if (!rawTrain || !rawTrain.trainNumber || !throughEntries || !throughEntries.length) return null;
    var rawStops = rawTrain.stops || [];
    if (!rawStops.length) return null;

    var destCanon = canonicalStationName(rawTrain.destination || "", aliases);
    var stopByName = Object.create(null);
    for (var i = 0; i < rawStops.length; i++) {
      var nm = canonicalStationName(rawStops[i].s != null ? rawStops[i].s : rawStops[i].station, aliases);
      stopByName[nm] = rawStopSec(rawStops[i]);
    }
    var lastRaw = rawStops[rawStops.length - 1];
    var lastRawSecObj = rawStopSec(lastRaw);
    var lastRawTime = lastRawSecObj.dep != null ? lastRawSecObj.dep : lastRawSecObj.arr;
    if (lastRawTime == null) return null;

    for (var e = 0; e < throughEntries.length; e++) {
      var entry = throughEntries[e];
      if (entry.throughCfg && entry.throughCfg.direction && entry.throughCfg.direction !== dir) continue;
      var cands = (entry.byTrainNumber && entry.byTrainNumber[rawTrain.trainNumber]) || [];
      for (var c = 0; c < cands.length; c++) {
        var cand = cands[c];
        if (!cand.continuesFromPrev) continue;
        if (cand.direction !== "down") continue;
        var candStops = cand.stops || [];
        if (candStops.length < 2) continue;

        var candDest = canonicalStationName(cand.destination || "", aliases);
        var candLastName = canonicalStationName(candStops[candStops.length - 1].s, aliases);
        var destMatch = !destCanon ||
          candDest === destCanon ||
          candLastName === destCanon ||
          (destCanon === "前橋" && candLastName === "新前橋");
        if (!destMatch) continue;

        // 共通駅がある場合は発時刻の近接を確認、ない場合（湘南新宿ライン等）は横浜→赤羽等の連続時間を検証
        var sharedChecked = false;
        var timeOk = false;
        for (var s = 0; s < candStops.length; s++) {
          var csName = canonicalStationName(candStops[s].s, aliases);
          if (stopByName[csName]) {
            sharedChecked = true;
            var aSec = stopByName[csName].dep != null ? stopByName[csName].dep : stopByName[csName].arr;
            var bObj = rawStopSec(candStops[s]);
            var bSec = bObj.dep != null ? bObj.dep : bObj.arr;
            if (aSec != null && bSec != null && Math.abs(bSec - aSec) <= 300) {
              timeOk = true;
              break;
            }
          }
        }
        if (!sharedChecked) {
          var firstObj = rawStopSec(candStops[0]);
          var firstSec = firstObj.dep != null ? firstObj.dep : firstObj.arr;
          if (firstSec != null) {
            var gap = firstSec - lastRawTime;
            if (gap >= 600 && gap <= 5400) timeOk = true;
          }
        }
        if (timeOk) {
          return {
            train: cand,
            lineTag: inferLineTag(entry.lineConfig && entry.lineConfig.id),
            stationLookup: entry.stationLookup
          };
        }
      }
    }
    return null;
  }

  function buildExtendedPreparedTrain(projectedTrain, lineConfig, corridorGeom, baseStationLookup, throughEntries, aliases) {
    var rt = projectedTrain._rawTrain;
    if (!rt || !rt.stops || !rt.stops.length) return null;

    var dir = projectedTrain.direction;
    var dirSign = dir === "down" ? 1 : -1;
    var cont = (dir === "up") ? findThroughContinuation(rt, dir, throughEntries, aliases) : null;
    var lineOverrideLookup = cont && cont.stationLookup ? cont.stationLookup : null;

    function resolveStationDef(name) {
      if (lineOverrideLookup && lineOverrideLookup[name] && !baseStationLookup[name]) {
        return lineOverrideLookup[name];
      }
      var base = baseStationLookup[name];
      if (!base) return null;
      if (cont && cont.lineTag && !base.inMap) {
        return Object.assign({}, base, { line: cont.lineTag });
      }
      return base;
    }

    var combined = [];
    function appendRawStops(rawList) {
      for (var i = 0; i < rawList.length; i++) {
        var rs = rawList[i];
        var nm = canonicalStationName(rs.s != null ? rs.s : rs.station, aliases);
        var def = resolveStationDef(nm);
        if (!def) continue;
        var secObj = rawStopSec(rs);
        if (secObj.arr == null && secObj.dep == null) continue;
        if (combined.length && combined[combined.length - 1].name === nm) {
          if (secObj.arr != null) combined[combined.length - 1].arr = secObj.arr;
          if (secObj.dep != null) combined[combined.length - 1].dep = secObj.dep;
        } else {
          combined.push({
            name: nm,
            km: def.km,
            arr: secObj.arr,
            dep: secObj.dep,
            def: def
          });
        }
      }
    }

    appendRawStops(rt.stops);
    if (cont && cont.train && cont.train.stops) {
      // 重複先頭駅（例: 東京・上野）を重複させず末尾から接続する
      var existingIdx = Object.create(null);
      for (var ci = 0; ci < combined.length; ci++) existingIdx[combined[ci].name] = ci;
      var cStops = cont.train.stops;
      var lastMatchedIdx = -1;
      for (var cs = 0; cs < cStops.length; cs++) {
        var csName = canonicalStationName(cStops[cs].s, aliases);
        var csSec = rawStopSec(cStops[cs]);
        if (Object.prototype.hasOwnProperty.call(existingIdx, csName)) {
          var exSlot = combined[existingIdx[csName]];
          if (csSec.arr != null && exSlot.arr == null) exSlot.arr = csSec.arr;
          if (csSec.dep != null) exSlot.dep = csSec.dep;
          lastMatchedIdx = cs;
        } else if (lastMatchedIdx >= 0 || !combined.length) {
          appendRawStops([cStops[cs]]);
        }
      }
      if (lastMatchedIdx < 0) {
        appendRawStops(cStops);
      }
    }

    // 最終既知駅の先に行先駅（沼津・前橋・新宿・高松/出雲市等）と到着時刻がある場合は終点ブロックを補完
    if (combined.length >= 2 && rt.destination) {
      var destName = canonicalStationName(String(rt.destination).replace(/・.*$/, ""), aliases);
      var lastEntry = combined[combined.length - 1];
      if (destName && lastEntry.name !== destName) {
        var destDef = resolveStationDef(destName);
        var destSecRaw = parseHmToSec(rt.destinationTime);
        var lastT = stopTimeSec(lastEntry);
        if (destDef && destSecRaw != null && lastT != null) {
          var destSec = Trajectory.normalizeServiceSec(destSecRaw);
          while (destSec <= lastT) destSec += 24 * 3600;
          var kmStep = (destDef.km - lastEntry.km) * dirSign;
          if (kmStep > 0.1 && destSec - lastT >= 60 && destSec - lastT <= 16 * 3600) {
            combined.push({
              name: destName,
              km: destDef.km,
              arr: destSec,
              dep: null,
              def: destDef
            });
          }
        }
      }
    }

    if (combined.length < 2) return null;

    // 地図内区間から外へ出ていない場合は延長不要（corridor版をそのまま使う）
    var hasOutOfMap = false;
    for (var h = 0; h < combined.length; h++) {
      if (!combined[h].def.inMap) {
        hasOutOfMap = true;
        break;
      }
    }
    if (!hasOutOfMap) return null;

    // 走行方向のkm単調性と時刻単調性を検証
    for (var v = 1; v < combined.length; v++) {
      if ((combined[v].km - combined[v - 1].km) * dirSign <= 0) return null;
      var prevT = stopTimeSec(combined[v - 1]);
      var curT = combined[v].arr != null ? combined[v].arr : combined[v].dep;
      if (prevT != null && curT != null && curT < prevT) return null;
    }

    // 列車専用ジオメトリ（地図内駅 + 本列車が通る地図外駅をkm昇順で構築）
    var stationMap = Object.create(null);
    var routeStations = [];
    for (var bi = 0; bi < corridorGeom.STATIONS.length; bi++) {
      var cst = corridorGeom.STATIONS[bi];
      stationMap[cst.name] = true;
      routeStations.push({
        name: cst.name,
        km: cst.km,
        limitToNextKmh: cst.limitToNextKmh,
        code: cst.code,
        inMap: true,
        line: cst.line || inferLineTag(lineConfig.id)
      });
    }
    for (var ei = 0; ei < combined.length; ei++) {
      var cdef = combined[ei].def;
      if (!stationMap[cdef.name]) {
        stationMap[cdef.name] = true;
        routeStations.push({
          name: cdef.name,
          km: cdef.km,
          limitToNextKmh: cdef.limitToNextKmh,
          code: cdef.code,
          inMap: false,
          line: cdef.line || ""
        });
      }
    }
    routeStations.sort(function (a, b) { return a.km - b.km; });

    var routeGeom = Stations.createLineGeometry({
      id: corridorGeom.id,
      name: corridorGeom.name,
      stations: routeStations
    }, aliases);

    var routeStops = [];
    for (var ri = 0; ri < combined.length; ri++) {
      var idx = routeGeom.resolveStationIndex(combined[ri].name, aliases);
      if (idx < 0) return null;
      routeStops.push({
        station: idx,
        arr: combined[ri].arr,
        dep: combined[ri].dep
      });
    }

    return Trajectory.prepareTrain({
      id: projectedTrain.id,
      trainNumber: projectedTrain.trainNumber,
      typeLabel: projectedTrain.typeLabel,
      trainName: projectedTrain.trainName,
      originLabel: projectedTrain.originLabel,
      destinationLabel: projectedTrain.destinationLabel,
      viaUenoTokyo: projectedTrain.viaUenoTokyo,
      direction: projectedTrain.direction,
      stops: routeStops
    }, {
      geometry: routeGeom,
      mapTotalKm: corridorGeom.totalKm
    });
  }

  // ---- TimetableSource 生成（statesAt + ridingStateAt インターフェース） ----

  function attachTrainMeta(st, pt) {
    st.trainId = pt.id;
    st.trainNumber = pt.trainNumber;
    st.typeLabel = pt.typeLabel;
    st.trainName = pt.trainName;
    st.originLabel = pt.originLabel;
    st.destinationLabel = pt.destinationLabel;
    st.viaUenoTokyo = pt.viaUenoTokyo;
    st.coreTag = pt.coreTag || null;
    st.northTag = pt.northTag || null;
    st.southTag = pt.southTag || null;
    st.direction = pt.direction;
    return st;
  }

  function createTimetableSource(timetable, geometry, opts) {
    var o = opts || {};
    var geom = geometry || Stations.getActiveGeometry();
    var prepOpts = geom && geom.STATIONS && geom.STATIONS.length
      ? { geometry: geom, mapTotalKm: geom.totalKm }
      : undefined;
    var prepared = (timetable.trains || []).map(function (t) {
      return Trajectory.prepareTrain(t, prepOpts);
    });
    var preparedById = Object.create(null);
    for (var p = 0; p < prepared.length; p++) {
      preparedById[prepared[p].id] = prepared[p];
    }

    var extendedPreparedById = Object.create(null);
    if (o.lineConfig && geom && geom.STATIONS && geom.STATIONS.length) {
      var aliases = o.stationAliases || {};
      var throughEntries = o.throughEntries || [];
      var baseLookup = buildStationLookup(o.lineConfig, throughEntries, aliases);
      var rawProjected = timetable.trains || [];
      for (var i = 0; i < rawProjected.length; i++) {
        var extPt = buildExtendedPreparedTrain(
          rawProjected[i],
          o.lineConfig,
          geom,
          baseLookup,
          throughEntries,
          aliases
        );
        if (extPt) {
          extendedPreparedById[extPt.id] = extPt;
        }
      }
    }

    function getRidePrepared(trainId) {
      if (!trainId) return null;
      return extendedPreparedById[trainId] || preparedById[trainId] || null;
    }

    return {
      sourceLabel: timetable.sourceLabel || "",
      isSample: !!timetable.isSample,
      lineId: timetable.lineId || (geom && geom.id) || "",
      lineName: timetable.lineName || (geom && geom.name) || "",
      calendarId: timetable.calendarId || "",
      calendarLabel: timetable.calendarLabel || "",
      geometry: geom,
      preparedTrains: prepared,
      preparedById: preparedById,
      extendedPreparedById: extendedPreparedById,
      getRidePrepared: getRidePrepared,
      statesAt: function (tSec) {
        var out = [];
        for (var i = 0; i < prepared.length; i++) {
          var st = Trajectory.stateAt(prepared[i], tSec);
          if (!st.active) continue;
          attachTrainMeta(st, prepared[i]);
          out.push(st);
        }
        return out;
      },
      ridingStateAt: function (trainId, tSec) {
        var pt = getRidePrepared(trainId);
        if (!pt) return null;
        var st = Trajectory.ridingStateAt(pt, tSec);
        if (!st || !st.active) return null;
        return attachTrainMeta(st, pt);
      }
    };
  }

  // ---- カタログ・路線ロードAPI ----

  function loadCatalog(catalogUrl, baseDir) {
    return loadJsonResource(catalogUrl || "data/lines.json", baseDir);
  }

  function findLineConfig(catalog, lineId) {
    var lines = (catalog && catalog.lines) || [];
    if (lineId) {
      for (var i = 0; i < lines.length; i++) {
        if (lines[i].id === lineId || lines[i].odptRailway === lineId) return lines[i];
      }
    }
    var defId = catalog && catalog.defaultLineId;
    if (defId) {
      for (var j = 0; j < lines.length; j++) {
        if (lines[j].id === defId) return lines[j];
      }
    }
    for (var k = 0; k < lines.length; k++) {
      if (lines[k].active) return lines[k];
    }
    return lines[0] || null;
  }

  /**
   * カタログと設定から指定路線・指定ダイヤを読み込み、TimetableSource を返す。
   * opts: { lineId, calendarId: "auto"|"weekday"|"holiday", date, baseDir,
   *         includeExtra, includeTimeChange, activateStations }
   */
  function loadLineSource(catalog, opts) {
    var o = opts || {};
    var lineConfig = o.lineConfig || findLineConfig(catalog, o.lineId);
    if (!lineConfig) {
      return Promise.reject(new Error("Line config not found in catalog"));
    }
    var aliases = (catalog && catalog.stationAliases) || {};
    var geometry = o.activateStations !== false
      ? Stations.setActiveLine(lineConfig, aliases)
      : Stations.createLineGeometry(lineConfig, aliases);

    var calId = (!o.calendarId || o.calendarId === "auto")
      ? detectCalendarId(o.date)
      : o.calendarId;
    var providerName = (lineConfig.timetableSource && lineConfig.timetableSource.provider) || "static-json";
    var providerFn = providers[providerName];
    if (!providerFn) {
      return Promise.reject(new Error("Unknown timetable provider: " + providerName));
    }

    var throughDefs = Array.isArray(lineConfig.throughLines) ? lineConfig.throughLines : [];
    var throughPromises = throughDefs.map(function (td) {
      var tCfg = findLineConfig(catalog, td.lineId);
      if (!tCfg) return Promise.resolve(null);
      var tProvName = (tCfg.timetableSource && tCfg.timetableSource.provider) || "static-json";
      var tProvFn = providers[tProvName];
      if (!tProvFn) return Promise.resolve(null);
      return tProvFn(tCfg, calId, {
        baseDir: o.baseDir,
        consumerKey: o.consumerKey
      }).then(function (tRaw) {
        var byNum = Object.create(null);
        var list = (tRaw && tRaw.trains) || [];
        for (var ti = 0; ti < list.length; ti++) {
          var tr = list[ti];
          var op = tr.operationKind || "regular";
          if (op === "extra" && !o.includeExtra) continue;
          if (op === "timeChange" && !o.includeTimeChange) continue;
          if (!tr.trainNumber) continue;
          if (!byNum[tr.trainNumber]) byNum[tr.trainNumber] = [];
          byNum[tr.trainNumber].push(tr);
        }
        var sign = td.coordSign != null ? Number(td.coordSign) : -1;
        var stLookup = Object.create(null);
        var lineTag = inferLineTag(tCfg.id);
        var tSt = Array.isArray(tCfg.stations) ? tCfg.stations : [];
        for (var si = 0; si < tSt.length; si++) {
          var sName = canonicalStationName(tSt[si].name, aliases);
          stLookup[sName] = {
            name: sName,
            km: Number(tSt[si].km) * sign,
            limitToNextKmh: tSt[si].limitToNextKmh != null ? Number(tSt[si].limitToNextKmh) : 110,
            code: tSt[si].code || "",
            inMap: false,
            line: tSt[si].line || lineTag
          };
        }
        return {
          throughCfg: td,
          lineConfig: tCfg,
          rawTimetable: tRaw,
          byTrainNumber: byNum,
          stationLookup: stLookup
        };
      }).catch(function () {
        return null;
      });
    });

    return Promise.all([
      providerFn(lineConfig, calId, {
        baseDir: o.baseDir,
        consumerKey: o.consumerKey
      }),
      Promise.all(throughPromises)
    ]).then(function (results) {
      var rawTimetable = results[0];
      var throughEntries = (results[1] || []).filter(Boolean);
      var projected = projectTimetableToCorridor(rawTimetable, lineConfig, {
        stationAliases: aliases,
        geometry: geometry,
        calendarId: calId,
        includeExtra: o.includeExtra,
        includeTimeChange: o.includeTimeChange,
        mergeCoupled: o.mergeCoupled
      });
      var src = createTimetableSource(projected, geometry, {
        lineConfig: lineConfig,
        stationAliases: aliases,
        throughEntries: throughEntries
      });
      src.catalog = catalog;
      src.lineConfig = lineConfig;
      src.rawTrainCount = (rawTimetable.trains || []).length;
      return src;
    });
  }

  // ---- フォールバック用サンプルダイヤ生成器（ファイル読込不可時・単体テスト用） ----

  function buildStops(geom, stationIdxList, firstDepSec, dwellSec, runScale, longDwellAt) {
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
        stops.push({ station: idx, dep: t, arr: null });
      }
      if (!isLast) {
        var next = stationIdxList[i + 1];
        var dist = Math.abs(geom.STATIONS[next].km - geom.STATIONS[idx].km);
        var limit = geom.blockLimitKmh(idx, next);
        var run = Math.round(Trajectory.standardRunSec(dist, limit) * runScale / 10) * 10;
        var dwell = dwellSec;
        if (longDwellAt != null && next === longDwellAt) dwell = 300;
        t = t + run + (i + 1 === stationIdxList.length - 1 ? 0 : dwell);
      }
    }
    return stops;
  }

  function generateSampleTimetable(geometry) {
    var geom = geometry || Stations.getActiveGeometry();
    var stList = geom.STATIONS;
    if (!stList || stList.length < 2) {
      return { sourceLabel: "サンプルデータ", isSample: true, trains: [] };
    }
    var trains = [];
    var allDown = stList.map(function (_, i) { return i; });
    var allUp = allDown.slice().reverse();
    var firstName = stList[0].name;
    var lastName = stList[stList.length - 1].name;
    var n = 0;

    for (var dep = 5 * 3600; dep <= 24 * 3600; dep += 600) {
      n++;
      trains.push({
        id: "sample-local-down-" + n,
        typeLabel: "普通（サンプル）",
        destinationLabel: lastName,
        direction: "down",
        stops: buildStops(geom, allDown, dep, 30, 1.05, null)
      });
      trains.push({
        id: "sample-local-up-" + n,
        typeLabel: "普通（サンプル）",
        destinationLabel: firstName,
        direction: "up",
        stops: buildStops(geom, allUp, dep + 300, 30, 1.05, null)
      });
    }

    return {
      sourceLabel: "サンプルデータ（フォールバック）",
      isSample: true,
      trains: trains
    };
  }

  // =========================================================================
  // 広域直通ネットワーク・コリドー（宇都宮線・高崎線・上野東京/湘南新宿・東海道線(沼津)・伊東線）
  // =========================================================================

  var rawTimetableCache = Object.create(null);
  var networkDatasetCache = Object.create(null);

  var SSL_SOUTH_MIDS_LOCAL = ["池袋", "新宿", "渋谷", "恵比寿", "大崎", "武蔵小杉"];
  var SSL_SOUTH_MIDS_SPECIAL = ["池袋", "新宿", "渋谷", "大崎", "武蔵小杉"];
  var SSL_OFUNA_TAIL_SOUTH = ["横浜", "戸塚"];
  var YOKOSUKA_OFUNA_ZUSHI_MIDS = ["北鎌倉", "鎌倉"];
  var NUMAZU_MIDS_LOCAL = ["函南", "三島"];
  var NUMAZU_MIDS_EXPRESS = ["三島"];
  var MAJOR_DWELL_STATIONS = {
    "池袋": true, "新宿": true, "渋谷": true, "大崎": true,
    "武蔵小杉": true, "横浜": true, "戸塚": true, "大船": true,
    "鎌倉": true, "逗子": true, "横須賀": true, "三島": true
  };

  function getDefaultRouteSpec(catalog) {
    var def = catalog && catalog.network && catalog.network.defaultRoute;
    return {
      north: (def && def.north) || "utsunomiya",
      core: (def && def.core) || "utl",
      south: (def && def.south) || "tokaido"
    };
  }

  function normalizeRouteSpec(catalog, routeSpec) {
    var def = getDefaultRouteSpec(catalog);
    var r = routeSpec || {};
    var branches = (catalog && catalog.network && catalog.network.branches) || {};
    var north = (r.north && branches.north && branches.north[r.north]) ? r.north : def.north;
    var core = (r.core && branches.core && branches.core[r.core]) ? r.core : def.core;
    var south = (r.south && branches.south && branches.south[r.south]) ? r.south : def.south;
    return { north: north, core: core, south: south };
  }

  function formatRouteLabel(catalog, routeSpec) {
    var spec = normalizeRouteSpec(catalog, routeSpec);
    var branches = (catalog && catalog.network && catalog.network.branches) || {};
    var nLabel = (branches.north && branches.north[spec.north] && branches.north[spec.north].label) || "宇都宮線";
    var sLabel = (branches.south && branches.south[spec.south] && branches.south[spec.south].label) || "東海道線（沼津）";
    if (spec.core === "ssl") {
      return nLabel + "・湘南新宿・" + sLabel;
    }
    return nLabel + " — " + sLabel;
  }

  function buildReversedNorthBranchStations(lineCfg, lineTag, aliases, terminalStation) {
    var raw = Array.isArray(lineCfg && lineCfg.stations) ? lineCfg.stations : [];
    var omiyaIdx = -1;
    var endIdx = raw.length - 1;
    var termCanon = terminalStation ? canonicalStationName(terminalStation, aliases) : "";
    for (var i = 0; i < raw.length; i++) {
      var nm = canonicalStationName(raw[i].name, aliases);
      if (nm === "大宮") omiyaIdx = i;
      if (termCanon && nm === termCanon) endIdx = i;
    }
    if (omiyaIdx < 0 || endIdx <= omiyaIdx) return [];
    var out = [];
    for (var j = endIdx; j > omiyaIdx; j--) {
      var st = raw[j];
      var southNeighbor = raw[j - 1];
      var lim = (southNeighbor && southNeighbor.limitToNextKmh != null)
        ? Number(southNeighbor.limitToNextKmh)
        : 110;
      out.push({
        name: canonicalStationName(st.name, aliases),
        km: -Number(st.km),
        limitToNextKmh: lim,
        code: st.code || "",
        line: lineTag,
        colorKey: "tokaido"
      });
    }
    return out;
  }

  function buildMasterStationLookup(catalog) {
    var aliases = (catalog && catalog.stationAliases) || {};
    var lookup = Object.create(null);

    function putStation(st, defaultLine) {
      if (!st || !st.name) return;
      var name = canonicalStationName(st.name, aliases);
      lookup[name] = {
        name: name,
        km: Number(st.km),
        limitToNextKmh: st.limitToNextKmh != null ? Number(st.limitToNextKmh) : 110,
        code: st.code || "",
        line: st.line || defaultLine || ""
      };
    }

    var tokaidoCfg = findLineConfig(catalog, "JR-East.Tokaido");
    var utsCfg = findLineConfig(catalog, "JR-East.Utsunomiya");
    var takCfg = findLineConfig(catalog, "JR-East.Takasaki");

    if (tokaidoCfg) {
      (tokaidoCfg.extensionStations || []).forEach(function (st) { putStation(st, st.line || ""); });
      (tokaidoCfg.stations || []).forEach(function (st) { putStation(st, "tokaido"); });
    }
    if (utsCfg) {
      buildReversedNorthBranchStations(utsCfg, "utsunomiya", aliases).forEach(function (st) {
        putStation(st, "utsunomiya");
      });
    }
    if (takCfg) {
      buildReversedNorthBranchStations(takCfg, "takasaki", aliases).forEach(function (st) {
        putStation(st, "takasaki");
      });
    }

    var net = catalog && catalog.network;
    if (net) {
      (net.sharedNorthCore || []).forEach(function (st) { putStation(st, "utl"); });
      (net.sharedSouthCore || []).forEach(function (st) { putStation(st, "tokaido"); });
      if (net.branches && net.branches.core) {
        Object.keys(net.branches.core).forEach(function (k) {
          var b = net.branches.core[k];
          (b.stations || []).forEach(function (st) { putStation(st, b.lineTag || k); });
        });
      }
      if (net.branches && net.branches.south) {
        Object.keys(net.branches.south).forEach(function (k) {
          var b = net.branches.south[k];
          (b.stations || []).forEach(function (st) { putStation(st, b.lineTag || k); });
        });
      }
    }
    return lookup;
  }

  function buildCorridorConfig(catalog, routeSpec) {
    var spec = normalizeRouteSpec(catalog, routeSpec);
    var aliases = (catalog && catalog.stationAliases) || {};
    var net = (catalog && catalog.network) || {};
    var branches = net.branches || {};
    var northBranch = (branches.north && branches.north[spec.north]) || { sourceLineId: "JR-East.Utsunomiya", lineTag: "utsunomiya", colorKey: "tokaido" };
    var coreBranch = (branches.core && branches.core[spec.core]) || { lineTag: "utl", colorKey: "tokaido", stations: [] };
    var southBranch = (branches.south && branches.south[spec.south]) || { lineTag: "tokaido", colorKey: "tokaido", stations: [] };

    var northCfg = findLineConfig(catalog, northBranch.sourceLineId);
    var northStations = buildReversedNorthBranchStations(
      northCfg,
      northBranch.lineTag,
      aliases,
      northBranch.terminalStation
    );

    var sharedNorth = (net.sharedNorthCore || []).map(function (st) {
      var isAkabane = st.name === "赤羽";
      return {
        name: canonicalStationName(st.name, aliases),
        km: Number(st.km),
        limitToNextKmh: isAkabane ? (spec.core === "ssl" ? 95 : 100) : Number(st.limitToNextKmh || 110),
        code: st.code || "",
        line: isAkabane && spec.core === "ssl" ? "shonan" : (st.line || "utl"),
        colorKey: "tokaido"
      };
    });

    var coreStations = (coreBranch.stations || []).map(function (st) {
      return {
        name: canonicalStationName(st.name, aliases),
        km: Number(st.km),
        limitToNextKmh: Number(st.limitToNextKmh || 110),
        code: st.code || "",
        line: st.line || coreBranch.lineTag,
        colorKey: coreBranch.colorKey || "tokaido"
      };
    });

    var branchFromCanon = southBranch.branchFrom ? canonicalStationName(southBranch.branchFrom, aliases) : "";
    var isYokosukaSouth = spec.south === "yokosuka";
    var sharedSouthRaw = net.sharedSouthCore || [];
    if (branchFromCanon) {
      var cutIdx = -1;
      for (var bi = 0; bi < sharedSouthRaw.length; bi++) {
        if (canonicalStationName(sharedSouthRaw[bi].name, aliases) === branchFromCanon) {
          cutIdx = bi;
          break;
        }
      }
      if (cutIdx >= 0) {
        sharedSouthRaw = sharedSouthRaw.slice(0, cutIdx + 1);
      }
    }

    var sharedSouth = sharedSouthRaw.map(function (st) {
      var nm = canonicalStationName(st.name, aliases);
      var isAtami = nm === "熱海";
      var isOfuna = nm === "大船";
      return {
        name: nm,
        km: Number(st.km),
        limitToNextKmh: isAtami
          ? (spec.south === "ito" ? 95 : 110)
          : (isOfuna && isYokosukaSouth ? 100 : Number(st.limitToNextKmh || 110)),
        code: st.code || "",
        line: isYokosukaSouth ? "yokosuka" : (st.line || "tokaido"),
        colorKey: isYokosukaSouth ? "yokosuka" : "tokaido"
      };
    });

    var southStations = (southBranch.stations || []).map(function (st) {
      return {
        name: canonicalStationName(st.name, aliases),
        km: Number(st.km),
        limitToNextKmh: st.limitToNextKmh != null ? Number(st.limitToNextKmh) : null,
        code: st.code || "",
        line: st.line || southBranch.lineTag,
        colorKey: southBranch.colorKey || "tokaido"
      };
    });

    var stations = [].concat(northStations, sharedNorth, coreStations, sharedSouth, southStations);
    var minKm = stations.length ? stations[0].km : 0;
    var maxKm = stations.length ? stations[stations.length - 1].km : 0;
    var southBranchKm = sharedSouth.length ? sharedSouth[sharedSouth.length - 1].km : 104.6;

    var routeSegments = [
      { fromKm: minKm, toKm: -30.3, colorKey: northBranch.colorKey || "tokaido", lineTag: northBranch.lineTag },
      { fromKm: -30.3, toKm: -13.2, colorKey: "tokaido", lineTag: "utl" },
      { fromKm: -13.2, toKm: 28.8, colorKey: coreBranch.colorKey || "utl", lineTag: coreBranch.lineTag },
      { fromKm: 28.8, toKm: southBranchKm, colorKey: isYokosukaSouth ? "yokosuka" : "tokaido", lineTag: isYokosukaSouth ? "yokosuka" : "tokaido" },
      { fromKm: southBranchKm, toKm: maxKm, colorKey: southBranch.colorKey || "tokaido", lineTag: southBranch.lineTag }
    ];

    var stationNameSet = Object.create(null);
    for (var si = 0; si < stations.length; si++) stationNameSet[stations[si].name] = true;

    var transfers = (net.transfers || []).map(function (tr) {
      var stCanon = canonicalStationName(tr.station, aliases);
      if (!stationNameSet[stCanon]) return null;
      var curVal = spec[tr.axis];
      var optsList = tr.options || [];
      var curIdx = optsList.indexOf(curVal);
      var nextVal = optsList.length
        ? (curIdx >= 0 ? optsList[(curIdx + 1) % optsList.length] : optsList[optsList.length - 1])
        : curVal;
      var axisBranches = branches[tr.axis] || {};
      var nextBranch = axisBranches[nextVal] || {};
      var curBranch = axisBranches[curVal] || {};
      return {
        station: stCanon,
        axis: tr.axis,
        currentValue: curVal,
        currentLabel: curBranch.shortLabel || curBranch.label || curVal,
        nextValue: nextVal,
        nextLabel: nextBranch.shortLabel || nextBranch.label || nextVal,
        nextColorKey: nextBranch.colorKey || "tokaido"
      };
    }).filter(Boolean);

    return {
      id: "JR-East.Network." + spec.north + "." + spec.core + "." + spec.south,
      name: formatRouteLabel(catalog, spec),
      routeSpec: spec,
      stations: stations,
      routeSegments: routeSegments,
      transfers: transfers
    };
  }

  function loadRawCached(lineConfig, calId, opts) {
    var baseKey = (opts && opts.baseDir) || "";
    var cacheKey = lineConfig.id + "|" + calId + "|" + baseKey;
    if (rawTimetableCache[cacheKey]) {
      return Promise.resolve(rawTimetableCache[cacheKey]);
    }
    var provName = (lineConfig.timetableSource && lineConfig.timetableSource.provider) || "static-json";
    var provFn = providers[provName];
    if (!provFn) return Promise.reject(new Error("Unknown provider: " + provName));
    return provFn(lineConfig, calId, opts).then(function (raw) {
      rawTimetableCache[cacheKey] = raw;
      return raw;
    });
  }

  function convertRawStops(rawStops, lookup, aliases, lineOverride) {
    var out = [];
    for (var i = 0; i < (rawStops || []).length; i++) {
      var rs = rawStops[i];
      var name = canonicalStationName(rs.s != null ? rs.s : rs.station, aliases);
      var def = lookup[name];
      if (!def) continue;
      var secObj = rawStopSec(rs);
      if (secObj.arr == null && secObj.dep == null) continue;
      if (out.length && out[out.length - 1].name === name) {
        if (secObj.arr != null) out[out.length - 1].arr = secObj.arr;
        if (secObj.dep != null) out[out.length - 1].dep = secObj.dep;
      } else {
        out.push({
          name: name,
          km: def.km,
          arr: secObj.arr,
          dep: secObj.dep,
          estimated: false,
          line: lineOverride || def.line || ""
        });
      }
    }
    return out;
  }

  function mergeStopLists(firstList, secondList) {
    var merged = firstList.map(function (s) { return Object.assign({}, s); });
    var byName = Object.create(null);
    for (var i = 0; i < merged.length; i++) byName[merged[i].name] = i;
    var lastMatched = -1;
    for (var j = 0; j < secondList.length; j++) {
      var s2 = secondList[j];
      if (Object.prototype.hasOwnProperty.call(byName, s2.name)) {
        var slot = merged[byName[s2.name]];
        if (s2.arr != null && slot.arr == null) slot.arr = s2.arr;
        if (s2.dep != null) slot.dep = s2.dep;
        lastMatched = j;
      } else if (lastMatched >= 0 || !merged.length) {
        byName[s2.name] = merged.length;
        merged.push(Object.assign({}, s2));
      }
    }
    if (lastMatched < 0) {
      for (var k = 0; k < secondList.length; k++) {
        var s3 = secondList[k];
        if (!Object.prototype.hasOwnProperty.call(byName, s3.name)) {
          byName[s3.name] = merged.length;
          merged.push(Object.assign({}, s3));
        }
      }
    }
    return merged;
  }

  function interpolateIntermediateStops(startStop, endStop, midNames, lookup, lineTag) {
    var startDep = startStop.dep != null ? startStop.dep : startStop.arr;
    var endArr = endStop.arr != null ? endStop.arr : endStop.dep;
    if (startDep == null || endArr == null) return [];
    var totalSec = endArr - startDep;
    if (totalSec < 60) return [];

    var midDefs = [];
    for (var i = 0; i < midNames.length; i++) {
      var d = lookup[midNames[i]];
      if (d) midDefs.push(d);
    }
    if (!midDefs.length) return [];

    var chain = [{ name: startStop.name, km: startStop.km, lim: (lookup[startStop.name] && lookup[startStop.name].limitToNextKmh) || 100 }];
    for (var m = 0; m < midDefs.length; m++) {
      chain.push({ name: midDefs[m].name, km: midDefs[m].km, lim: midDefs[m].limitToNextKmh || 100 });
    }
    chain.push({ name: endStop.name, km: endStop.km, lim: (lookup[endStop.name] && lookup[endStop.name].limitToNextKmh) || 100 });

    var stdRuns = [];
    var sumRun = 0;
    for (var s = 0; s < chain.length - 1; s++) {
      var dist = Math.abs(chain[s + 1].km - chain[s].km);
      var lim = Math.min(chain[s].lim || 100, chain[s + 1].lim || 100);
      var rSec = Trajectory.standardRunSec(dist, lim);
      stdRuns.push(rSec);
      sumRun += rSec;
    }

    var dwells = midDefs.map(function (md) { return MAJOR_DWELL_STATIONS[md.name] ? 35 : 25; });
    var sumDwell = dwells.reduce(function (a, b) { return a + b; }, 0);
    if (totalSec - sumDwell < sumRun * 0.72) {
      dwells = midDefs.map(function () { return 15; });
      sumDwell = dwells.reduce(function (a, b) { return a + b; }, 0);
    }
    if (totalSec <= sumDwell + 30) {
      dwells = midDefs.map(function () { return 0; });
      sumDwell = 0;
    }

    var runBudget = Math.max(30, totalSec - sumDwell);
    var scale = sumRun > 0 ? (runBudget / sumRun) : 1;
    var result = [];
    var cursor = startDep;
    for (var k = 0; k < midDefs.length; k++) {
      cursor += stdRuns[k] * scale;
      var arrT = Math.round(cursor / 10) * 10;
      if (arrT <= startDep + 15) arrT = startDep + 20;
      if (result.length && arrT <= (result[result.length - 1].dep || result[result.length - 1].arr) + 15) {
        arrT = (result[result.length - 1].dep || result[result.length - 1].arr) + 20;
      }
      var depT = arrT + dwells[k];
      if (depT >= endArr - 15) {
        arrT = Math.max(startDep + 15, endArr - 25);
        depT = Math.min(endArr - 15, arrT + Math.min(15, dwells[k]));
      }
      result.push({
        name: midDefs[k].name,
        km: midDefs[k].km,
        arr: arrT,
        dep: depT,
        estimated: true,
        line: lineTag || midDefs[k].line || ""
      });
      cursor += dwells[k];
    }
    return result;
  }

  function findMatchingNorthTrain(tkTrain, northPool, usedNorthSet, lookup, aliases) {
    if (!tkTrain.trainNumber) return null;
    var wantNorthDir = tkTrain.direction === "down" ? "up" : "down";
    var tkStops = convertRawStops(tkTrain.stops, lookup, aliases);
    if (!tkStops.length) return null;

    var tkByName = Object.create(null);
    for (var i = 0; i < tkStops.length; i++) tkByName[tkStops[i].name] = tkStops[i];

    for (var p = 0; p < northPool.length; p++) {
      var item = northPool[p];
      if (usedNorthSet[item.uid]) continue;
      var nt = item.train;
      if (nt.trainNumber !== tkTrain.trainNumber) continue;
      if (nt.direction !== wantNorthDir) continue;
      var ntStops = convertRawStops(nt.stops, lookup, aliases);
      if (!ntStops.length) continue;

      var sharedFound = false;
      var sharedOk = false;
      for (var j = 0; j < ntStops.length; j++) {
        var ns = ntStops[j];
        if (tkByName[ns.name]) {
          sharedFound = true;
          var tA = tkByName[ns.name].dep != null ? tkByName[ns.name].dep : tkByName[ns.name].arr;
          var tB = ns.dep != null ? ns.dep : ns.arr;
          if (tA != null && tB != null && Math.abs(tA - tB) <= 300) {
            sharedOk = true;
            break;
          }
        }
      }
      if (sharedFound) {
        if (sharedOk) return item;
        continue;
      }

      // 共通駅なし（湘南新宿ライン等）: 赤羽〜横浜の時間差で検証
      if (tkTrain.direction === "down") {
        // 南行: 北線末尾(赤羽) -> 東海道線先頭(横浜)
        var ntLast = ntStops[ntStops.length - 1];
        var tkFirst = tkStops[0];
        var t1 = ntLast.dep != null ? ntLast.dep : ntLast.arr;
        var t2 = tkFirst.arr != null ? tkFirst.arr : tkFirst.dep;
        if (t1 != null && t2 != null) {
          var gapDown = t2 - t1;
          if (gapDown >= 1500 && gapDown <= 5400) return item;
        }
      } else {
        // 北行: 東海道線末尾(横浜) -> 北線先頭(赤羽)
        var tkLast = tkStops[tkStops.length - 1];
        var ntFirst = ntStops[0];
        var t3 = tkLast.dep != null ? tkLast.dep : tkLast.arr;
        var t4 = ntFirst.arr != null ? ntFirst.arr : ntFirst.dep;
        if (t3 != null && t4 != null) {
          var gapUp = t4 - t3;
          if (gapUp >= 1500 && gapUp <= 5400) return item;
        }
      }
    }
    return null;
  }

  function enrichAndNormalizeStops(entry, lookup, aliases) {
    var stops = entry.stops;
    var dir = entry.direction;
    var dirSign = dir === "down" ? 1 : -1;
    var isExpress = entry.typeLabel === "特急" || entry.typeLabel === "寝台特急";
    var isSpecialRapid = entry.typeLabel === "特別快速";
    var isYTrain = /Y$/.test(entry.trainNumber || "");

    // 1. 湘南新宿ライン 高崎線<->東海道線ペア（赤羽 <-> 横浜 間補完）
    if (isYTrain || entry.coreTag === "ssl") {
      for (var i = 0; i < stops.length - 1; i++) {
        var a = stops[i];
        var b = stops[i + 1];
        if ((a.name === "赤羽" && b.name === "横浜") || (a.name === "横浜" && b.name === "赤羽")) {
          var mids = isSpecialRapid ? SSL_SOUTH_MIDS_SPECIAL.slice() : SSL_SOUTH_MIDS_LOCAL.slice();
          if (dir === "up") mids.reverse();
          var interp = interpolateIntermediateStops(a, b, mids, lookup, "shonan");
          if (interp.length) {
            stops = stops.slice(0, i + 1).concat(interp, stops.slice(i + 1));
            i += interp.length;
          }
        }
      }
    }

    // 2. 湘南新宿ライン 宇都宮線系統（赤羽 <-> 大船/逗子 補完）
    if (isYTrain && stops.length >= 2) {
      var firstSt = stops[0];
      var lastSt = stops[stops.length - 1];
      var origCanon = canonicalStationName(entry.originLabel, aliases);
      var destCanon = canonicalStationName(entry.destinationLabel, aliases);
      var origSecRaw = parseHmToSec(entry.originTime);
      var destSecRaw = parseHmToSec(entry.destinationTime);

      if (dir === "up" && firstSt.name === "赤羽" && (origCanon === "大船" || origCanon === "逗子") && origSecRaw != null) {
        var origSec = Trajectory.normalizeServiceSec(origSecRaw);
        var akArr = firstSt.arr != null ? firstSt.arr : (firstSt.dep != null ? firstSt.dep - 30 : null);
        if (akArr != null && akArr - origSec >= 2400 && akArr - origSec <= 6000) {
          var ofunaDep = origCanon === "逗子" ? (origSec + 720) : origSec;
          var ofunaDef = lookup["大船"];
          if (ofunaDef && akArr - ofunaDep >= 1800) {
            var ofunaStop = { name: "大船", km: ofunaDef.km, arr: origCanon === "逗子" ? (ofunaDep - 30) : null, dep: ofunaDep, estimated: origCanon === "逗子", line: "shonan" };
            var akTarget = { name: "赤羽", km: firstSt.km, arr: akArr, dep: firstSt.dep };
            var upMids = SSL_OFUNA_TAIL_SOUTH.slice().reverse().concat(SSL_SOUTH_MIDS_LOCAL.slice().reverse());
            var upInterp = interpolateIntermediateStops(ofunaStop, akTarget, upMids, lookup, "shonan");
            var prefix = [];
            if (origCanon === "逗子" && lookup["逗子"]) {
              var zushiStart = { name: "逗子", km: lookup["逗子"].km, arr: null, dep: origSec, estimated: false, line: "yokosuka" };
              var ykUpInterp = interpolateIntermediateStops(
                zushiStart,
                ofunaStop,
                YOKOSUKA_OFUNA_ZUSHI_MIDS.slice().reverse(),
                lookup,
                "yokosuka"
              );
              prefix.push(zushiStart);
              prefix = prefix.concat(ykUpInterp);
            }
            prefix.push(ofunaStop);
            if (firstSt.arr == null) firstSt.arr = akArr;
            stops = prefix.concat(upInterp, stops);
            entry.coreTag = "ssl";
          }
        }
      } else if (dir === "down" && lastSt.name === "赤羽" && (destCanon === "大船" || destCanon === "逗子") && destSecRaw != null) {
        var destSec = Trajectory.normalizeServiceSec(destSecRaw);
        var akDep = lastSt.dep != null ? lastSt.dep : (lastSt.arr != null ? lastSt.arr + 30 : null);
        if (akDep != null) {
          while (destSec <= akDep) destSec += 24 * 3600;
          if (destSec - akDep >= 2400 && destSec - akDep <= 6000) {
            var ofunaArr = destCanon === "逗子" ? (destSec - 720) : destSec;
            var ofunaDef2 = lookup["大船"];
            if (ofunaDef2 && ofunaArr - akDep >= 1800) {
              var akFrom = { name: "赤羽", km: lastSt.km, arr: lastSt.arr, dep: akDep };
              var ofunaEnd = { name: "大船", km: ofunaDef2.km, arr: ofunaArr, dep: destCanon === "逗子" ? (ofunaArr + 30) : null, estimated: destCanon === "逗子", line: "shonan" };
              var dnMids = SSL_SOUTH_MIDS_LOCAL.concat(SSL_OFUNA_TAIL_SOUTH);
              var dnInterp = interpolateIntermediateStops(akFrom, ofunaEnd, dnMids, lookup, "shonan");
              if (lastSt.dep == null) lastSt.dep = akDep;
              stops = stops.concat(dnInterp, [ofunaEnd]);
              if (destCanon === "逗子" && lookup["逗子"]) {
                var zushiEnd = { name: "逗子", km: lookup["逗子"].km, arr: destSec, dep: null, estimated: false, line: "yokosuka" };
                var ykDnInterp = interpolateIntermediateStops(
                  ofunaEnd,
                  zushiEnd,
                  YOKOSUKA_OFUNA_ZUSHI_MIDS.slice(),
                  lookup,
                  "yokosuka"
                );
                stops = stops.concat(ykDnInterp, [zushiEnd]);
              }
              entry.coreTag = "ssl";
            }
          }
        }
      }
    }

    // 3. 新宿発着の特急列車（新宿端点補完）
    if (isExpress && stops.length >= 2) {
      var shinjukuDef = lookup["新宿"];
      var oCanon = canonicalStationName(entry.originLabel, aliases);
      var dCanon = canonicalStationName(entry.destinationLabel, aliases);
      var oSecRaw = parseHmToSec(entry.originTime);
      var dSecRaw = parseHmToSec(entry.destinationTime);
      if (shinjukuDef && oCanon === "新宿" && oSecRaw != null && stops[0].name !== "新宿") {
        var oSec = Trajectory.normalizeServiceSec(oSecRaw);
        var fSec = stops[0].arr != null ? stops[0].arr : stops[0].dep;
        if (fSec != null && (stops[0].km - shinjukuDef.km) * dirSign > 0.5 && fSec - oSec >= 300 && fSec - oSec <= 5400) {
          stops = [{ name: "新宿", km: shinjukuDef.km, arr: null, dep: oSec, estimated: false, line: "shonan" }].concat(stops);
          entry.coreTag = "ssl";
        }
      }
      if (shinjukuDef && dCanon === "新宿" && dSecRaw != null && stops[stops.length - 1].name !== "新宿") {
        var dSec = Trajectory.normalizeServiceSec(dSecRaw);
        var lSec = stops[stops.length - 1].dep != null ? stops[stops.length - 1].dep : stops[stops.length - 1].arr;
        if (lSec != null) {
          while (dSec <= lSec) dSec += 24 * 3600;
          if ((shinjukuDef.km - stops[stops.length - 1].km) * dirSign > 0.5 && dSec - lSec >= 300 && dSec - lSec <= 5400) {
            stops = stops.concat([{ name: "新宿", km: shinjukuDef.km, arr: dSec, dep: null, estimated: false, line: "shonan" }]);
            entry.coreTag = "ssl";
          }
        }
      }
    }

    // 4. 東海道線 熱海 <-> 沼津 補完（函南・三島・沼津）
    if (stops.length >= 2 && lookup["沼津"]) {
      var nzDef = lookup["沼津"];
      var dName = canonicalStationName(String(entry.destinationLabel || "").replace(/・.*$/, ""), aliases);
      var oName = canonicalStationName(String(entry.originLabel || "").replace(/・.*$/, ""), aliases);
      if (dir === "down" && dName === "沼津" && stops[stops.length - 1].name === "熱海") {
        var nzArrRaw = parseHmToSec(entry.destinationTime);
        var atLast = stops[stops.length - 1];
        var atT = atLast.dep != null ? atLast.dep : atLast.arr;
        if (nzArrRaw != null && atT != null) {
          var nzArr = Trajectory.normalizeServiceSec(nzArrRaw);
          while (nzArr <= atT) nzArr += 24 * 3600;
          if (nzArr - atT >= 720 && nzArr - atT <= 3600) {
            var atDep = atLast.dep != null ? atLast.dep : Math.min(nzArr - 720, atLast.arr + 60);
            atLast.dep = atDep;
            var nzEnd = { name: "沼津", km: nzDef.km, arr: nzArr, dep: null, estimated: false, line: "tokaido" };
            var nzMids = isExpress ? NUMAZU_MIDS_EXPRESS : NUMAZU_MIDS_LOCAL;
            var nzInterp = interpolateIntermediateStops(atLast, nzEnd, nzMids, lookup, "tokaido");
            stops = stops.concat(nzInterp, [nzEnd]);
          }
        }
      } else if (dir === "up" && oName === "沼津" && stops[0].name === "熱海") {
        var nzDepRaw = parseHmToSec(entry.originTime);
        var atFirst = stops[0];
        var atFirstT = atFirst.arr != null ? atFirst.arr : atFirst.dep;
        if (nzDepRaw != null && atFirstT != null) {
          var nzDep = Trajectory.normalizeServiceSec(nzDepRaw);
          if (atFirstT - nzDep >= 720 && atFirstT - nzDep <= 3600) {
            var atArr = atFirst.arr != null ? atFirst.arr : Math.max(nzDep + 720, atFirst.dep - 90);
            atFirst.arr = atArr;
            var nzStart = { name: "沼津", km: nzDef.km, arr: null, dep: nzDep, estimated: false, line: "tokaido" };
            var nzUpMids = (isExpress ? NUMAZU_MIDS_EXPRESS : NUMAZU_MIDS_LOCAL).slice().reverse();
            var nzUpInterp = interpolateIntermediateStops(nzStart, atFirst, nzUpMids, lookup, "tokaido");
            stops = [nzStart].concat(nzUpInterp, stops);
          }
        }
      }
    }

    // 5. その他地図外終点（前橋・高松・出雲市等）
    if (stops.length >= 2 && entry.destinationLabel) {
      var cleanDest = canonicalStationName(String(entry.destinationLabel).replace(/・.*$/, ""), aliases);
      var tail = stops[stops.length - 1];
      if (cleanDest && tail.name !== cleanDest && lookup[cleanDest]) {
        var destDef = lookup[cleanDest];
        var destRaw = parseHmToSec(entry.destinationTime);
        var tailT = tail.dep != null ? tail.dep : tail.arr;
        if (destRaw != null && tailT != null) {
          var dEndSec = Trajectory.normalizeServiceSec(destRaw);
          while (dEndSec <= tailT) dEndSec += 24 * 3600;
          var kmStep = (destDef.km - tail.km) * dirSign;
          if (kmStep > 0.1 && dEndSec - tailT >= 60 && dEndSec - tailT <= 16 * 3600) {
            stops = stops.concat([{ name: cleanDest, km: destDef.km, arr: dEndSec, dep: null, estimated: false, line: destDef.line || "" }]);
          }
        }
      }
    }

    // 6. 単調性（km・時刻）を検証（日跨ぎは +24h 正規化）
    var clean = [];
    var prevT = null;
    for (var c = 0; c < stops.length; c++) {
      var st = stops[c];
      if (clean.length) {
        if ((st.km - clean[clean.length - 1].km) * dirSign <= 0) continue;
      }
      var arr = st.arr;
      var dep = st.dep;
      if (prevT != null) {
        if (arr != null && arr < prevT - 60) {
          while (arr < prevT) arr += 24 * 3600;
        }
        if (dep != null && dep < prevT - 60) {
          while (dep < prevT) dep += 24 * 3600;
        }
      }
      if (arr != null && dep != null && dep < arr) dep = arr;
      if (prevT != null) {
        var checkT = arr != null ? arr : dep;
        if (checkT != null && checkT < prevT) continue;
      }
      prevT = dep != null ? dep : arr;
      clean.push({
        name: st.name,
        km: st.km,
        arr: arr,
        dep: dep,
        estimated: !!st.estimated,
        line: st.line || ""
      });
    }
    entry.stops = clean;
    return clean.length >= 2;
  }

  function prepareUnifiedTrain(entry, lookup, aliases) {
    // 列車専用のジオメトリ（本列車の全停車駅をkm昇順）
    var sortedStations = entry.stops.map(function (s) {
      var def = lookup[s.name] || {};
      return {
        name: s.name,
        km: s.km,
        limitToNextKmh: def.limitToNextKmh != null ? def.limitToNextKmh : 110,
        code: def.code || "",
        inMap: true,
        line: s.line || def.line || ""
      };
    });
    sortedStations.sort(function (a, b) { return a.km - b.km; });

    var routeGeom = Stations.createLineGeometry({
      id: entry.id,
      name: entry.trainName,
      stations: sortedStations
    }, aliases);

    var routeStops = [];
    for (var i = 0; i < entry.stops.length; i++) {
      var s = entry.stops[i];
      var idx = routeGeom.resolveStationIndex(s.name, aliases);
      if (idx < 0) return null;
      routeStops.push({
        station: idx,
        arr: s.arr,
        dep: s.dep,
        estimated: !!s.estimated,
        lineHint: s.line || null
      });
    }

    var pt = Trajectory.prepareTrain({
      id: entry.id,
      trainNumber: entry.trainNumber,
      typeLabel: entry.typeLabel,
      trainName: entry.trainName,
      originLabel: entry.originLabel,
      destinationLabel: entry.destinationLabel,
      viaUenoTokyo: entry.viaUenoTokyo,
      direction: entry.direction,
      stops: routeStops
    }, {
      geometry: routeGeom,
      mapMinKm: routeGeom.minKm,
      mapTotalKm: routeGeom.maxKm
    });

    pt.coreTag = entry.coreTag || null;
    pt.northTag = entry.northTag || null;
    pt.southTag = inferSouthTag(entry.stops, pt.coreTag, pt.northTag);
    pt.operationNote = entry.operationNote || "";
    pt.scheduleStops = entry.stops.map(function (s, idx) {
      var blkFrom = idx < pt.blocks.length ? pt.blocks[idx] : null;
      var blkTo = idx > 0 ? pt.blocks[idx - 1] : null;
      return {
        name: s.name,
        km: s.km,
        arrSec: s.arr != null ? s.arr : (blkTo ? blkTo.arrSec : null),
        depSec: s.dep != null ? s.dep : (blkFrom ? blkFrom.depSec : null),
        arrRaw: s.arr,
        depRaw: s.dep,
        estimated: !!s.estimated,
        line: s.line || ""
      };
    });
    return pt;
  }

  function loadNetworkDataset(catalog, calId, opts) {
    var o = opts || {};
    var cacheKey = calId + "|" + (o.baseDir || "") + "|" + (o.includeExtra ? "1" : "0") + "|" + (o.includeTimeChange ? "1" : "0");
    if (networkDatasetCache[cacheKey]) {
      return Promise.resolve(networkDatasetCache[cacheKey]);
    }

    var tokaidoCfg = findLineConfig(catalog, "JR-East.Tokaido");
    var utsCfg = findLineConfig(catalog, "JR-East.Utsunomiya");
    var takCfg = findLineConfig(catalog, "JR-East.Takasaki");
    if (!tokaidoCfg || !utsCfg || !takCfg) {
      return Promise.reject(new Error("Required lines (Tokaido/Utsunomiya/Takasaki) not found in catalog"));
    }

    var aliases = (catalog && catalog.stationAliases) || {};
    var lookup = buildMasterStationLookup(catalog);

    return Promise.all([
      loadRawCached(tokaidoCfg, calId, o),
      loadRawCached(utsCfg, calId, o),
      loadRawCached(takCfg, calId, o)
    ]).then(function (rawList) {
      var tokRaw = rawList[0];
      var utsRaw = rawList[1];
      var takRaw = rawList[2];

      function filterRaw(raw) {
        return ((raw && raw.trains) || []).filter(function (rt) {
          var op = rt.operationKind || "regular";
          if (op === "extra" && !o.includeExtra) return false;
          if (op === "timeChange" && !o.includeTimeChange) return false;
          return (rt.stops || []).length >= 2;
        });
      }

      // 東海道線の併結列車を先に統合
      var tokFiltered = [];
      var coupledMap = Object.create(null);
      filterRaw(tokRaw).forEach(function (rt) {
        var sigStops = (rt.stops || []).map(function (s) { return s.s + ":" + (s.a || "") + "/" + (s.d || ""); }).join("|");
        if (rt.trainNumber) {
          var sig = rt.direction + "|" + rt.trainNumber + "|" + sigStops;
          if (Object.prototype.hasOwnProperty.call(coupledMap, sig)) {
            var ex = tokFiltered[coupledMap[sig]];
            ex.destination = joinUniqueLabels(ex.destination, rt.destination);
            if (rt.trainName && ex.trainName !== rt.trainName) {
              ex.trainName = joinTrainNames(ex.trainName, rt.trainName, ex.typeLabel || rt.trainType);
            }
            return;
          }
          coupledMap[sig] = tokFiltered.length;
        }
        tokFiltered.push(Object.assign({}, rt));
      });

      var northPool = [];
      filterRaw(utsRaw).forEach(function (rt, idx) {
        northPool.push({ uid: "uts:" + idx, northTag: "utsunomiya", train: rt });
      });
      filterRaw(takRaw).forEach(function (rt, idx) {
        northPool.push({ uid: "tak:" + idx, northTag: "takasaki", train: rt });
      });

      var usedNorth = Object.create(null);
      var unified = [];
      var seq = 0;

      // 1. 東海道線（＋北線直通ペア結合）
      for (var i = 0; i < tokFiltered.length; i++) {
        var tk = tokFiltered[i];
        var matched = findMatchingNorthTrain(tk, northPool, usedNorth, lookup, aliases);
        var tkStops = convertRawStops(tk.stops, lookup, aliases);
        if (!tkStops.length) continue;

        var entry;
        if (matched) {
          usedNorth[matched.uid] = true;
          var nt = matched.train;
          var ntStops = convertRawStops(nt.stops, lookup, aliases);
          var isSouth = tk.direction === "down";
          var mergedStops = isSouth ? mergeStopLists(ntStops, tkStops) : mergeStopLists(tkStops, ntStops);
          var isY = /Y$/.test(tk.trainNumber || "");
          var coreTag = isY ? "ssl" : "utl";
          entry = {
            id: "net." + calId + "." + tk.direction + "." + (tk.trainNumber || "t" + seq) + "." + (seq++),
            trainNumber: tk.trainNumber || "",
            typeLabel: tk.trainType || nt.trainType || "普通",
            trainName: tk.trainName || nt.trainName || tk.trainType || "普通",
            originLabel: (isSouth ? nt.origin : tk.origin) || mergedStops[0].name,
            originTime: (isSouth ? nt.originTime : tk.originTime) || null,
            destinationLabel: (isSouth ? tk.destination : nt.destination) || mergedStops[mergedStops.length - 1].name,
            destinationTime: (isSouth ? tk.destinationTime : nt.destinationTime) || null,
            viaUenoTokyo: coreTag === "utl",
            coreTag: coreTag,
            northTag: matched.northTag,
            operationNote: tk.operationNote || nt.operationNote || "",
            direction: tk.direction,
            stops: mergedStops
          };
        } else {
          var isYT = /Y$/.test(tk.trainNumber || "");
          var isShinjuku = tk.origin === "新宿" || tk.destination === "新宿";
          var hasTokyoOrUeno = tkStops.some(function (s) { return s.name === "東京" || s.name === "上野"; });
          entry = {
            id: "net." + calId + "." + tk.direction + "." + (tk.trainNumber || "tk" + seq) + "." + (seq++),
            trainNumber: tk.trainNumber || "",
            typeLabel: tk.trainType || "普通",
            trainName: tk.trainName || tk.trainType || "普通",
            originLabel: tk.origin || tkStops[0].name,
            originTime: tk.originTime || null,
            destinationLabel: tk.destination || tkStops[tkStops.length - 1].name,
            destinationTime: tk.destinationTime || null,
            viaUenoTokyo: !!tk.viaUenoTokyo,
            coreTag: (isYT || isShinjuku) ? "ssl" : (hasTokyoOrUeno ? "utl" : null),
            northTag: null,
            operationNote: tk.operationNote || "",
            direction: tk.direction,
            stops: tkStops
          };
        }
        if (enrichAndNormalizeStops(entry, lookup, aliases)) {
          unified.push(entry);
        }
      }

      // 2. 宇都宮線・高崎線の単独列車（統一座標系へ方向変換: 北->南="down", 南->北="up"）
      for (var p = 0; p < northPool.length; p++) {
        var np = northPool[p];
        if (usedNorth[np.uid]) continue;
        var rt2 = np.train;
        var st2 = convertRawStops(rt2.stops, lookup, aliases);
        if (!st2.length) continue;
        var uDir = rt2.direction === "up" ? "down" : "up";
        var isY2 = /Y$/.test(rt2.trainNumber || "");
        var isSj2 = rt2.origin === "新宿" || rt2.destination === "新宿";
        var hasTU2 = st2.some(function (s) { return s.name === "東京" || s.name === "上野"; });
        var entry2 = {
          id: "net." + calId + "." + np.northTag + "." + uDir + "." + (rt2.trainNumber || "n" + seq) + "." + (seq++),
          trainNumber: rt2.trainNumber || "",
          typeLabel: rt2.trainType || "普通",
          trainName: rt2.trainName || rt2.trainType || "普通",
          originLabel: rt2.origin || st2[0].name,
          originTime: rt2.originTime || null,
          destinationLabel: rt2.destination || st2[st2.length - 1].name,
          destinationTime: rt2.destinationTime || null,
          viaUenoTokyo: !!rt2.viaUenoTokyo,
          coreTag: (isY2 || isSj2) ? "ssl" : (hasTU2 ? "utl" : null),
          northTag: np.northTag,
          operationNote: rt2.operationNote || "",
          direction: uDir,
          stops: st2
        };
        if (enrichAndNormalizeStops(entry2, lookup, aliases)) {
          unified.push(entry2);
        }
      }

      var preparedAll = [];
      for (var u = 0; u < unified.length; u++) {
        var pt = prepareUnifiedTrain(unified[u], lookup, aliases);
        if (pt && pt.blocks.length >= 1) {
          preparedAll.push(pt);
        }
      }

      var calLabel = (tokRaw && tokRaw.calendarLabel) || (calId === "holiday" ? "土曜・休日" : "平日");
      var baseLabel = (tokaidoCfg.timetableSource && tokaidoCfg.timetableSource.sourceLabel) || "JR東日本時刻表";
      var dataset = {
        calendarId: calId,
        calendarLabel: calLabel,
        sourceLabel: baseLabel + "（" + calLabel + "）",
        preparedAll: preparedAll
      };
      networkDatasetCache[cacheKey] = dataset;
      return dataset;
    });
  }

  function buildCorridorView(catalog, dataset, routeSpec, opts) {
    var o = opts || {};
    var aliases = (catalog && catalog.stationAliases) || {};
    var corridorCfg = buildCorridorConfig(catalog, routeSpec);
    var spec = corridorCfg.routeSpec;
    var corridorGeom = o.activateStations !== false
      ? Stations.setActiveLine(corridorCfg, aliases)
      : Stations.createLineGeometry(corridorCfg, aliases);

    var inMapSet = Object.create(null);
    for (var s = 0; s < corridorGeom.STATIONS.length; s++) {
      inMapSet[corridorGeom.STATIONS[s].name] = true;
    }

    var viewCacheKey = spec.north + "|" + spec.core + "|" + spec.south;
    if (!dataset._viewCache) dataset._viewCache = Object.create(null);
    var cached = dataset._viewCache[viewCacheKey];
    var mapPrepared, allPreparedById, mapPreparedById;

    if (cached) {
      mapPrepared = cached.mapPrepared;
      allPreparedById = cached.allPreparedById;
      mapPreparedById = cached.mapPreparedById;
    } else {
      mapPrepared = [];
      allPreparedById = Object.create(null);
      mapPreparedById = Object.create(null);

      for (var i = 0; i < dataset.preparedAll.length; i++) {
        var basePt = dataset.preparedAll[i];
        var baseGeom = basePt.geometry;
        var viewStations = baseGeom.STATIONS.map(function (st) {
          return Object.assign({}, st, { inMap: !!inMapSet[st.name] });
        });
        var viewGeom = Object.assign({}, baseGeom, {
          STATIONS: viewStations,
          stations: viewStations
        });

        var hasInMapBlock = false;
        var viewBlocks = basePt.blocks.map(function (blk) {
          var stA = viewStations[blk.fromStation];
          var stB = viewStations[blk.toStation];
          var crossCoreMismatch = false;
          if (basePt.coreTag && basePt.coreTag !== spec.core) {
            var lo = Math.min(blk.kmFrom, blk.kmTo);
            var hi = Math.max(blk.kmFrom, blk.kmTo);
            // 赤羽(-13.2)〜横浜(28.8) の別線区間を跨ぐブロックは地図外扱い
            if (lo < 28.7 && hi > -13.1) {
              crossCoreMismatch = true;
            }
          }
          var outOfMap = !stA.inMap || !stB.inMap || crossCoreMismatch;
          if (!outOfMap) hasInMapBlock = true;
          return Object.assign({}, blk, { outOfMap: outOfMap });
        });

        var viewPt = Object.assign({}, basePt, {
          geometry: viewGeom,
          blocks: viewBlocks,
          mapMinKm: corridorGeom.minKm,
          mapTotalKm: corridorGeom.maxKm,
          hasInMapBlock: hasInMapBlock,
          scheduleStops: basePt.scheduleStops.map(function (ss) {
            return Object.assign({}, ss, { inMap: !!inMapSet[ss.name] });
          })
        });

        allPreparedById[viewPt.id] = viewPt;
        if (hasInMapBlock) {
          mapPrepared.push(viewPt);
          mapPreparedById[viewPt.id] = viewPt;
        }
      }
      dataset._viewCache[viewCacheKey] = {
        mapPrepared: mapPrepared,
        allPreparedById: allPreparedById,
        mapPreparedById: mapPreparedById
      };
    }

    function getRidePrepared(trainId) {
      return trainId ? (allPreparedById[trainId] || null) : null;
    }

    function getTrainSchedule(trainId) {
      var pt = getRidePrepared(trainId);
      if (!pt) return null;
      return {
        trainId: pt.id,
        trainNumber: pt.trainNumber,
        typeLabel: pt.typeLabel,
        trainName: pt.trainName,
        originLabel: pt.originLabel,
        destinationLabel: pt.destinationLabel,
        viaUenoTokyo: pt.viaUenoTokyo,
        coreTag: pt.coreTag,
        northTag: pt.northTag,
        southTag: pt.southTag,
        operationNote: pt.operationNote,
        direction: pt.direction,
        stops: pt.scheduleStops
      };
    }

    return {
      sourceLabel: dataset.sourceLabel,
      isSample: false,
      isNetwork: true,
      lineId: corridorCfg.id,
      lineName: corridorCfg.name,
      routeSpec: spec,
      routeSegments: corridorCfg.routeSegments,
      transfers: corridorCfg.transfers,
      calendarId: dataset.calendarId,
      calendarLabel: dataset.calendarLabel,
      geometry: corridorGeom,
      catalog: catalog,
      preparedTrains: mapPrepared,
      preparedById: mapPreparedById,
      allPreparedById: allPreparedById,
      getRidePrepared: getRidePrepared,
      getTrainSchedule: getTrainSchedule,
      switchRoute: function (nextRouteSpec, swOpts) {
        return buildCorridorView(catalog, dataset, nextRouteSpec, swOpts || o);
      },
      statesAt: function (tSec) {
        var out = [];
        for (var j = 0; j < mapPrepared.length; j++) {
          var pt = mapPrepared[j];
          var st = Trajectory.stateAt(pt, tSec);
          if (!st.active || st.outOfMap) continue;
          st.stationFloat = corridorGeom.stationFloatFromKm(st.km);
          attachTrainMeta(st, pt);
          st.coreTag = pt.coreTag;
          out.push(st);
        }
        return out;
      },
      ridingStateAt: function (trainId, tSec) {
        var pt = getRidePrepared(trainId);
        if (!pt) return null;
        var st = Trajectory.ridingStateAt(pt, tSec);
        if (!st || !st.active) return null;
        attachTrainMeta(st, pt);
        st.coreTag = pt.coreTag;
        return st;
      }
    };
  }

  function loadNetworkCorridor(catalog, routeSpec, opts) {
    var o = opts || {};
    var calId = (!o.calendarId || o.calendarId === "auto")
      ? detectCalendarId(o.date)
      : o.calendarId;
    return loadNetworkDataset(catalog, calId, o).then(function (dataset) {
      return buildCorridorView(catalog, dataset, routeSpec, o);
    });
  }

  var api = {
    parseHmToSec: parseHmToSec,
    isJapaneseHoliday: isJapaneseHoliday,
    detectCalendarId: detectCalendarId,
    registerProvider: registerProvider,
    adaptOdptTrainTimetables: adaptOdptTrainTimetables,
    projectTimetableToCorridor: projectTimetableToCorridor,
    createTimetableSource: createTimetableSource,
    loadCatalog: loadCatalog,
    findLineConfig: findLineConfig,
    loadLineSource: loadLineSource,
    getDefaultRouteSpec: getDefaultRouteSpec,
    normalizeRouteSpec: normalizeRouteSpec,
    formatRouteLabel: formatRouteLabel,
    loadNetworkCorridor: loadNetworkCorridor,
    generateSampleTimetable: generateSampleTimetable
  };
  if (isNode) module.exports = api;
  else root.RideDatasource = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
