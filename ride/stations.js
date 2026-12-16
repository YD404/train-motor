/**
 * 路線ジオメトリ管理（駅一覧・営業キロ・区間最高速度）
 *
 * 路線ごとの駅・営業キロ・最高速度は ride/data/lines.json から読み込む。
 * 路線追加時はデータファイル側へ追記し、本ファイルへハードコードしない。
 * Node環境では既定路線を ride/data/lines.json から自動初期化する。
 */
(function (root) {
  "use strict";

  var DEFAULT_LIMIT_KMH = 110;

  function canonicalName(name, aliases) {
    var s = String(name || "").trim();
    return (aliases && aliases[s]) ? aliases[s] : s;
  }

  /**
   * 路線設定（lines.json の 1 要素）からジオメトリオブジェクトを生成する。
   */
  function createLineGeometry(lineConfig, aliases) {
    var cfg = lineConfig || {};
    var rawStations = Array.isArray(cfg.stations) ? cfg.stations : [];
    var stations = rawStations.map(function (st, idx) {
      return {
        index: idx,
        name: st.name,
        km: Number(st.km),
        limitToNextKmh: st.limitToNextKmh != null ? Number(st.limitToNextKmh) : null,
        code: st.code || "",
        inMap: st.inMap !== false,
        line: st.line || "",
        colorKey: st.colorKey || ""
      };
    });
    var indexByName = Object.create(null);
    for (var i = 0; i < stations.length; i++) {
      indexByName[stations[i].name] = i;
    }

    function segmentLimitKmh(idx) {
      if (idx < 0 || idx >= stations.length - 1) return DEFAULT_LIMIT_KMH;
      var lim = stations[idx].limitToNextKmh;
      return (lim != null && isFinite(lim) && lim > 0) ? lim : DEFAULT_LIMIT_KMH;
    }

    function blockLimitKmh(a, b) {
      var lo = Math.min(a, b);
      var hi = Math.max(a, b);
      var lim = Infinity;
      for (var k = lo; k < hi; k++) {
        lim = Math.min(lim, segmentLimitKmh(k));
      }
      return lim === Infinity ? DEFAULT_LIMIT_KMH : lim;
    }

    function stationFloatFromKm(km) {
      if (!stations.length) return 0;
      if (km <= stations[0].km) return 0;
      var last = stations.length - 1;
      if (km >= stations[last].km) return last;
      for (var k = 0; k < last; k++) {
        if (km <= stations[k + 1].km) {
          var span = stations[k + 1].km - stations[k].km;
          return span > 0 ? (k + (km - stations[k].km) / span) : k;
        }
      }
      return last;
    }

    function resolveStationIndex(name, extraAliases) {
      var s = canonicalName(name, extraAliases || aliases);
      if (Object.prototype.hasOwnProperty.call(indexByName, s)) {
        return indexByName[s];
      }
      if (aliases && extraAliases) {
        var s2 = canonicalName(s, aliases);
        if (Object.prototype.hasOwnProperty.call(indexByName, s2)) {
          return indexByName[s2];
        }
      }
      return -1;
    }

    return {
      id: cfg.id || "",
      odptRailway: cfg.odptRailway || "",
      name: cfg.name || "",
      nameEn: cfg.nameEn || "",
      color: cfg.color || "#e06b12",
      corridorLabel: cfg.corridorLabel || "",
      STATIONS: stations,
      stations: stations,
      minKm: stations.length ? stations[0].km : 0,
      maxKm: stations.length ? stations[stations.length - 1].km : 0,
      totalKm: stations.length ? stations[stations.length - 1].km : 0,
      segmentLimitKmh: segmentLimitKmh,
      blockLimitKmh: blockLimitKmh,
      stationFloatFromKm: stationFloatFromKm,
      resolveStationIndex: resolveStationIndex
    };
  }

  var activeGeometry = createLineGeometry({ stations: [] });
  var STATIONS_REF = [];

  function setActiveLine(lineConfig, aliases) {
    activeGeometry = createLineGeometry(lineConfig, aliases);
    STATIONS_REF.length = 0;
    for (var i = 0; i < activeGeometry.stations.length; i++) {
      STATIONS_REF.push(activeGeometry.stations[i]);
    }
    return activeGeometry;
  }

  function getActiveGeometry() {
    return activeGeometry;
  }

  // Node環境では ride/data/lines.json の既定路線を自動読み込み（テスト・ツール向け）
  if (typeof module !== "undefined" && module.exports) {
    try {
      var fs = require("fs");
      var path = require("path");
      var catalogPath = path.join(__dirname, "data", "lines.json");
      if (fs.existsSync(catalogPath)) {
        var catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
        var defLine = (catalog.lines || []).find(function (l) {
          return l.id === catalog.defaultLineId;
        }) || (catalog.lines || [])[0];
        if (defLine) {
          setActiveLine(defLine, catalog.stationAliases || {});
        }
      }
    } catch (_) {
      // 読み込み失敗時は空のまま保持
    }
  }

  var api = {
    STATIONS: STATIONS_REF,
    createLineGeometry: createLineGeometry,
    setActiveLine: setActiveLine,
    getActiveGeometry: getActiveGeometry,
    segmentLimitKmh: function (i) { return activeGeometry.segmentLimitKmh(i); },
    blockLimitKmh: function (a, b) { return activeGeometry.blockLimitKmh(a, b); },
    stationFloatFromKm: function (km) { return activeGeometry.stationFloatFromKm(km); },
    resolveStationIndex: function (name, aliases) { return activeGeometry.resolveStationIndex(name, aliases); }
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RideStations = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
