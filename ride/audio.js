/**
 * 音響接続（計画5.2）
 *
 * 既存 workbench.js の接続方法を踏襲する:
 *  - window.createPhysicsKernel.toString() を Blob URL 化して AudioWorklet で実行
 *  - プロファイルは window.cloneProfile()、オプションは engine.updateOverrides()
 *  - 制御は setControl(speedKmh, torque, accKmhS)
 * workbench との違い: 車両物理（stepVehicleDynamics）は回さず、
 * 軌跡エンジンが算出した速度・トルク・加速度をそのまま保持して渡す。
 * AudioWorklet が使えない環境では ScriptProcessor フォールバック（workbench と同方式）。
 */
(function (root) {
  "use strict";

  function RideAudio() {
    this.AC = null;
    this.gain = null;
    this.workletNode = null;
    this.fallbackNode = null;
    this.fallbackEngine = null;
    this.ready = false;
    this.initPromise = null;
    this.ctrl = { v: 0, tq: 0, acc: 0 };
    this.overrides = {
      masterGain: 0.72,
      carrierBaseHz: 1050,
      crashBottomHz: 730,
      modulationScheme: "svpwm",
      listeningMode: "cabin",
      saturation: 1.05,
      slotDepth: 0.042,
      r0Gain: 1.70,
      r4Gain: 1.22,
      gearGain: 0.52,
      fanGain: 0.78,
      railGain: 0.65,
      coastMotorGain: 0.42,
      sivGain: 0.05,
      muteR0: false,
      muteR4: false,
      muteSlot: false,
      muteGear: false,
      muteFan: false,
      muteRail: false,
      muteSiv: false,
      randomCarrierHz: 5
    };
  }

  // ユーザー操作イベント内で同期的に呼ぶこと（自動再生制限対応）
  RideAudio.prototype.ensureContextSync = function () {
    if (!this.AC) {
      var Ctx = root.AudioContext || root.webkitAudioContext;
      this.AC = new Ctx({ latencyHint: "playback" });
      this.gain = this.AC.createGain();
      this.gain.gain.value = 0;
      this.gain.connect(this.AC.destination);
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
    if (this.ready) return Promise.resolve();
    if (this.initPromise) return this.initPromise;
    this.ensureContextSync();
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
