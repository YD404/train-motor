/**
 * E231系1000番台 Physical Modeling Workbench UI + AudioWorkletブリッジ
 * - デフォルト「現在の速度」タブ: Geolocation API 計測速度へ加速度ベースで滑らかに追従
 * - 「ノッチ」タブ: 実車準拠14段マスコン(B8〜P5)と瞬間速度指定
 * - AudioWorklet(Blob URL)でMotorPhysicsEngineをオーディオ専用スレッド実行
 */
(function () {
  "use strict";

  var NOTCHES = [
    { id: "B8", label: "常用最大" },
    { id: "B7", label: "制動7" },
    { id: "B6", label: "制動6" },
    { id: "B5", label: "制動5" },
    { id: "B4", label: "制動4" },
    { id: "B3", label: "制動3" },
    { id: "B2", label: "制動2" },
    { id: "B1", label: "制動1" },
    { id: "N",  label: "切" },
    { id: "P1", label: "力行1" },
    { id: "P2", label: "力行2" },
    { id: "P3", label: "力行3" },
    { id: "P4", label: "力行4" },
    { id: "P5", label: "力行5" }
  ];
  var NOTCH_N = 8;

  var ICON_VOLUME_ON = '<path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/>';
  var ICON_VOLUME_OFF = '<path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/>';
  var ICON_GPS_ON = '<path d="M12 8c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4zm8.94 3A8.994 8.994 0 0 0 13 3.06V1h-2v2.06A8.994 8.994 0 0 0 3.06 11H1v2h2.06A8.994 8.994 0 0 0 11 20.94V23h2v-2.06A8.994 8.994 0 0 0 20.94 13H23v-2h-2.06zM12 19c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7z"/>';
  var ICON_GPS_OFF = '<path d="M6 6h12v12H6z"/>';

  var S = {
    profile: window.cloneProfile(),
    mode: "gps",
    target: 0,
    gpsMeasuredKmh: null,
    speedScale: 1,
    notch: NOTCH_N,
    v: 0,
    acc: 0,
    torque: 0,
    regime: "停止",
    timeScale: 1,
    showMarkers: true,
    specOpen: false,
    scopeOpen: false,
    overrides: {
      masterGain: 0.72,
      carrierBaseHz: 1050,
      crashBottomHz: 670,
      modulationScheme: "svpwm",
      listeningMode: "cabin",
      saturation: 1.08,
      slotDepth: 0.055,
      r0Gain: 1.85,
      r4Gain: 1.05,
      gearGain: 0.92,
      fanGain: 0.75,
      railGain: 0.65,
      coastMotorGain: 0.2,
      sivGain: 0.04,
      muteR0: false,
      muteR4: false,
      muteSlot: false,
      muteGear: false,
      muteFan: false,
      muteRail: false,
      muteSiv: false,
      randomCarrierHz: 3,
      stereoWidth: 0.85
    }
  };

  var telemetry = {
    speedKmh: 0, accKmhS: 0, torque: 0,
    fr: 0, f1: 0, fc: 1050, fg: 0, modIndex: 0.05,
    mode: "async", modeLabel: "停止", gateEnv: 0,
    scopeV: new Float32Array(256),
    scopeB: new Float32Array(256),
    scopeF: new Float32Array(256)
  };

  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function $(id) { return document.getElementById(id); }
  function maxV() { return S.profile.mechanics.max_speed_kmh || 120; }

  /* ---------- AudioWorklet / Fallback Engine ---------- */
  var AC = null;
  var workletNode = null;
  var fallbackNode = null;
  var fallbackDriver = null;
  var fallbackEngine = null;
  var fallbackVehicle = null;
  var fallbackInput = null;
  var analyser = null;
  var audioOn = false;
  var userStopped = false;
  var audioReady = false;
  var initPromise = null;

  function isAudioThreadDriving() {
    return !!(audioOn && audioReady && AC && AC.state === "running");
  }

  function buildWorkletBlobUrl() {
    var kernelSrc = window.createPhysicsKernel.toString();
    var src = [
      "const __kernel = (" + kernelSrc + ")();",
      "class MotorPhysicsWorklet extends AudioWorkletProcessor {",
      "  constructor(options) {",
      "    super();",
      "    const init = (options && options.processorOptions) || {};",
      "    this.profile = init.profile;",
      "    this.engine = new __kernel.MotorPhysicsEngine(sampleRate, init.profile);",
      "    if (init.overrides) this.engine.updateOverrides(init.overrides);",
      "    const v0 = init.vehicle || {};",
      "    this.vehicle = { v: v0.v || 0, acc: v0.acc || 0, torque: v0.torque || 0, regime: v0.regime || '停止' };",
      "    const d0 = init.driveInput || {};",
      "    this.driveInput = { mode: d0.mode || 'notch', target: d0.target || 0, notchIdx: d0.notchIdx != null ? d0.notchIdx : 8, timeScale: d0.timeScale || 1 };",
      "    this.frameCount = 0;",
      "    this.port.onmessage = (e) => {",
      "      const d = e.data;",
      "      if (!d) return;",
      "      if (d.type === 'ctrl') {",
      "        this.vehicle.v = d.v;",
      "        this.vehicle.torque = d.tq;",
      "        this.vehicle.acc = d.acc;",
      "        if (d.regime) this.vehicle.regime = d.regime;",
      "        this.engine.setControl(d.v, d.tq, d.acc, !!d.snap);",
      "      } else if (d.type === 'input') {",
      "        this.driveInput.mode = d.mode;",
      "        this.driveInput.target = d.target;",
      "        this.driveInput.notchIdx = d.notchIdx;",
      "        this.driveInput.timeScale = d.timeScale;",
      "      } else if (d.type === 'ov') {",
      "        this.engine.updateOverrides(d.patch);",
      "      } else if (d.type === 'profile') {",
      "        this.profile = d.profile;",
      "        this.engine.setProfile(d.profile);",
      "        if (d.overrides) this.engine.updateOverrides(d.overrides);",
      "      }",
      "    };",
      "  }",
      "  process(inputs, outputs) {",
      "    const out = outputs[0];",
      "    if (!out || !out[0]) return true;",
      "    const dtReal = out[0].length / sampleRate;",
      "    __kernel.stepVehicleDynamics(this.profile, this.vehicle, this.driveInput, dtReal);",
      "    this.engine.setControl(this.vehicle.v, this.vehicle.torque, this.vehicle.acc, false);",
      "    this.engine.renderBlock(out[0], out[1] || null);",
      "    this.frameCount++;",
      "    if ((this.frameCount & 7) === 0) {",
      "      const tel = this.engine.getTelemetry();",
      "      tel.vehicle = { v: this.vehicle.v, acc: this.vehicle.acc, torque: this.vehicle.torque, regime: this.vehicle.regime };",
      "      this.port.postMessage({ type: 'tel', tel });",
      "    }",
      "    return true;",
      "  }",
      "}",
      "registerProcessor('motor-physics-worklet', MotorPhysicsWorklet);"
    ].join("\n");
    return URL.createObjectURL(new Blob([src], { type: "application/javascript" }));
  }

  /**
   * ユーザー操作イベント内で同期的にAudioContextを生成・アンロックする。
   */
  function ensureContextSync() {
    if (!AC) {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      AC = new Ctx({ latencyHint: "playback" });
      analyser = AC.createAnalyser();
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0.52;
      analyser.connect(AC.destination);
    }
    if (AC.state !== "running") {
      try { AC.resume(); } catch (_) {}
      try {
        var b = AC.createBuffer(1, 1, AC.sampleRate);
        var s = AC.createBufferSource();
        s.buffer = b;
        s.connect(AC.destination);
        s.start(0);
      } catch (_) {}
    }
  }

  function setupFallbackSync() {
    if (fallbackNode) return;
    fallbackEngine = new window.PhysicsKernel.MotorPhysicsEngine(AC.sampleRate, S.profile);
    fallbackEngine.updateOverrides(S.overrides);
    fallbackVehicle = { v: S.v, acc: S.acc, torque: S.torque, regime: S.regime };
    fallbackInput = { mode: S.mode, target: S.target, notchIdx: S.notch, timeScale: S.timeScale };
    fallbackNode = AC.createScriptProcessor(4096, 1, 2);
    fallbackNode.onaudioprocess = function (ev) {
      var L = ev.outputBuffer.getChannelData(0);
      var R = ev.outputBuffer.getChannelData(1);
      var dtReal = L.length / AC.sampleRate;
      window.PhysicsKernel.stepVehicleDynamics(S.profile, fallbackVehicle, fallbackInput, dtReal);
      fallbackEngine.setControl(fallbackVehicle.v, fallbackVehicle.torque, fallbackVehicle.acc, false);
      fallbackEngine.renderBlock(L, R);
      var tel = fallbackEngine.getTelemetry();
      tel.vehicle = {
        v: fallbackVehicle.v,
        acc: fallbackVehicle.acc,
        torque: fallbackVehicle.torque,
        regime: fallbackVehicle.regime
      };
      telemetry = tel;
    };
    var silentGain = AC.createGain();
    silentGain.gain.value = 0;
    fallbackDriver = AC.createOscillator();
    fallbackDriver.frequency.value = 1;
    fallbackDriver.connect(silentGain);
    silentGain.connect(fallbackNode);
    fallbackNode.connect(analyser);
    fallbackDriver.start(0);

    audioReady = true;
    pushDriveInput();
    pushControl(false);
  }

  async function initAudioGraph() {
    if (audioReady) return;
    if (initPromise) return initPromise;

    ensureContextSync();

    if (AC.audioWorklet) {
      initPromise = (async function () {
        try {
          var url = buildWorkletBlobUrl();
          await AC.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
          workletNode = new AudioWorkletNode(AC, "motor-physics-worklet", {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2],
            processorOptions: {
              profile: S.profile,
              overrides: S.overrides,
              vehicle: { v: S.v, acc: S.acc, torque: S.torque, regime: S.regime },
              driveInput: { mode: S.mode, target: S.target, notchIdx: S.notch, timeScale: S.timeScale }
            }
          });
          workletNode.port.onmessage = function (e) {
            if (e.data && e.data.type === "tel") telemetry = e.data.tel;
          };
          workletNode.connect(analyser);
          audioReady = true;
          pushDriveInput();
          pushControl(false);
          return;
        } catch (err) {
          console.warn("AudioWorklet fallback:", err);
          setupFallbackSync();
        }
      })();
      return initPromise;
    }

    setupFallbackSync();
  }

  function pushDriveInput() {
    if (!audioReady) return;
    if (workletNode) {
      workletNode.port.postMessage({
        type: "input",
        mode: S.mode,
        target: S.target,
        notchIdx: S.notch,
        timeScale: S.timeScale
      });
    } else if (fallbackInput) {
      fallbackInput.mode = S.mode;
      fallbackInput.target = S.target;
      fallbackInput.notchIdx = S.notch;
      fallbackInput.timeScale = S.timeScale;
    }
  }

  function pushControl(snapSpeed) {
    if (!audioReady) return;
    if (workletNode) {
      workletNode.port.postMessage({
        type: "ctrl",
        v: S.v,
        tq: S.torque,
        acc: S.acc,
        regime: S.regime,
        snap: !!snapSpeed
      });
    } else if (fallbackEngine) {
      if (fallbackVehicle) {
        fallbackVehicle.v = S.v;
        fallbackVehicle.torque = S.torque;
        fallbackVehicle.acc = S.acc;
        fallbackVehicle.regime = S.regime;
      }
      fallbackEngine.setControl(S.v, S.torque, S.acc, !!snapSpeed);
    }
  }

  function pushOverrides(patch) {
    for (var k in patch) {
      if (Object.prototype.hasOwnProperty.call(patch, k)) S.overrides[k] = patch[k];
    }
    if (!audioReady) return;
    if (workletNode) workletNode.port.postMessage({ type: "ov", patch: patch });
    else if (fallbackEngine) fallbackEngine.updateOverrides(patch);
  }

  function pushProfile() {
    if (!audioReady) return;
    if (workletNode) {
      workletNode.port.postMessage({ type: "profile", profile: S.profile, overrides: S.overrides });
    } else if (fallbackEngine) {
      fallbackEngine.setProfile(S.profile);
      fallbackEngine.updateOverrides(S.overrides);
    }
  }

  function setAudioUI() {
    $("audioState").textContent = audioOn ? "再生中" : "停止";
    $("audioChip").className = "md-status-chip" + (audioOn ? " on" : "");
    $("menuAudioLabel").textContent = audioOn ? "音声停止" : "音声開始";
    $("menuAudioIcon").innerHTML = audioOn ? ICON_VOLUME_OFF : ICON_VOLUME_ON;
  }

  function startAudio() {
    audioOn = true;
    userStopped = false;
    setAudioUI();
    ensureContextSync();
    initAudioGraph();
    pushDriveInput();
    pushControl(false);
  }

  function stopAudio() {
    audioOn = false;
    userStopped = true;
    if (AC && AC.state === "running") {
      AC.suspend().catch(function () {});
    }
    setAudioUI();
  }

  function maybeAutoStart() {
    if (!userStopped) {
      if (!audioOn) startAudio();
      else ensureContextSync();
    }
  }

  /* ---------- ハンバーガーメニュー & モーダル ---------- */
  var menuBtn = $("menuBtn");
  var appMenu = $("appMenu");

  function setMenuOpen(open) {
    appMenu.classList.toggle("open", open);
    menuBtn.setAttribute("aria-expanded", String(open));
  }

  menuBtn.addEventListener("click", function (e) {
    e.stopPropagation();
    setMenuOpen(!appMenu.classList.contains("open"));
  });

  document.addEventListener("click", function (e) {
    if (appMenu.classList.contains("open") && !appMenu.contains(e.target) && e.target !== menuBtn) {
      setMenuOpen(false);
    }
  });

  $("menuAudioToggle").addEventListener("click", function () {
    setMenuOpen(false);
    if (audioOn) stopAudio(); else startAudio();
  });

  function openModal(id) {
    var modal = $(id);
    if (!modal) return;
    modal.hidden = false;
    document.body.classList.add("modal-open");
  }

  function closeModal(id) {
    var modal = $(id);
    if (!modal) return;
    modal.hidden = true;
    if ($("settingsModal").hidden && $("jsonModal").hidden && $("speedScaleModal").hidden) {
      document.body.classList.remove("modal-open");
    }
  }

  $("menuOpenSettings").addEventListener("click", function () {
    setMenuOpen(false);
    openModal("settingsModal");
  });

  $("menuOpenJson").addEventListener("click", function () {
    setMenuOpen(false);
    openModal("jsonModal");
  });

  var menuOpenRide = $("menuOpenRide");
  if (menuOpenRide) {
    menuOpenRide.addEventListener("click", function () {
      setMenuOpen(false);
    });
  }

  /* ---------- PWA インストール誘導 ---------- */
  var deferredInstallPrompt = null;
  var menuInstallApp = $("menuInstallApp");
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (menuInstallApp) menuInstallApp.hidden = false;
  });
  window.addEventListener("appinstalled", function () {
    deferredInstallPrompt = null;
    if (menuInstallApp) menuInstallApp.hidden = true;
  });
  if (menuInstallApp) {
    menuInstallApp.addEventListener("click", function () {
      setMenuOpen(false);
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      deferredInstallPrompt.userChoice.catch(function () {}).then(function () {
        deferredInstallPrompt = null;
        menuInstallApp.hidden = true;
      });
    });
  }

  document.querySelectorAll("[data-close-modal]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      closeModal(btn.getAttribute("data-close-modal"));
    });
  });

  ["settingsModal", "jsonModal", "speedScaleModal"].forEach(function (id) {
    var backdrop = $(id);
    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) closeModal(id);
    });
  });

  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (appMenu.classList.contains("open")) {
      setMenuOpen(false);
      menuBtn.focus();
      return;
    }
    if (!$("settingsModal").hidden) closeModal("settingsModal");
    if (!$("jsonModal").hidden) closeModal("jsonModal");
    if (!$("speedScaleModal").hidden) closeModal("speedScaleModal");
  });

  /* ---------- アコーディオン (スペクトログラム・物理波形) ---------- */
  function bindAccordion(btnId, panelId, stateKey) {
    var btn = $(btnId);
    var panel = $(panelId);
    btn.addEventListener("click", function () {
      var next = btn.getAttribute("aria-expanded") !== "true";
      btn.setAttribute("aria-expanded", String(next));
      panel.hidden = !next;
      S[stateKey] = next;
    });
  }
  bindAccordion("accSpecBtn", "accSpecPanel", "specOpen");
  bindAccordion("accScopeBtn", "accScopePanel", "scopeOpen");

  /* ---------- 第1層 車両縦方向力学 ---------- */
  function stepVehicle(dtReal) {
    if (isAudioThreadDriving()) {
      if (telemetry && telemetry.vehicle) {
        S.v = telemetry.vehicle.v;
        S.acc = telemetry.vehicle.acc;
        S.torque = telemetry.vehicle.torque;
        S.regime = telemetry.vehicle.regime;
      }
      return;
    }

    window.PhysicsKernel.stepVehicleDynamics(S.profile, S, {
      mode: S.mode,
      target: S.target,
      notchIdx: S.notch,
      timeScale: S.timeScale,
      holdLoad: false
    }, dtReal);

    pushControl(false);
  }

  /* ---------- 共通SVGジオメトリ ---------- */
  var SVGNS = "http://www.w3.org/2000/svg";
  function polar(cx, cy, r, deg) {
    var a = (deg - 90) * Math.PI / 180;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  }
  function arcPath(r, fromDeg, toDeg) {
    var p1 = polar(140, 140, r, fromDeg);
    var p2 = polar(140, 140, r, toDeg);
    var large = Math.abs(toDeg - fromDeg) > 180 ? 1 : 0;
    return "M" + p1[0].toFixed(1) + " " + p1[1].toFixed(1) +
           " A" + r + " " + r + " 0 " + large + " 1 " + p2[0].toFixed(1) + " " + p2[1].toFixed(1);
  }

  /* ---------- 現在の速度タブ: スピードメーターSVG + GPS連動 ---------- */
  var gpsTicksG = $("gpsTicks");

  function speedToDeg(v) {
    return -135 + 270 * clamp(v / maxV(), 0, 1);
  }

  function buildGpsGauge() {
    while (gpsTicksG.firstChild) gpsTicksG.removeChild(gpsTicksG.firstChild);
    var mv = maxV();
    for (var v = 0; v <= mv; v += 10) {
      var deg = speedToDeg(v);
      var major = (v % 20 === 0 || v === mv);
      var p1 = polar(140, 140, major ? 105 : 111, deg);
      var p2 = polar(140, 140, 118, deg);
      var line = document.createElementNS(SVGNS, "line");
      line.setAttribute("x1", p1[0]); line.setAttribute("y1", p1[1]);
      line.setAttribute("x2", p2[0]); line.setAttribute("y2", p2[1]);
      line.setAttribute("stroke", "var(--md-sys-color-on-surface-variant)");
      line.setAttribute("stroke-width", major ? 2 : 1.1);
      gpsTicksG.appendChild(line);

      if (major) {
        var pt = polar(140, 140, 130, deg);
        var t = document.createElementNS(SVGNS, "text");
        t.setAttribute("x", pt[0]); t.setAttribute("y", pt[1]);
        t.setAttribute("text-anchor", "middle");
        t.setAttribute("dominant-baseline", "middle");
        t.setAttribute("font-size", "10.5");
        t.setAttribute("fill", "var(--md-sys-color-on-surface-variant)");
        t.textContent = String(v);
        gpsTicksG.appendChild(t);
      }
    }

    $("gpsArcTrack").setAttribute("d", arcPath(96, -135, 135));
    $("gpsArcTrack").setAttribute("stroke", "var(--md-sys-color-surface-container-highest)");
    $("gpsArcValue").setAttribute("stroke", "var(--brand-accent)");
    $("gpsFace").setAttribute("fill", "var(--md-sys-color-surface-container)");
    $("gpsFace").setAttribute("stroke", "var(--md-sys-color-outline-variant)");
    $("gpsNeedleLine").setAttribute("stroke", "var(--md-sys-color-primary)");
    $("gpsNeedleTip").setAttribute("fill", "var(--md-sys-color-primary)");
    $("gpsTargetDot").setAttribute("fill", "var(--brand-alert)");
  }

  function formatScale(val) {
    return String(Math.round(val * 100) / 100);
  }

  function renderGpsGauge() {
    var deg = speedToDeg(S.v);
    $("gpsNeedle").setAttribute("transform", "rotate(" + deg + " 140 140)");
    var arc = $("gpsArcValue");
    if (S.v < 0.2) arc.setAttribute("d", "");
    else arc.setAttribute("d", arcPath(96, -135, deg));

    $("gpsGaugeSpeed").textContent = S.v.toFixed(1);

    var mark = $("gpsTargetMark");
    var scaleSuffix = S.speedScale !== 1 ? " ×" + formatScale(S.speedScale) : "";
    if (S.gpsMeasuredKmh !== null) {
      var tDeg = speedToDeg(S.target);
      mark.setAttribute("visibility", "visible");
      mark.setAttribute("transform", "rotate(" + tDeg + " 140 140)");
      $("gpsTargetReadout").textContent = "GPS " + S.gpsMeasuredKmh.toFixed(1) + (scaleSuffix || " km/h");
    } else {
      mark.setAttribute("visibility", "hidden");
      $("gpsTargetReadout").textContent = "GPS --" + (scaleSuffix || " km/h");
    }
  }

  $("gpsScaleBtn").addEventListener("click", function () {
    var input = $("speedScaleInput");
    input.value = formatScale(S.speedScale);
    openModal("speedScaleModal");
    input.focus();
    input.select();
  });

  function applySpeedScale() {
    var input = $("speedScaleInput");
    var parsed = parseFloat(input.value);
    if (!isFinite(parsed) || parsed <= 0) parsed = 1;
    S.speedScale = clamp(parsed, 0.1, 100);
    input.value = formatScale(S.speedScale);
    if (S.mode === "gps" && S.gpsMeasuredKmh !== null) {
      S.target = clamp(S.gpsMeasuredKmh * S.speedScale, 0, maxV());
    }
    pushDriveInput();
    renderGpsGauge();
    closeModal("speedScaleModal");
  }

  $("speedScaleApply").addEventListener("click", applySpeedScale);
  $("speedScaleInput").addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      applySpeedScale();
    }
  });

  var GPS_STATUS_MAP = {
    idle: { text: "待機", err: false },
    acquiring: { text: "測位中", err: false },
    tracking: { text: "計測中", err: false },
    lost: { text: "信号維持", err: false },
    denied: { text: "権限拒否", err: true },
    insecure: { text: "HTTPS必須", err: true },
    unsupported: { text: "非対応", err: true }
  };

  var gps = window.createGpsSpeedometer({
    onSpeed: function (kmh) {
      S.gpsMeasuredKmh = kmh;
      if (S.mode === "gps") {
        S.target = clamp(kmh * S.speedScale, 0, maxV());
        pushDriveInput();
      }
    },
    onStateChange: function (st) {
      var info = GPS_STATUS_MAP[st.status] || { text: st.status, err: false };
      var statusEl = $("gpsStatusVal");
      statusEl.textContent = info.text;
      statusEl.className = "meta-v" + (info.err ? " err" : "");

      $("gpsAccVal").textContent = st.accuracyM != null ? "±" + Math.round(st.accuracyM) + " m" : "--";
      $("gpsWakeVal").textContent = st.wakeLock ? "ON" : "OFF";

      var btn = $("gpsToggleBtn");
      btn.className = "md-btn md-btn-block md-state " + (st.active ? "md-btn-tonal" : "md-btn-filled");
      $("gpsToggleLabel").textContent = st.active ? "計測停止" : "計測開始";
      $("gpsToggleIcon").innerHTML = st.active ? ICON_GPS_OFF : ICON_GPS_ON;
    }
  });

  $("gpsToggleBtn").addEventListener("click", function () {
    if (gps.isActive()) {
      gps.stop("idle");
      S.gpsMeasuredKmh = null;
      S.target = 0;
      pushDriveInput();
    } else {
      maybeAutoStart();
      gps.start();
    }
  });

  /* ---------- ノッチタブ: 14段マスコンロータリー + 瞬間速度直接指定 ---------- */
  var knob = $("knob");
  var ticksG = $("ticks");

  var NOTCH_MIN_DEG = -130;
  var NOTCH_MAX_DEG = 130;
  var NOTCH_SPAN_DEG = NOTCH_MAX_DEG - NOTCH_MIN_DEG;
  var KNOB_CENTER_DEAD_PX = 14;
  var KNOB_DEAD_GAP_DEG = 155;

  function notchDeg(i) {
    return NOTCH_MIN_DEG + (NOTCH_SPAN_DEG / (NOTCHES.length - 1)) * i;
  }

  function setNotchByDeg(deg) {
    var clamped = clamp(deg, NOTCH_MIN_DEG, NOTCH_MAX_DEG);
    setNotch(((clamped - NOTCH_MIN_DEG) / NOTCH_SPAN_DEG) * (NOTCHES.length - 1));
  }

  function buildNotchTicks() {
    while (ticksG.firstChild) ticksG.removeChild(ticksG.firstChild);
    NOTCHES.forEach(function (n, i) {
      var deg = notchDeg(i);
      var showLabel = (i === 0 || i === 3 || i === 5 || i === 7 || i === 8 || i >= 9);
      var major = (i === 0 || i === 8 || i === 13);
      var p1 = polar(140, 140, major ? 106 : 112, deg);
      var p2 = polar(140, 140, 118, deg);
      var line = document.createElementNS(SVGNS, "line");
      line.setAttribute("x1", p1[0]); line.setAttribute("y1", p1[1]);
      line.setAttribute("x2", p2[0]); line.setAttribute("y2", p2[1]);
      line.setAttribute("stroke", "var(--md-sys-color-on-surface-variant)");
      line.setAttribute("stroke-width", major ? 2.2 : 1.1);
      ticksG.appendChild(line);
      if (showLabel) {
        var pt = polar(140, 140, 131, deg);
        var t = document.createElementNS(SVGNS, "text");
        t.setAttribute("x", pt[0]); t.setAttribute("y", pt[1]);
        t.setAttribute("text-anchor", "middle");
        t.setAttribute("dominant-baseline", "middle");
        t.setAttribute("font-size", "10.5");
        t.setAttribute("fill", "var(--md-sys-color-on-surface-variant)");
        t.textContent = n.id;
        ticksG.appendChild(t);
      }
    });
    $("arcTrack").setAttribute("d", arcPath(98, -130, 130));
    $("arcTrack").setAttribute("stroke", "var(--md-sys-color-surface-container-highest)");
    $("arcValue").setAttribute("stroke", "var(--brand-accent)");
    $("knobFace").setAttribute("fill", "var(--md-sys-color-surface-container)");
    $("knobFace").setAttribute("stroke", "var(--md-sys-color-outline-variant)");
    $("pointerLine").setAttribute("stroke", "var(--md-sys-color-primary)");
    $("pointerDot").setAttribute("fill", "var(--md-sys-color-primary)");
  }

  function renderKnob() {
    var deg = notchDeg(S.notch);
    $("pointer").setAttribute("transform", "rotate(" + deg + " 140 140)");
    var from = notchDeg(NOTCH_N);
    var arc = $("arcValue");
    if (Math.abs(deg - from) < 0.5) arc.setAttribute("d", "");
    else if (deg > from) arc.setAttribute("d", arcPath(98, from, deg));
    else arc.setAttribute("d", arcPath(98, deg, from));

    var cur = NOTCHES[S.notch];
    $("knobBig").textContent = cur.id;
    $("knobUnit").textContent = cur.label;
    var sl = $("targetSlider");
    sl.value = S.notch;
    $("targetOut").textContent = cur.id;
    knob.setAttribute("aria-valuenow", S.notch);
    knob.setAttribute("aria-valuetext", cur.id + " " + cur.label);
  }

  function setNotch(i) {
    S.notch = clamp(Math.round(i), 0, NOTCHES.length - 1);
    pushDriveInput();
    renderKnob();
  }

  var drag = null;
  function knobPointerInfo(e) {
    var rect = knob.getBoundingClientRect();
    var radius = Math.min(rect.width, rect.height) * 0.5;
    var dx = e.clientX - (rect.left + rect.width * 0.5);
    var dy = e.clientY - (rect.top + rect.height * 0.5);
    var dist = Math.hypot(dx, dy);
    return {
      dist: dist,
      radius: radius,
      // 真上を0°、右回りを正(-180°〜+180°)とする。中心付近は角度が不安定なため除外する
      deg: dist >= KNOB_CENTER_DEAD_PX ? Math.atan2(dx, -dy) * 180 / Math.PI : null
    };
  }

  knob.addEventListener("pointerdown", function (e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    var info = knobPointerInfo(e);
    if (info.dist > info.radius) return;
    maybeAutoStart();
    knob.classList.add("dragging");
    knob.setPointerCapture(e.pointerId);
    e.preventDefault();

    if (info.deg !== null && Math.abs(info.deg) <= KNOB_DEAD_GAP_DEG) {
      setNotchByDeg(info.deg);
      drag = { pointerId: e.pointerId, prevDeg: info.deg, angle: info.deg };
    } else {
      // 中心付近または下側の空き領域を掴んだ場合は急変させず現在位置から回せるようにする
      drag = { pointerId: e.pointerId, prevDeg: info.deg, angle: notchDeg(S.notch) };
    }
  });
  knob.addEventListener("pointermove", function (e) {
    if (!drag || drag.pointerId !== e.pointerId) return;
    var info = knobPointerInfo(e);
    if (info.deg === null) return;

    if (drag.prevDeg === null) {
      drag.prevDeg = info.deg;
      if (Math.abs(info.deg) <= KNOB_DEAD_GAP_DEG) {
        drag.angle = info.deg;
        setNotchByDeg(drag.angle);
      }
      return;
    }

    var delta = info.deg - drag.prevDeg;
    if (delta > 180) delta -= 360;
    else if (delta < -180) delta += 360;
    drag.prevDeg = info.deg;
    drag.angle = clamp(drag.angle + delta, -260, 260);
    setNotchByDeg(drag.angle);
  });
  function endDrag(e) {
    if (!drag) return;
    if (e && e.pointerId !== undefined && drag.pointerId !== e.pointerId) return;
    drag = null;
    knob.classList.remove("dragging");
  }
  knob.addEventListener("pointerup", endDrag);
  knob.addEventListener("pointercancel", endDrag);
  knob.addEventListener("lostpointercapture", endDrag);
  knob.addEventListener("wheel", function (e) {
    e.preventDefault();
    maybeAutoStart();
    setNotch(S.notch + (e.deltaY < 0 ? 1 : -1));
  }, { passive: false });
  knob.addEventListener("keydown", function (e) {
    var handled = true;
    if (e.key === "ArrowUp" || e.key === "ArrowRight") setNotch(S.notch + 1);
    else if (e.key === "ArrowDown" || e.key === "ArrowLeft") setNotch(S.notch - 1);
    else if (e.key === "Home") setNotch(0);
    else if (e.key === "End") setNotch(NOTCHES.length - 1);
    else handled = false;
    if (handled) { e.preventDefault(); maybeAutoStart(); }
  });
  $("targetSlider").addEventListener("input", function (e) {
    maybeAutoStart();
    setNotch(parseFloat(e.target.value));
  });

  /* 速度直接指定テキストボックス: 適用を押した瞬間に加減速なしで瞬間ジャンプ */
  function applyInstantSpeed() {
    var input = $("directSpeedInput");
    var parsed = parseFloat(input.value);
    if (!isFinite(parsed)) parsed = 0;
    var clamped = clamp(parsed, 0, maxV());
    input.value = String(Math.round(clamped * 10) / 10);
    maybeAutoStart();
    S.v = clamped;
    S.acc = 0;
    pushControl(true);
  }

  $("directSpeedApply").addEventListener("click", applyInstantSpeed);
  $("directSpeedInput").addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      applyInstantSpeed();
    }
  });

  document.querySelectorAll("[data-scale]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      S.timeScale = parseFloat(btn.getAttribute("data-scale"));
      pushDriveInput();
      document.querySelectorAll("[data-scale]").forEach(function (b) {
        b.setAttribute("aria-pressed", String(b === btn));
      });
    });
  });

  /* ---------- タブ切替 (現在の速度 / ノッチ) ---------- */
  function setMode(m) {
    if (S.mode === m) return;
    S.mode = m;
    var isGps = (m === "gps");

    if (!isGps && gps.isActive()) {
      gps.stop("idle");
      S.gpsMeasuredKmh = null;
    }
    if (isGps) {
      S.target = S.v < 0.2 ? 0 : S.v;
    } else {
      S.notch = NOTCH_N;
      $("directSpeedInput").value = String(Math.round(S.v));
      renderKnob();
    }

    $("tabGps").setAttribute("aria-selected", String(isGps));
    $("tabNotch").setAttribute("aria-selected", String(!isGps));
    $("panelGps").hidden = !isGps;
    $("panelNotch").hidden = isGps;
    pushDriveInput();
  }

  $("tabGps").addEventListener("click", function () { setMode("gps"); });
  $("tabNotch").addEventListener("click", function () { setMode("notch"); });

  /* ---------- 物理パラメータ・プロファイル適用 ---------- */
  function syncSlidersFromOverrides() {
    var o = S.overrides;
    $("slVol").value = o.masterGain; $("outVol").textContent = o.masterGain.toFixed(2);
    $("slFc").value = o.carrierBaseHz; $("outFc").textContent = Math.round(o.carrierBaseHz) + " Hz";
    $("slBottom").value = o.crashBottomHz; $("outBottom").textContent = Math.round(o.crashBottomHz) + " Hz";
    $("slR0").value = o.r0Gain; $("outR0").textContent = o.r0Gain.toFixed(2);
    $("slR4").value = o.r4Gain; $("outR4").textContent = o.r4Gain.toFixed(2);
    $("slSat").value = o.saturation; $("outSat").textContent = o.saturation.toFixed(2);
    $("slSlot").value = o.slotDepth; $("outSlot").textContent = o.slotDepth.toFixed(3);
    $("slGear").value = o.gearGain; $("outGear").textContent = o.gearGain.toFixed(2);
    $("slFan").value = o.fanGain; $("outFan").textContent = o.fanGain.toFixed(2);
    $("slSiv").value = o.sivGain; $("outSiv").textContent = o.sivGain.toFixed(2);
    $("slRand").value = o.randomCarrierHz; $("outRand").textContent = Math.round(o.randomCarrierHz) + " Hz";

    document.querySelectorAll("[data-mod]").forEach(function (b) {
      b.setAttribute("aria-pressed", String(b.getAttribute("data-mod") === o.modulationScheme));
    });
    document.querySelectorAll("[data-listen]").forEach(function (b) {
      b.setAttribute("aria-pressed", String(b.getAttribute("data-listen") === o.listeningMode));
    });
  }

  function compactTitle(meta) {
    if (!meta || !meta.name) return "E231系1000番台";
    var idx = meta.name.indexOf(" (");
    var base = idx > 0 ? meta.name.slice(0, idx) : meta.name;
    return base.replace(/初期車$/, "");
  }

  function applyProfileObject(prof) {
    S.profile = prof;
    var inv = prof.inverter || {};
    var def = prof.defaults || {};
    S.overrides.masterGain = def.masterGain != null ? def.masterGain : S.overrides.masterGain;
    S.overrides.carrierBaseHz = def.carrierBaseHz != null ? def.carrierBaseHz : (inv.async_carrier_hz || 1050);
    S.overrides.crashBottomHz = def.crashBottomHz != null ? def.crashBottomHz : (inv.crash ? inv.crash.bottom_fc_hz : 670);
    S.overrides.modulationScheme = def.modulationScheme || S.overrides.modulationScheme;
    S.overrides.listeningMode = def.listeningMode || S.overrides.listeningMode;
    S.overrides.r0Gain = def.r0Gain != null ? def.r0Gain : S.overrides.r0Gain;
    S.overrides.r4Gain = def.r4Gain != null ? def.r4Gain : S.overrides.r4Gain;
    S.overrides.saturation = def.saturation != null ? def.saturation : S.overrides.saturation;
    S.overrides.slotDepth = def.slotDepth != null ? def.slotDepth : S.overrides.slotDepth;
    S.overrides.gearGain = def.gearGain != null ? def.gearGain : S.overrides.gearGain;
    S.overrides.fanGain = def.fanGain != null ? def.fanGain : S.overrides.fanGain;
    S.overrides.railGain = def.railGain != null ? def.railGain : S.overrides.railGain;
    S.overrides.coastMotorGain = def.coastMotorGain != null ? def.coastMotorGain : S.overrides.coastMotorGain;
    S.overrides.sivGain = def.sivGain != null ? def.sivGain : S.overrides.sivGain;
    S.overrides.randomCarrierHz = def.randomCarrierHz != null ? def.randomCarrierHz : (inv.random_width_hz || 3);
    S.overrides.stereoWidth = def.stereoWidth != null ? def.stereoWidth : S.overrides.stereoWidth;

    $("vehicleTitle").textContent = compactTitle(prof.meta);
    $("jsonArea").value = JSON.stringify(prof, null, 2);
    $("directSpeedInput").max = String(maxV());
    syncSlidersFromOverrides();
    S.target = clamp(S.target, 0, maxV());
    S.v = clamp(S.v, 0, maxV());
    buildGpsGauge();
    buildNotchTicks();
    renderKnob();
    renderGpsGauge();
    pushProfile();
    pushDriveInput();
    pushControl(false);
  }

  function bindToggle(id, muteKey) {
    var el = $(id);
    el.addEventListener("click", function () {
      var next = el.getAttribute("aria-pressed") !== "true";
      el.setAttribute("aria-pressed", String(next));
      var patch = {};
      patch[muteKey] = !next;
      pushOverrides(patch);
    });
  }
  bindToggle("soloR0", "muteR0");
  bindToggle("soloR4", "muteR4");
  bindToggle("soloSlot", "muteSlot");
  bindToggle("soloGear", "muteGear");
  bindToggle("soloFan", "muteFan");
  bindToggle("soloSiv", "muteSiv");

  document.querySelectorAll("[data-mod]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var val = btn.getAttribute("data-mod");
      document.querySelectorAll("[data-mod]").forEach(function (b) {
        b.setAttribute("aria-pressed", String(b === btn));
      });
      pushOverrides({ modulationScheme: val });
    });
  });
  document.querySelectorAll("[data-listen]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var val = btn.getAttribute("data-listen");
      document.querySelectorAll("[data-listen]").forEach(function (b) {
        b.setAttribute("aria-pressed", String(b === btn));
      });
      pushOverrides({ listeningMode: val });
    });
  });

  $("toggleMarkers").addEventListener("click", function () {
    S.showMarkers = !S.showMarkers;
    $("toggleMarkers").setAttribute("aria-pressed", String(S.showMarkers));
  });

  function bindRange(id, outId, fmt, fn) {
    var el = $(id);
    el.addEventListener("input", function () {
      var v = parseFloat(el.value);
      $(outId).textContent = fmt(v);
      fn(v);
    });
  }
  bindRange("slVol", "outVol", function (v) { return v.toFixed(2); }, function (v) { pushOverrides({ masterGain: v }); });
  bindRange("slFc", "outFc", function (v) { return Math.round(v) + " Hz"; }, function (v) { pushOverrides({ carrierBaseHz: v }); });
  bindRange("slBottom", "outBottom", function (v) { return Math.round(v) + " Hz"; }, function (v) { pushOverrides({ crashBottomHz: v }); });
  bindRange("slR0", "outR0", function (v) { return v.toFixed(2); }, function (v) { pushOverrides({ r0Gain: v }); });
  bindRange("slR4", "outR4", function (v) { return v.toFixed(2); }, function (v) { pushOverrides({ r4Gain: v }); });
  bindRange("slSat", "outSat", function (v) { return v.toFixed(2); }, function (v) { pushOverrides({ saturation: v }); });
  bindRange("slSlot", "outSlot", function (v) { return v.toFixed(3); }, function (v) { pushOverrides({ slotDepth: v }); });
  bindRange("slGear", "outGear", function (v) { return v.toFixed(2); }, function (v) { pushOverrides({ gearGain: v }); });
  bindRange("slFan", "outFan", function (v) { return v.toFixed(2); }, function (v) { pushOverrides({ fanGain: v }); });
  bindRange("slSiv", "outSiv", function (v) { return v.toFixed(2); }, function (v) { pushOverrides({ sivGain: v }); });
  bindRange("slRand", "outRand", function (v) { return Math.round(v) + " Hz"; }, function (v) { pushOverrides({ randomCarrierHz: v }); });

  /* ---------- JSON ホットリロード ---------- */
  function validateProfile(p) {
    if (!p || typeof p !== "object") return "オブジェクトではありません";
    if (!p.meta || typeof p.meta.name !== "string") return "meta.name が必要です";
    if (!p.mechanics || !(p.mechanics.gear_ratio > 0) || !(p.mechanics.wheel_diameter_mm > 0)) {
      return "mechanics の正数値が必要です";
    }
    if (!p.inverter || !(p.inverter.sync_start_f1_hz > 0)) return "inverter.sync_start_f1_hz が必要です";
    if (!p.modal || !Array.isArray(p.modal.breathing_r0)) return "modal.breathing_r0 配列が必要です";
    return null;
  }

  $("jsonApply").addEventListener("click", function () {
    var msg = $("jsonMsg");
    var parsed;
    try {
      parsed = JSON.parse($("jsonArea").value);
    } catch (err) {
      msg.textContent = "JSON構文エラー: " + err.message;
      msg.className = "md-msg err";
      return;
    }
    var verr = validateProfile(parsed);
    if (verr) {
      msg.textContent = "検証エラー: " + verr;
      msg.className = "md-msg err";
      return;
    }
    applyProfileObject(parsed);
    msg.textContent = "適用済み";
    msg.className = "md-msg";
  });

  $("jsonReset").addEventListener("click", function () {
    applyProfileObject(window.cloneProfile());
    $("jsonMsg").textContent = "初期値へ復帰";
    $("jsonMsg").className = "md-msg";
  });

  /* ---------- スペクトログラム & オシロスコープ描画 ---------- */
  var specCanvas = $("specCanvas");
  var sctx = specCanvas.getContext("2d");
  sctx.fillStyle = "#150735";
  sctx.fillRect(0, 0, specCanvas.width, specCanvas.height);

  var scopeCanvas = $("scopeCanvas");
  var octx = scopeCanvas.getContext("2d");

  var palette = [];
  for (var pi = 0; pi < 256; pi++) {
    var t = pi / 255, r, g, b;
    if (t < 0.35) { var u = t / 0.35; r = 16 + 58 * u; g = 8 + 26 * u; b = 42 + 112 * u; }
    else if (t < 0.75) { var u2 = (t - 0.35) / 0.4; r = 74 + 109 * u2; g = 34 + 128 * u2; b = 154 + 84 * u2; }
    else { var u3 = (t - 0.75) / 0.25; r = 183 + 72 * u3; g = 162 + 93 * u3; b = 238 + 17 * u3; }
    palette.push("rgb(" + Math.round(r) + "," + Math.round(g) + "," + Math.round(b) + ")");
  }

  var freqData = null;
  var timeData = null;
  var F_MIN = 50;
  var F_MAX = 8000;
  var LOG_RATIO = Math.log(F_MAX / F_MIN);

  function freqToY(f, H) {
    if (f <= F_MIN) return H - 1;
    if (f >= F_MAX) return 0;
    return H * (1 - Math.log(f / F_MIN) / LOG_RATIO);
  }

  function updateLevelMeter() {
    if (!AC || !analyser || !audioOn) {
      $("levelFill").style.width = "0%";
      $("levelVal").textContent = "-∞ dBFS";
      return;
    }
    if (!timeData) {
      freqData = new Uint8Array(analyser.frequencyBinCount);
      timeData = new Float32Array(analyser.fftSize);
    }
    analyser.getFloatTimeDomainData(timeData);
    var peak = 0;
    for (var i = 0; i < timeData.length; i += 4) {
      var a = Math.abs(timeData[i]);
      if (a > peak) peak = a;
    }
    $("levelFill").style.width = Math.min(100, peak * 100) + "%";
    $("levelVal").textContent = peak > 0.0001 ? (20 * Math.log10(peak)).toFixed(1) + " dBFS" : "-∞ dBFS";
  }

  function drawSpectrogram() {
    if (!S.specOpen || !AC || !analyser || !audioOn) return;
    if (!freqData) {
      freqData = new Uint8Array(analyser.frequencyBinCount);
      timeData = new Float32Array(analyser.fftSize);
    }
    analyser.getByteFrequencyData(freqData);
    var W = specCanvas.width;
    var H = specCanvas.height;
    var shift = 2;
    sctx.drawImage(specCanvas, -shift, 0);
    var nyq = AC.sampleRate / 2;
    for (var y = 0; y < H; y++) {
      var frac = 1 - y / H;
      var freq = F_MIN * Math.exp(LOG_RATIO * frac);
      var bin = Math.min(freqData.length - 1, Math.round((freq / nyq) * freqData.length));
      sctx.fillStyle = palette[freqData[bin]];
      sctx.fillRect(W - shift, y, shift, 1);
    }

    if (S.showMarkers && telemetry.gateEnv > 0.05) {
      var f1 = telemetry.f1;
      var fc = telemetry.fc;
      var markers = [];
      if (telemetry.mode === "async") {
        markers.push({ f: 2 * fc, c: "#63e2c6", label: "2fc" });
        markers.push({ f: Math.max(0, fc - 3 * f1), c: "#ff85b3", label: "fc-3f1" });
      } else {
        markers.push({ f: 6 * f1, c: "#63e2c6", label: "6f1" });
        markers.push({ f: 12 * f1, c: "#ff85b3", label: "12f1" });
      }
      if (telemetry.fg > F_MIN) markers.push({ f: telemetry.fg, c: "#ffe082", label: "fg" });

      markers.forEach(function (m) {
        if (m.f >= F_MIN && m.f <= F_MAX) {
          sctx.fillStyle = m.c;
          sctx.fillRect(W - shift, Math.round(freqToY(m.f, H)) - 1, shift, 2);
        }
      });
      $("specLegend").innerHTML = markers.map(function (m) {
        return '<span style="color:' + m.c + '">' + m.label + " " + Math.round(m.f) + "Hz</span>";
      }).join("");
    } else {
      $("specLegend").textContent = "";
    }
  }

  function drawScope() {
    if (!S.scopeOpen) return;
    var W = scopeCanvas.width;
    var H = scopeCanvas.height;
    octx.fillStyle = "#0c061c";
    octx.fillRect(0, 0, W, H);

    octx.strokeStyle = "rgba(183,162,238,0.18)";
    octx.lineWidth = 1;
    octx.beginPath();
    octx.moveTo(0, H / 2);
    octx.lineTo(W, H / 2);
    octx.stroke();

    function plot(arr, color, scale, offsetRatio) {
      if (!arr || !arr.length) return;
      octx.strokeStyle = color;
      octx.lineWidth = 1.6;
      octx.beginPath();
      var mid = H * offsetRatio;
      var amp = H * 0.36 * scale;
      for (var i = 0; i < arr.length; i++) {
        var x = (i / (arr.length - 1)) * W;
        var y = clamp(mid - arr[i] * amp, 4, H - 4);
        if (i === 0) octx.moveTo(x, y);
        else octx.lineTo(x, y);
      }
      octx.stroke();
    }

    plot(telemetry.scopeV, "#b7a2ee", 1.15, 0.50);
    plot(telemetry.scopeB, "#63e2c6", 0.72, 0.50);
    plot(telemetry.scopeF, "#ff85b3", 2.40, 0.50);
  }

  function renderTelemetry() {
    $("speedBig").textContent = S.v.toFixed(1);
    var st = S.torque > 0.04
      ? (S.mode === "gps" && Math.abs(S.acc) < 0.08 && S.v > 0.3 ? "維持" : "力行")
      : (S.torque < -0.04 ? "回生" : (S.v > 0.3 ? "惰行" : "停止"));
    var pill = $("statePill");
    pill.textContent = st;
    pill.className = "md-status-chip" + (st === "力行" || st === "維持" ? " on" : "");

    $("regimePill").textContent = S.regime;
    $("modePill").textContent = telemetry.modeLabel || "停止";
    var accClean = Math.abs(S.acc) < 0.005 ? 0 : S.acc;
    $("roAcc").textContent = (accClean >= 0 ? "+" : "") + accClean.toFixed(2);
    $("roF1").textContent = telemetry.f1.toFixed(1) + " Hz";
    $("roFc").textContent = Math.round(telemetry.fc) + " Hz";
    $("roMod").textContent = telemetry.modIndex.toFixed(2);
    $("roFr").textContent = telemetry.fr.toFixed(1) + " Hz";
    $("roFg").textContent = Math.round(telemetry.fg) + " Hz";
    $("roTq").textContent = S.torque.toFixed(2);
  }

  var lastT = performance.now();
  function tick(now) {
    var dt = (now - lastT) / 1000;
    lastT = now;
    stepVehicle(dt);
    if (S.mode === "gps") renderGpsGauge();
    renderTelemetry();
    updateLevelMeter();
    drawSpectrogram();
    drawScope();
    requestAnimationFrame(tick);
  }

  applyProfileObject(S.profile);
  setAudioUI();
  requestAnimationFrame(tick);
})();
