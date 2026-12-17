/**
 * VIS（情報提供装置）運行情報フィード基盤
 *
 * 静的サイトのまま動作しつつ、将来 ODPT（odpt:TrainInformation）API または
 * 配信プロキシ（api.py）へプロバイダ切替だけで接続できるよう設計した変換・管理層。
 *
 * 対象範囲:
 *   - JR東日本 首都圏エリア在来線（jr-east-kanto）
 *   - 東京を発着する新幹線（shinkansen-tokyo）
 *   - 相互乗り入れ先のJR区間（jr-through: 例 東海道線は熱海〜沼津まで）
 *   - 関東の私鉄・公営・第三セクター（kanto-private）
 *
 * ブラウザ（window.RideVisFeed）と Node（module.exports）の両方で利用可能。
 */
(function (root) {
  "use strict";

  var isNode = (typeof module !== "undefined" && module.exports);
  var LedSpec = isNode ? require("./led-spec.js") : root.RideLedSpec;

  var DEFAULT_SCOPE_CATEGORIES = {
    "jr-east-kanto": true,
    "shinkansen-tokyo": true,
    "jr-through": true,
    "kanto-private": true
  };

  /* ---------- ユーティリティ ---------- */

  function extractLangText(val, lang) {
    if (val == null) return "";
    if (typeof val === "string") return val;
    if (typeof val === "object") {
      if (val[lang]) return String(val[lang]);
      if (lang === "ja" && val["ja-Hrkt"]) return String(val["ja-Hrkt"]);
      var keys = Object.keys(val);
      for (var i = 0; i < keys.length; i++) {
        if (val[keys[i]]) return String(val[keys[i]]);
      }
    }
    return "";
  }

  function loadJsonResource(urlOrPath, baseDir) {
    if (isNode && !/^https?:\/\//i.test(urlOrPath)) {
      var fs = require("fs");
      var path = require("path");
      var dir = baseDir || __dirname;
      var abs = path.isAbsolute(urlOrPath) ? urlOrPath : path.join(dir, urlOrPath);
      return Promise.resolve(JSON.parse(fs.readFileSync(abs, "utf8")));
    }
    var target = baseDir ? (baseDir.replace(/\/+$/, "") + "/" + urlOrPath.replace(/^\/+/, "")) : urlOrPath;
    return fetch(target).then(function (res) {
      if (!res.ok) throw new Error("Failed to load " + target + " (HTTP " + res.status + ")");
      return res.json();
    });
  }

  /**
   * 路線カタログのインデックスを構築する。
   */
  function buildCatalogIndex(catalog) {
    var byRailway = Object.create(null);
    var lines = (catalog && catalog.lines) || [];
    for (var i = 0; i < lines.length; i++) {
      var entry = lines[i];
      if (entry.odptRailway) byRailway[entry.odptRailway] = entry;
      var aliases = entry.aliases || [];
      for (var j = 0; j < aliases.length; j++) {
        byRailway[aliases[j]] = entry;
      }
    }
    return {
      raw: catalog || {},
      byRailway: byRailway,
      statusMap: (catalog && catalog.statusMap) || [],
      normalKeywords: (catalog && catalog.normalKeywords) || [],
      testSamples: (catalog && catalog.testSamples) || []
    };
  }

  /**
   * VIS日本語本文をJR東日本VIS表記へ正規化する。
   * - 改行・重複空白の除去
   * - 「出ています」→「でています」（実車VISのひらがな表記に統一）
   * - 複数文を句点「。」直後に隙間なく連結
   * - 末尾句点「。」の補完
   */
  function formatVisDetailJp(rawText) {
    if (!rawText) return "";
    var s = String(rawText)
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t\u3000]*\n+[ \t\u3000]*/g, "")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/。\s+/g, "。")
      .replace(/出ています/g, "でています")
      .trim();
    if (!s) return "";
    if (!/[。！？]$/.test(s)) {
      s += "。";
    }
    return s;
  }

  function isNormalOperation(record, index) {
    var statusJa = extractLangText(record["odpt:trainInformationStatus"], "ja").trim();
    var titleJa = extractLangText(record["dc:title"], "ja").trim();
    var textJa = extractLangText(record["odpt:trainInformationText"], "ja").trim();
    var combined = [statusJa, titleJa, textJa].join(" ");
    if (!combined.trim()) return true;

    var normals = (index && index.normalKeywords) || [];
    var hasNormal = false;
    for (var i = 0; i < normals.length; i++) {
      if (combined.indexOf(normals[i]) >= 0) {
        hasNormal = true;
        break;
      }
    }
    if (hasNormal) {
      // 平常案内のみであり、かつ遅延・運休・見合わせ等の異常語を含まない場合は除外
      if (!/(遅延|遅れ|見合わせ|見合せ|運休|直通運転を中止|直通運転中止|ダイヤ乱れ|ダイヤが乱れ|運転再開)/.test(combined)) {
        return true;
      }
    }
    return false;
  }

  /**
   * 対象範囲（関東私鉄・JR東日本首都圏・東京発着新幹線・相互乗り入れ先JR区間）に
   * 含まれるレコードかを判定する。
   */
  function isInScope(record, index, opts) {
    if (!record || typeof record !== "object") return false;
    var railway = record["odpt:railway"];
    if (!railway || !index || !index.byRailway) return false;
    var lineMeta = index.byRailway[railway];
    if (!lineMeta) return false;

    var allowedCats = (opts && opts.categories) || DEFAULT_SCOPE_CATEGORIES;
    if (!allowedCats[lineMeta.category]) return false;

    // 相互乗り入れ先JR区間（例: JR東海 東海道線は熱海〜沼津まで）の区間フィルタ
    if (lineMeta.throughScope) {
      var detailJa = extractLangText(record["odpt:trainInformationText"], "ja");
      var scope = lineMeta.throughScope;
      var includes = scope.includeKeywords || [];
      var excludes = scope.excludeOnlyKeywords || [];

      var hasInclude = false;
      for (var i = 0; i < includes.length; i++) {
        if (detailJa.indexOf(includes[i]) >= 0) {
          hasInclude = true;
          break;
        }
      }
      var hasExclude = false;
      for (var j = 0; j < excludes.length; j++) {
        if (detailJa.indexOf(excludes[j]) >= 0) {
          hasExclude = true;
          break;
        }
      }
      if (hasExclude && !hasInclude) return false;
      if (includes.length > 0 && !hasInclude) return false;
    }

    return true;
  }

  function resolveVisStatus(record, detailJp, index) {
    var statusJa = extractLangText(record["odpt:trainInformationStatus"], "ja").trim();
    var titleJa = extractLangText(record["dc:title"], "ja").trim();
    var map = (index && index.statusMap) || [];

    // 1. status フィールドを優先照合
    var primaryText = statusJa || titleJa;
    var best = null;
    if (primaryText) {
      for (var i = 0; i < map.length; i++) {
        var row = map[i];
        var m = row.match || [];
        for (var j = 0; j < m.length; j++) {
          if (primaryText.indexOf(m[j]) >= 0) {
            if (!best || (row.priority || 0) > (best.priority || 0)) best = row;
          }
        }
      }
    }

    // 2. status で決まらなければ本文から推定
    if (!best && detailJp) {
      for (var k = 0; k < map.length; k++) {
        var row2 = map[k];
        var m2 = row2.match || [];
        for (var n = 0; n < m2.length; n++) {
          if (detailJp.indexOf(m2[n]) >= 0) {
            if (!best || (row2.priority || 0) > (best.priority || 0)) best = row2;
          }
        }
      }
    }

    if (best) {
      return { key: best.key, jp: best.jp, en: best.en, priority: best.priority || 0 };
    }
    return { key: "delay", jp: statusJa || "遅延", en: "Delay", priority: 50 };
  }

  /**
   * ODPT odpt:TrainInformation 1件を VIS LED表示項目へ変換する。
   * 対象外または平常運転の場合は null を返す。
   */
  function normalizeOdptTrainInfo(record, index, opts) {
    if (!isInScope(record, index, opts)) return null;
    if (isNormalOperation(record, index)) return null;

    var railway = record["odpt:railway"];
    var lineMeta = index.byRailway[railway];
    var rawDetail = extractLangText(record["odpt:trainInformationText"], "ja");
    var detailJp = formatVisDetailJp(rawDetail);
    if (!detailJp) return null;

    var status = resolveVisStatus(record, detailJp, index);
    var vis = LedSpec
      ? LedSpec.buildVisInfo(lineMeta.jp, lineMeta.en, status.jp, status.en, detailJp, opts && opts.visOpts)
      : {
          heading: "【" + lineMeta.jp + " " + status.jp + " " + lineMeta.en + " " + status.en + "】",
          detailJp: detailJp,
          text: "【" + lineMeta.jp + " " + status.jp + " " + lineMeta.en + " " + status.en + "】\u3000" + detailJp,
          runs: [
            { text: "【" + lineMeta.jp + " " + status.jp + " " + lineMeta.en + " " + status.en + "】", color: 3 },
            { text: "\u3000" + detailJp, color: 2 }
          ],
          waitAfterMs: 1200
        };

    var signature = [railway, status.key, detailJp].join("|");
    return {
      id: record["@id"] || signature,
      signature: signature,
      railway: railway,
      operator: record["odpt:operator"] || lineMeta.operator || "",
      category: lineMeta.category,
      lineJp: lineMeta.jp,
      lineEn: lineMeta.en,
      statusKey: status.key,
      statusJp: status.jp,
      statusEn: status.en,
      priority: (lineMeta.priority || 50) * 10 + (status.priority || 0),
      heading: vis.heading,
      detailJp: detailJp,
      text: vis.text,
      runs: vis.runs,
      waitAfterMs: vis.waitAfterMs,
      date: record["dc:date"] || new Date().toISOString()
    };
  }

  /**
   * ODPT配列をフィルタ・変換・優先度ソート・重複排除して返す。
   */
  function adaptOdptTrainInformationList(records, index, opts) {
    var o = opts || {};
    var maxItems = o.maxItems != null
      ? o.maxItems
      : (LedSpec && LedSpec.VIS_CONFIG ? LedSpec.VIS_CONFIG.maxItems : 5);
    var ridingRailways = o.ridingRailways || null;

    var out = [];
    var seenSig = Object.create(null);
    var list = Array.isArray(records) ? records : [];
    for (var i = 0; i < list.length; i++) {
      var item = normalizeOdptTrainInfo(list[i], index, o);
      if (!item || seenSig[item.signature]) continue;
      seenSig[item.signature] = true;
      var boost = (ridingRailways && ridingRailways[item.railway]) ? 5000 : 0;
      item._sortScore = item.priority + boost;
      out.push(item);
    }

    out.sort(function (a, b) {
      return b._sortScore - a._sortScore;
    });

    if (maxItems > 0 && out.length > maxItems) {
      out = out.slice(0, maxItems);
    }
    return out;
  }

  /* ---------- プロバイダレジストリ（静的 / 将来のODPT API・プロキシ切替） ---------- */

  var providers = Object.create(null);

  function registerProvider(name, fetchFn) {
    providers[name] = fetchFn;
  }

  // 既定: 静的サイト向け（自動の外部通信は行わず、テストVIS発信等で動作）
  registerProvider("static-empty", function () {
    return Promise.resolve([]);
  });

  // 静的JSONファイルやカタログ内蔵テストサンプルから読み込むプロバイダ
  registerProvider("static-mock", function (opts, index) {
    if (opts && opts.url) {
      return loadJsonResource(opts.url, opts.baseDir);
    }
    return Promise.resolve((index && index.testSamples) ? index.testSamples.slice() : []);
  });

  // 将来の配信プロキシ（例: /api/apps/train-motor/vis）またはODPT API直接接続向けプロバイダ
  registerProvider("odpt-proxy", function (opts) {
    var endpoint = (opts && opts.endpoint) || "/api/apps/train-motor/vis";
    return fetch(endpoint).then(function (res) {
      if (!res.ok) throw new Error("VIS proxy fetch failed (HTTP " + res.status + ")");
      return res.json();
    });
  });

  registerProvider("odpt-api", function (opts) {
    var endpoint = (opts && opts.endpoint) || "https://api.odpt.org/api/v4/odpt:TrainInformation";
    var params = [];
    if (opts && opts.operator) params.push("odpt:operator=" + encodeURIComponent(opts.operator));
    if (opts && opts.consumerKey) params.push("acl:consumerKey=" + encodeURIComponent(opts.consumerKey));
    var url = endpoint + (params.length ? ((endpoint.indexOf("?") >= 0 ? "&" : "?") + params.join("&")) : "");
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error("ODPT VIS fetch failed (HTTP " + res.status + ")");
      return res.json();
    });
  });

  /* ---------- VIS フィードマネージャー（差分検知・5秒後テスト発信） ---------- */

  function VisFeedManager(opts) {
    var o = opts || {};
    this.providerName = o.provider || "static-empty";
    this.providerOpts = o.providerOpts || {};
    this.catalogIndex = o.catalog ? buildCatalogIndex(o.catalog) : null;
    this.activeItems = [];
    this.knownSignatures = Object.create(null);
    this.listeners = [];
    this.testSampleCursor = 0;
    this.pendingTestTimer = null;
    this.pendingTestDueMs = 0;
    this.pollTimer = null;
    this.initialized = false;
  }

  VisFeedManager.prototype.loadCatalog = function (urlOrPath, baseDir) {
    var self = this;
    return loadJsonResource(urlOrPath || "data/vis-lines.json", baseDir).then(function (cat) {
      self.catalogIndex = buildCatalogIndex(cat);
      return self.catalogIndex;
    });
  };

  VisFeedManager.prototype.setCatalog = function (catalog) {
    this.catalogIndex = buildCatalogIndex(catalog);
    return this.catalogIndex;
  };

  VisFeedManager.prototype.subscribe = function (fn) {
    if (typeof fn === "function") this.listeners.push(fn);
    var self = this;
    return function unsubscribe() {
      var idx = self.listeners.indexOf(fn);
      if (idx >= 0) self.listeners.splice(idx, 1);
    };
  };

  VisFeedManager.prototype._emit = function (event) {
    for (var i = 0; i < this.listeners.length; i++) {
      try {
        this.listeners[i](event);
      } catch (err) {
        console.error("VIS listener error:", err);
      }
    }
  };

  VisFeedManager.prototype.getActiveItems = function () {
    return this.activeItems.slice();
  };

  VisFeedManager.prototype.getVersionSignature = function () {
    if (!this.activeItems.length) return "none";
    return this.activeItems.map(function (it) { return it.signature; }).join(";;");
  };

  /**
   * 運行情報リスト（ODPT形式）を取り込み、差分を検知してリスナーへ通知する。
   */
  VisFeedManager.prototype.ingestRecords = function (records, opts) {
    if (!this.catalogIndex) return { items: [], added: [], removed: [] };
    var o = opts || {};
    var nextItems = adaptOdptTrainInformationList(records, this.catalogIndex, o);
    var prevMap = this.knownSignatures;
    var nextMap = Object.create(null);
    var added = [];
    var removed = [];

    for (var i = 0; i < nextItems.length; i++) {
      var it = nextItems[i];
      nextMap[it.signature] = it;
      if (!prevMap[it.signature]) {
        added.push(it);
      }
    }
    var prevKeys = Object.keys(prevMap);
    for (var j = 0; j < prevKeys.length; j++) {
      if (!nextMap[prevKeys[j]]) {
        removed.push(prevMap[prevKeys[j]]);
      }
    }

    var shouldNotifyInterrupt = !!o.forceInterrupt || (this.initialized && added.length > 0);
    this.activeItems = nextItems;
    this.knownSignatures = nextMap;
    this.initialized = true;

    this._emit({
      type: shouldNotifyInterrupt ? "vis_interrupt" : "vis_update",
      items: nextItems.slice(),
      added: added,
      removed: removed,
      primaryItem: added[0] || nextItems[0] || null,
      source: o.source || this.providerName
    });

    return { items: nextItems, added: added, removed: removed };
  };

  VisFeedManager.prototype.refresh = function (opts) {
    var self = this;
    var fn = providers[this.providerName];
    if (!fn) return Promise.reject(new Error("Unknown VIS provider: " + this.providerName));
    return Promise.resolve(fn(this.providerOpts, this.catalogIndex)).then(function (records) {
      return self.ingestRecords(records, opts);
    });
  };

  /**
   * テストVISを指定秒数後（既定5000ms）に配信予約する。
   * カタログ内のODPT形式サンプルを順番に取り出し、本番と同一の変換パイプラインを通して発火する。
   */
  VisFeedManager.prototype.scheduleTestDispatch = function (delayMs, opts) {
    var self = this;
    var delay = delayMs != null ? Math.max(0, Number(delayMs)) : 5000;
    if (this.pendingTestTimer != null) {
      clearTimeout(this.pendingTestTimer);
      this.pendingTestTimer = null;
    }

    var nowMs = Date.now();
    this.pendingTestDueMs = nowMs + delay;
    this._emit({
      type: "vis_test_scheduled",
      delayMs: delay,
      dueMs: this.pendingTestDueMs
    });

    this.pendingTestTimer = setTimeout(function () {
      self.pendingTestTimer = null;
      self.pendingTestDueMs = 0;
      self.dispatchTestNow(opts);
    }, delay);

    return this.pendingTestDueMs;
  };

  VisFeedManager.prototype.dispatchTestNow = function (opts) {
    if (!this.catalogIndex || !this.catalogIndex.testSamples.length) return null;
    var samples = this.catalogIndex.testSamples;
    var idx = (opts && opts.sampleIndex != null)
      ? (opts.sampleIndex % samples.length)
      : (this.testSampleCursor++ % samples.length);
    var sample = Object.assign({}, samples[idx], {
      "@id": "urn:vis:test:" + idx + ":" + Date.now(),
      "dc:date": new Date().toISOString()
    });
    return this.ingestRecords([sample], {
      forceInterrupt: true,
      source: "test-vis",
      visOpts: opts && opts.visOpts
    });
  };

  VisFeedManager.prototype.cancelScheduledTest = function () {
    if (this.pendingTestTimer != null) {
      clearTimeout(this.pendingTestTimer);
      this.pendingTestTimer = null;
      this.pendingTestDueMs = 0;
    }
  };

  VisFeedManager.prototype.clearActive = function () {
    this.activeItems = [];
    this.knownSignatures = Object.create(null);
    this._emit({
      type: "vis_update",
      items: [],
      added: [],
      removed: [],
      primaryItem: null,
      source: "clear"
    });
  };

  var api = {
    DEFAULT_SCOPE_CATEGORIES: DEFAULT_SCOPE_CATEGORIES,
    buildCatalogIndex: buildCatalogIndex,
    formatVisDetailJp: formatVisDetailJp,
    isNormalOperation: isNormalOperation,
    isInScope: isInScope,
    resolveVisStatus: resolveVisStatus,
    normalizeOdptTrainInfo: normalizeOdptTrainInfo,
    adaptOdptTrainInformationList: adaptOdptTrainInformationList,
    registerProvider: registerProvider,
    VisFeedManager: VisFeedManager
  };

  if (isNode) module.exports = api;
  else root.RideVisFeed = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
