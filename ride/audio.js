/**
 * 音響接続（モーター物理カーネル + E231系ドア開閉音・3点チャイム重ね再生）
 *
 * モーター音:
 *  - window.createPhysicsKernel.toString() を Blob URL 化して AudioWorklet で実行
 *  - AudioWorklet が使えない環境では ScriptProcessor フォールバック
 * ドア音:
 *  - window.createDoorSynth.toString() を Blob Web Worker でバックグラウンド合成
 *  - 開扉・閉扉それぞれ機構音と3点チャイムを重ねた AudioBuffer をプリキャッシュし、
 *    再生ごとに異なるシードで次テイクを裏生成する
 */
(function (root) {
  "use strict";

  function RideAudio() {
    this.AC = null;
    this.gain = null;
    this.doorGain = null;
    this.visGain = null;
    this.workletNode = null;
    this.fallbackNode = null;
    this.fallbackEngine = null;
    this.ready = false;
    this.initPromise = null;
    this.ctrl = { v: 0, tq: 0, acc: 0 };
    this.overrides = {
      masterGain: 0.72,
      doorGain: 0.78,
      visChimeGain: 0.72,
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
    };

    /* ドア音バックグラウンド合成・再生状態 */
    this.doorWorker = null;
    this.doorWorkerUrl = null;
    this.doorBuffers = { open: null, close: null };
    this.doorRaw = { open: null, close: null };
    this.doorPending = { open: false, close: false };
    this.doorQueuedPlay = null;
    this.doorSeed = 231;
    this.activeDoorNodes = [];

    /* VIS運行情報更新チャイム合成・再生状態 */
    this.visWorker = null;
    this.visWorkerUrl = null;
    this.visChimeBuffer = null;
    this.visChimeRaw = null;
    this.visChimePending = false;
    this.visChimeQueuedPlay = null;
    this.activeVisNodes = [];
  }

  RideAudio.prototype.updateDoorOutputGain = function () {
    if (!this.doorGain || !this.AC) return;
    var master = this.overrides.masterGain != null ? this.overrides.masterGain : 0.72;
    var dg = this.overrides.doorGain != null ? this.overrides.doorGain : 0.78;
    this.doorGain.gain.setValueAtTime(Math.max(0, master * dg), this.AC.currentTime);
  };

  RideAudio.prototype.updateVisOutputGain = function () {
    if (!this.visGain || !this.AC) return;
    var master = this.overrides.masterGain != null ? this.overrides.masterGain : 0.72;
    var vg = this.overrides.visChimeGain != null ? this.overrides.visChimeGain : 0.72;
    this.visGain.gain.setValueAtTime(Math.max(0, master * vg), this.AC.currentTime);
  };

  // ユーザー操作イベント内で同期的に呼ぶこと（自動再生制限対応）
  RideAudio.prototype.ensureContextSync = function () {
    if (!this.AC) {
      var Ctx = root.AudioContext || root.webkitAudioContext;
      this.AC = new Ctx({ latencyHint: "playback" });
      this.gain = this.AC.createGain();
      this.gain.gain.value = 0;
      this.gain.connect(this.AC.destination);
      this.doorGain = this.AC.createGain();
      this.doorGain.connect(this.gain);
      this.updateDoorOutputGain();
      this.visGain = this.AC.createGain();
      this.visGain.connect(this.gain);
      this.updateVisOutputGain();
    }
    if (this.AC.state !== "running") {
      var p = this.AC.resume();
      if (p && p.catch) p.catch(function () {});
      try {
        var b = this.AC.createBuffer(1, 1, this.AC.sampleRate);
        var s = this.AC.createBufferSource();
        s.buffer = b;
        s.connect(this.AC.destination);
        s.start(0);
      } catch (_) {}
    }
  };

  RideAudio.prototype.buildWorkletBlobUrl = function () {
    var kernelSrc = root.createPhysicsKernel.toString();
    var src = [
      "const __kernel = (" + kernelSrc + ")();",
      "class RideMotorWorklet extends AudioWorkletProcessor {",
      "  constructor(options) {",
      "    super();",
      "    const init = (options && options.processorOptions) || {};",
      "    this.engine = new __kernel.MotorPhysicsEngine(sampleRate, init.profile);",
      "    if (init.overrides) this.engine.updateOverrides(init.overrides);",
      "    this.ctrl = { v: 0, tq: 0, acc: 0 };",
      "    this.port.onmessage = (e) => {",
      "      const d = e.data;",
      "      if (!d) return;",
      "      if (d.type === 'ctrl') { this.ctrl = { v: d.v, tq: d.tq, acc: d.acc }; }",
      "      else if (d.type === 'ov') { this.engine.updateOverrides(d.patch); }",
      "    };",
      "  }",
      "  process(inputs, outputs) {",
      "    const out = outputs[0];",
      "    if (!out || !out[0]) return true;",
      "    this.engine.setControl(this.ctrl.v, this.ctrl.tq, this.ctrl.acc, false);",
      "    this.engine.renderBlock(out[0], out[1] || null);",
      "    return true;",
      "  }",
      "}",
      "registerProcessor('ride-motor-worklet', RideMotorWorklet);"
    ].join("\n");
    return URL.createObjectURL(new Blob([src], { type: "application/javascript" }));
  };

  RideAudio.prototype.setupDoorSynthWorker = function () {
    if (this.doorWorker || !root.createDoorSynth) return;
    if (typeof Worker === "undefined") return;
    var self = this;
    try {
      var synthSrc = root.createDoorSynth.toString();
      var workerCode = [
        "const __doorSynth = (" + synthSrc + ")();",
        "self.onmessage = function (e) {",
        "  const d = e.data;",
        "  if (!d || d.type !== 'synth') return;",
        "  try {",
        "    const res = __doorSynth.synthesizeDoorFull(d.kind, {",
        "      seed: d.seed,",
        "      chimeOffsetS: 0.56,",
        "      chimeGain: 0.34,",
        "      mechGain: 0.95",
        "    });",
        "    self.postMessage({",
        "      type: 'ready',",
        "      kind: res.kind,",
        "      sampleRate: res.sampleRate,",
        "      samples: res.samples",
        "    }, [res.samples.buffer]);",
        "  } catch (err) {",
        "    self.postMessage({ type: 'error', kind: d.kind, message: String(err) });",
        "  }",
        "};"
      ].join("\n");
      this.doorWorkerUrl = URL.createObjectURL(new Blob([workerCode], { type: "application/javascript" }));
      this.doorWorker = new Worker(this.doorWorkerUrl);
      this.doorWorker.onmessage = function (ev) {
        var d = ev.data;
        if (!d) return;
        if (d.type === "ready" && d.samples) {
          var k = d.kind === "open" ? "open" : "close";
          self.doorPending[k] = false;
          if (self.AC) {
            var audioBuf = self.AC.createBuffer(1, d.samples.length, d.sampleRate);
            audioBuf.copyToChannel(d.samples, 0);
            self.doorBuffers[k] = audioBuf;
            self.doorRaw[k] = null;
            if (self.doorQueuedPlay && self.doorQueuedPlay.kind === k) {
              var q = self.doorQueuedPlay;
              self.doorQueuedPlay = null;
              self.playDoor(q.kind, q.opts);
            }
          } else {
            self.doorRaw[k] = { samples: d.samples, sampleRate: d.sampleRate };
          }
        } else if (d.type === "error") {
          var ek = d.kind === "open" ? "open" : "close";
          self.doorPending[ek] = false;
          console.warn("Door synth worker error:", d.message);
        }
      };
      this.doorWorker.onerror = function (err) {
        console.warn("Door synth worker failed:", err);
        self.doorWorker = null;
      };
    } catch (err) {
      console.warn("Door synth worker unavailable:", err);
      this.doorWorker = null;
    }
  };

  RideAudio.prototype.requestDoorTake = function (kind) {
    var k = kind === "open" ? "open" : "close";
    if (!root.createDoorSynth) return;
    if (this.doorPending[k]) return;
    this.doorSeed = (this.doorSeed + 137) & 0x7fffffff;
    var seed = this.doorSeed + (k === "open" ? 0 : 101);
    if (this.doorWorker) {
      this.doorPending[k] = true;
      this.doorWorker.postMessage({ type: "synth", kind: k, seed: seed });
      return;
    }
    /* Worker が使えない環境のみ同期フォールバック */
    if (!this.AC || !root.E231DoorSynth) return;
    try {
      var res = root.E231DoorSynth.synthesizeDoorFull(k, {
        seed: seed,
        chimeOffsetS: 0.56,
        chimeGain: 0.34,
        mechGain: 0.95
      });
      var audioBuf = this.AC.createBuffer(1, res.samples.length, res.sampleRate);
      audioBuf.copyToChannel(res.samples, 0);
      this.doorBuffers[k] = audioBuf;
    } catch (err) {
      console.warn("Door synth fallback failed:", err);
    }
  };

  RideAudio.prototype.promoteDoorRaw = function (kind) {
    var k = kind === "open" ? "open" : "close";
    if (!this.AC || this.doorBuffers[k] || !this.doorRaw[k]) return;
    var raw = this.doorRaw[k];
    var audioBuf = this.AC.createBuffer(1, raw.samples.length, raw.sampleRate);
    audioBuf.copyToChannel(raw.samples, 0);
    this.doorBuffers[k] = audioBuf;
    this.doorRaw[k] = null;
  };

  RideAudio.prototype.warmDoorCache = function () {
    this.setupDoorSynthWorker();
    this.promoteDoorRaw("open");
    this.promoteDoorRaw("close");
    if (!this.doorBuffers.open && !this.doorRaw.open) this.requestDoorTake("open");
    if (!this.doorBuffers.close && !this.doorRaw.close) this.requestDoorTake("close");
  };

  RideAudio.prototype.stopDoor = function (fadeSec) {
    this.doorQueuedPlay = null;
    if (!this.AC || !this.activeDoorNodes.length) return;
    var now = this.AC.currentTime;
    var f = fadeSec != null ? Math.max(0.01, fadeSec) : 0.05;
    var nodes = this.activeDoorNodes.slice();
    this.activeDoorNodes.length = 0;
    for (var i = 0; i < nodes.length; i++) {
      var item = nodes[i];
      try {
        item.env.gain.cancelScheduledValues(now);
        item.env.gain.setValueAtTime(item.env.gain.value, now);
        item.env.gain.linearRampToValueAtTime(0.0001, now + f);
        item.src.stop(now + f + 0.02);
      } catch (_) {}
    }
  };

  /**
   * ドア開閉音（機構音＋3点チャイム重ね合わせ）を再生する。
   * @param {"open"|"close"} kind 開扉または閉扉
   * @param {object} [opts] { isThisSide?: boolean, delaySec?: number }
   */
  RideAudio.prototype.playDoor = function (kind, opts) {
    var k = kind === "open" ? "open" : "close";
    var o = opts || {};
    var dg = this.overrides.doorGain != null ? this.overrides.doorGain : 0.78;
    if (dg <= 0.0001) return false;
    if (!this.AC || !this.doorGain) return false;

    this.warmDoorCache();
    var buf = this.doorBuffers[k];
    if (!buf) {
      /* 初回合成完了待ち: 完了次第すぐに再生 */
      this.doorQueuedPlay = { kind: k, opts: o };
      return false;
    }

    this.stopDoor(0.04);

    var now = this.AC.currentTime;
    var startAt = now + Math.max(0, o.delaySec || 0);
    var isThisSide = o.isThisSide !== false;

    var src = this.AC.createBufferSource();
    src.buffer = buf;

    var env = this.AC.createGain();
    var sideScale = isThisSide ? 1.0 : 0.80;
    env.gain.setValueAtTime(sideScale, startAt);

    if (isThisSide) {
      src.connect(env);
    } else {
      /* 反対側ドア時は車体越しにわずかに高域を丸めて距離感を出す */
      var lp = this.AC.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(3800, startAt);
      lp.Q.setValueAtTime(0.7, startAt);
      src.connect(lp);
      lp.connect(env);
    }
    env.connect(this.doorGain);

    var entry = { src: src, env: env };
    this.activeDoorNodes.push(entry);
    var self = this;
    src.onended = function () {
      var idx = self.activeDoorNodes.indexOf(entry);
      if (idx >= 0) self.activeDoorNodes.splice(idx, 1);
      try { src.disconnect(); } catch (_) {}
      try { env.disconnect(); } catch (_) {}
    };
    src.start(startAt);

    /* 再生ごとに別シードで次の有機的テイクを裏合成して入れ替える */
    if (this.doorWorker) {
      this.requestDoorTake(k);
    }
    return true;
  };

  RideAudio.prototype.setupVisChimeWorker = function () {
    if (this.visWorker || !root.createVisChimeSynth) return;
    if (typeof Worker === "undefined") return;
    var self = this;
    try {
      var synthSrc = root.createVisChimeSynth.toString();
      var workerCode = [
        "const __visSynth = (" + synthSrc + ")();",
        "self.onmessage = function (e) {",
        "  const d = e.data;",
        "  if (!d || d.type !== 'synth') return;",
        "  try {",
        "    const res = __visSynth.synthesizeVisChime(d.opts || {});",
        "    self.postMessage({",
        "      type: 'ready',",
        "      sampleRate: res.sampleRate,",
        "      samples: res.samples",
        "    }, [res.samples.buffer]);",
        "  } catch (err) {",
        "    self.postMessage({ type: 'error', message: String(err) });",
        "  }",
        "};"
      ].join("\n");
      this.visWorkerUrl = URL.createObjectURL(new Blob([workerCode], { type: "application/javascript" }));
      this.visWorker = new Worker(this.visWorkerUrl);
      this.visWorker.onmessage = function (ev) {
        var d = ev.data;
        if (!d) return;
        if (d.type === "ready" && d.samples) {
          self.visChimePending = false;
          if (self.AC) {
            var audioBuf = self.AC.createBuffer(1, d.samples.length, d.sampleRate);
            audioBuf.copyToChannel(d.samples, 0);
            self.visChimeBuffer = audioBuf;
            self.visChimeRaw = null;
            if (self.visChimeQueuedPlay) {
              var q = self.visChimeQueuedPlay;
              self.visChimeQueuedPlay = null;
              self.playVisChime(q);
            }
          } else {
            self.visChimeRaw = { samples: d.samples, sampleRate: d.sampleRate };
          }
        } else if (d.type === "error") {
          self.visChimePending = false;
          console.warn("VIS chime worker error:", d.message);
        }
      };
      this.visWorker.onerror = function (err) {
        console.warn("VIS chime worker failed:", err);
        self.visWorker = null;
      };
    } catch (err) {
      console.warn("VIS chime worker unavailable:", err);
      this.visWorker = null;
    }
  };

  RideAudio.prototype.promoteVisChimeRaw = function () {
    if (!this.AC || this.visChimeBuffer || !this.visChimeRaw) return;
    var raw = this.visChimeRaw;
    var audioBuf = this.AC.createBuffer(1, raw.samples.length, raw.sampleRate);
    audioBuf.copyToChannel(raw.samples, 0);
    this.visChimeBuffer = audioBuf;
    this.visChimeRaw = null;
  };

  RideAudio.prototype.requestVisChimeBuild = function () {
    if (!root.createVisChimeSynth && !root.VisChimeSynth) return;
    if (this.visChimePending || this.visChimeBuffer || this.visChimeRaw) return;
    var synthOpts = {
      sr: 44100,
      durationS: 2.6,
      tuning: "measured",
      mode: "speaker",
      repeats: 1,
      cabinLevel: 0.0
    };
    if (this.visWorker) {
      this.visChimePending = true;
      this.visWorker.postMessage({ type: "synth", opts: synthOpts });
      return;
    }
    if (!this.AC || !root.VisChimeSynth) return;
    try {
      var res = root.VisChimeSynth.synthesizeVisChime(synthOpts);
      var audioBuf = this.AC.createBuffer(1, res.samples.length, res.sampleRate);
      audioBuf.copyToChannel(res.samples, 0);
      this.visChimeBuffer = audioBuf;
    } catch (err) {
      console.warn("VIS chime sync fallback failed:", err);
    }
  };

  RideAudio.prototype.warmVisChimeCache = function () {
    this.setupVisChimeWorker();
    this.promoteVisChimeRaw();
    this.requestVisChimeBuild();
  };

  RideAudio.prototype.stopVisChime = function (fadeSec) {
    this.visChimeQueuedPlay = null;
    if (!this.AC || !this.activeVisNodes.length) return;
    var now = this.AC.currentTime;
    var f = fadeSec != null ? Math.max(0.01, fadeSec) : 0.04;
    var nodes = this.activeVisNodes.slice();
    this.activeVisNodes.length = 0;
    for (var i = 0; i < nodes.length; i++) {
      var item = nodes[i];
      try {
        item.env.gain.cancelScheduledValues(now);
        item.env.gain.setValueAtTime(item.env.gain.value, now);
        item.env.gain.linearRampToValueAtTime(0.0001, now + f);
        item.src.stop(now + f + 0.02);
      } catch (_) {}
    }
  };

  /**
   * VIS運行情報更新チャイム（205系1000・3100番台ドアチャイム同一音源）を再生する。
   */
  RideAudio.prototype.playVisChime = function (opts) {
    var o = opts || {};
    var vg = this.overrides.visChimeGain != null ? this.overrides.visChimeGain : 0.72;
    if (vg <= 0.0001) return false;
    if (!this.AC || !this.visGain) return false;

    this.warmVisChimeCache();
    var buf = this.visChimeBuffer;
    if (!buf) {
      this.visChimeQueuedPlay = o;
      return false;
    }

    this.stopVisChime(0.03);

    var now = this.AC.currentTime;
    var startAt = now + Math.max(0, o.delaySec || 0);
    var src = this.AC.createBufferSource();
    src.buffer = buf;

    var env = this.AC.createGain();
    env.gain.setValueAtTime(o.gainScale != null ? Math.max(0, o.gainScale) : 1.0, startAt);
    src.connect(env);
    env.connect(this.visGain);

    var entry = { src: src, env: env };
    this.activeVisNodes.push(entry);
    var self = this;
    src.onended = function () {
      var idx = self.activeVisNodes.indexOf(entry);
      if (idx >= 0) self.activeVisNodes.splice(idx, 1);
      try { src.disconnect(); } catch (_) {}
      try { env.disconnect(); } catch (_) {}
    };
    src.start(startAt);
    return true;
  };

  RideAudio.prototype.setupFallbackSync = function () {
    if (this.fallbackNode) return;
    var self = this;
    this.fallbackEngine = new root.PhysicsKernel.MotorPhysicsEngine(
      this.AC.sampleRate, root.cloneProfile());
    this.fallbackEngine.updateOverrides(this.overrides);
    this.fallbackNode = this.AC.createScriptProcessor(4096, 1, 2);
    this.fallbackNode.onaudioprocess = function (ev) {
      var L = ev.outputBuffer.getChannelData(0);
      var R = ev.outputBuffer.getChannelData(1);
      self.fallbackEngine.setControl(self.ctrl.v, self.ctrl.tq, self.ctrl.acc, false);
      self.fallbackEngine.renderBlock(L, R);
    };
    var silentGain = this.AC.createGain();
    silentGain.gain.value = 0;
    var driver = this.AC.createOscillator();
    driver.frequency.value = 1;
    driver.connect(silentGain);
    silentGain.connect(this.fallbackNode);
    this.fallbackNode.connect(this.gain);
    driver.start(0);
    this.ready = true;
  };

  RideAudio.prototype.init = function () {
    if (this.ready) {
      this.warmDoorCache();
      this.warmVisChimeCache();
      return Promise.resolve();
    }
    if (this.initPromise) return this.initPromise;
    this.ensureContextSync();
    this.warmDoorCache();
    this.warmVisChimeCache();
    var self = this;
    if (this.AC.audioWorklet) {
      this.initPromise = (async function () {
        try {
          var url = self.buildWorkletBlobUrl();
          await self.AC.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
          self.workletNode = new AudioWorkletNode(self.AC, "ride-motor-worklet", {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2],
            processorOptions: {
              profile: root.cloneProfile(),
              overrides: self.overrides
            }
          });
          self.workletNode.connect(self.gain);
          self.ready = true;
        } catch (err) {
          console.warn("AudioWorklet fallback:", err);
          self.setupFallbackSync();
        }
      })();
      return this.initPromise;
    }
    this.setupFallbackSync();
    return Promise.resolve();
  };

  RideAudio.prototype.setControl = function (v, tq, acc) {
    this.ctrl = { v: v, tq: tq, acc: acc };
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: "ctrl", v: v, tq: tq, acc: acc });
    }
  };

  RideAudio.prototype.setOverrides = function (patch) {
    for (var k in patch) {
      if (Object.prototype.hasOwnProperty.call(patch, k)) this.overrides[k] = patch[k];
    }
    if (Object.prototype.hasOwnProperty.call(patch, "doorGain") ||
        Object.prototype.hasOwnProperty.call(patch, "masterGain")) {
      this.updateDoorOutputGain();
    }
    if (Object.prototype.hasOwnProperty.call(patch, "visChimeGain") ||
        Object.prototype.hasOwnProperty.call(patch, "masterGain")) {
      this.updateVisOutputGain();
    }
    if (this.workletNode) this.workletNode.port.postMessage({ type: "ov", patch: patch });
    else if (this.fallbackEngine) this.fallbackEngine.updateOverrides(patch);
  };

  RideAudio.prototype.fadeTo = function (value, sec) {
    if (!this.AC || !this.gain) return;
    var now = this.AC.currentTime;
    this.gain.gain.cancelScheduledValues(now);
    this.gain.gain.setValueAtTime(this.gain.gain.value, now);
    this.gain.gain.linearRampToValueAtTime(value, now + sec);
  };

  RideAudio.prototype.suspend = function () {
    if (this.AC && this.AC.state === "running") {
      var p = this.AC.suspend();
      if (p && p.catch) p.catch(function () {});
    }
  };

  RideAudio.prototype.isSuspended = function () {
    return !!this.AC && this.AC.state !== "running";
  };

  root.RideAudio = RideAudio;
})(typeof globalThis !== "undefined" ? globalThis : this);
