/**
 * 路線図UI + 乗車制御（計画5章）
 * データ源は RideDatasource のインターフェース越しに使う。
 * 現在はサンプルダイヤ（架空・機械生成）。実データはサーバー側計算の
 * 列車状態配信へ差し替える前提（計画3.1）で、ここでは statesAt(t) の形を保つ。
 */
(function () {
  "use strict";

  var Stations = window.RideStations;
  var Datasource = window.RideDatasource;
  var ROW_H = 56;

  var source = null;
  var audio = new window.RideAudio();
  var ridingTrainId = null;
  var trainEls = {}; // trainId -> button要素

  // ---- 時計（デバッグ時刻対応、位置は絶対時刻から計算） ----
  var clock = { baseRealMs: Date.now(), baseSimSec: nowServiceSec(), rate: 1, debug: false };
  function nowServiceSec() {
    var d = new Date();
    return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000;
  }
  function simSec() {
    return clock.baseSimSec + (Date.now() - clock.baseRealMs) / 1000 * clock.rate;
  }
  function setClock(sim, rate, debug) {
    clock.baseRealMs = Date.now();
    clock.baseSimSec = sim;
    if (rate != null) clock.rate = rate;
    clock.debug = !!debug;
  }
  function fmtClock(sec) {
    var s = ((Math.floor(sec) % 86400) + 86400) % 86400;
    var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60;
    return pad(h) + ":" + pad(m) + ":" + pad(ss);
  }
  function fmtHM(sec) {
    var s = ((Math.floor(sec) % 86400) + 86400) % 86400;
    return pad(Math.floor(s / 3600)) + ":" + pad(Math.floor(s % 3600 / 60));
  }
  function pad(n) { return (n < 10 ? "0" : "") + n; }

  // ---- 路線図構築 ----
  var stationsEl = document.getElementById("stations");
  function renderStations() {
    stationsEl.innerHTML = "";
    Stations.STATIONS.forEach(function (st) {
      var row = document.createElement("div");
      row.className = "stationRow";
      row.innerHTML =
        '<span class="stationName"></span>' +
        '<span class="stationKm"></span>' +
        '<span class="stationDot"></span>';
      row.querySelector(".stationName").textContent = st.name;
      row.querySelector(".stationKm").textContent = st.km.toFixed(1) + " km";
      stationsEl.appendChild(row);
    });
  }
  var trainsEl = document.getElementById("trains");
  var mapEl = document.getElementById("map");

  Datasource.loadCatalog("data/lines.json").then(function (catalog) {
    return Datasource.loadLineSource(catalog, { calendarId: "auto" });
  }).then(function (loaded) {
    source = loaded;
    renderStations();
    document.getElementById("sampleBadge").hidden = !source.isSample;
    document.getElementById("sourceLabel").textContent = source.sourceLabel;
  }).catch(function (err) {
    console.error("Failed to load timetable:", err);
  });

  function trainElFor(state) {
    var el = trainEls[state.trainId];
    if (!el) {
      el = document.createElement("button");
      el.type = "button";
      el.className = "trainMark " + state.direction;
      el.innerHTML = '<span class="tri"></span>';
      el.setAttribute("aria-label", state.typeLabel + " " + state.destinationLabel + "行き");
      el.addEventListener("click", function () { ride(state.trainId); });
      trainsEl.appendChild(el);
      trainEls[state.trainId] = el;
    }
    return el;
  }

  // ---- 乗車 ----
  var ridePanel = document.getElementById("ridePanel");
  var rideTitle = document.getElementById("rideTitle");
  var rideDetail = document.getElementById("rideDetail");
  var resumeBtn = document.getElementById("resumeAudioBtn");

  function ride(trainId) {
    // タップイベント内で AudioContext 生成/resume（計画5.2）
    audio.ensureContextSync();
    audio.init();
    ridingTrainId = trainId;
    ridePanel.hidden = false;
    audio.fadeTo(1, 0.25);
  }
  function alight(fadeSec) {
    ridingTrainId = null;
    ridePanel.hidden = true;
    audio.fadeTo(0, fadeSec || 0.3);
    audio.setControl(0, 0, 0);
  }
  document.getElementById("alightBtn").addEventListener("click", function () { alight(0.3); });
  resumeBtn.addEventListener("click", function () {
    audio.ensureContextSync();
    audio.fadeTo(1, 0.25); // 復帰時フェードイン（計画5.2）
    resumeBtn.hidden = true;
  });

  // バックグラウンド対策（計画5.2）
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      audio.fadeTo(0, 0.1);
      audio.suspend();
    } else if (ridingTrainId) {
      if (audio.isSuspended()) resumeBtn.hidden = false;
      else audio.fadeTo(1, 0.25);
    }
  });

  // ---- デバッグ時刻 ----
  document.getElementById("debugApply").addEventListener("click", function () {
    var v = document.getElementById("debugTime").value;
    if (!v) return;
    var parts = v.split(":").map(Number);
    var sec = parts[0] * 3600 + parts[1] * 60 + (parts[2] || 0);
    setClock(sec, Number(document.getElementById("debugRate").value), true);
  });
  document.getElementById("debugRate").addEventListener("change", function (e) {
    setClock(simSec(), Number(e.target.value), clock.debug);
  });
  document.getElementById("debugNow").addEventListener("click", function () {
    document.getElementById("debugRate").value = "1";
    setClock(nowServiceSec(), 1, false);
  });

  // ---- 音響設定（最小版） ----
  var modal = document.getElementById("optionsModal");
  document.getElementById("optionsBtn").addEventListener("click", function () { modal.hidden = false; });
  document.getElementById("optionsClose").addEventListener("click", function () { modal.hidden = true; });
  function bindRange(id, outId, key) {
    var input = document.getElementById(id);
    var out = document.getElementById(outId);
    input.addEventListener("input", function () {
      out.textContent = Number(input.value).toFixed(2);
      var patch = {};
      patch[key] = Number(input.value);
      audio.setOverrides(patch);
    });
  }
  bindRange("optVolume", "optVolumeOut", "masterGain");
  bindRange("optGear", "optGearOut", "gearGain");
  bindRange("optFan", "optFanOut", "fanGain");
  document.getElementById("optListen").addEventListener("change", function (e) {
    audio.setOverrides({ listeningMode: e.target.value });
  });

  // ---- 描画ループ ----
  var clockLabel = document.getElementById("clockLabel");
  function frame() {
    var t = simSec();
    clockLabel.textContent = fmtClock(t) + (clock.debug ? "（デバッグ）" : "");
    if (!source) {
      requestAnimationFrame(frame);
      return;
    }
    var states = source.statesAt(t);
    var seen = {};
    var ridingState = null;

    states.forEach(function (st) {
      seen[st.trainId] = true;
      var el = trainElFor(st);
      var y = (st.stationFloat + 0.5) * ROW_H;
      el.style.top = y + "px";
      // 上りは線の左、下りは線の右（線は left:62%）
      el.style.left = st.direction === "down"
        ? "calc(62% + 14px)"
        : "calc(62% - 58px)";
      el.classList.toggle("riding", st.trainId === ridingTrainId);
      if (st.trainId === ridingTrainId) ridingState = st;
    });
    Object.keys(trainEls).forEach(function (id) {
      if (!seen[id]) {
        trainEls[id].remove();
        delete trainEls[id];
      }
    });

    if (ridingTrainId) {
      if (!ridingState && source.ridingStateAt) {
        ridingState = source.ridingStateAt(ridingTrainId, t);
      }
      if (ridingState) {
        audio.setControl(ridingState.speedKmh, ridingState.torque, ridingState.accKmhS);
        var fromName = ridingState.fromStationName ||
          (Stations.STATIONS[ridingState.fromStation] ? Stations.STATIONS[ridingState.fromStation].name : "");
        var toName = ridingState.toStationName ||
          (Stations.STATIONS[ridingState.toStation] ? Stations.STATIONS[ridingState.toStation].name : "");
        var nextStopName = ridingState.nextStopStationName ||
          (Stations.STATIONS[ridingState.nextStopStation] ? Stations.STATIONS[ridingState.nextStopStation].name : "");
        rideTitle.textContent =
          ridingState.typeLabel + " " + ridingState.destinationLabel + "行き";
        rideDetail.textContent =
          (ridingState.phase === "停車"
            ? fromName + (ridingState.arrivedTerminal ? " 終点到着" : " 停車中")
            : fromName + " → " + toName + " " + ridingState.phase) +
          " / " + ridingState.speedKmh.toFixed(0) + " km/h" +
          (ridingState.arrivedTerminal
            ? ""
            : " / 次駅 " + nextStopName + " " + fmtHM(ridingState.nextArrivalSec) + "着");
        if (!document.hidden && audio.isSuspended() && audio.ready) {
          resumeBtn.hidden = false;
        }
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
