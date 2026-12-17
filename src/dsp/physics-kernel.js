/**
 * 鉄道モーター音 物理モデリングDSPカーネル
 *
 * 3相2レベルIGBTインバータ(積分平均PWM・4倍オーバーサンプリング)から
 * 誘導電動機のαβ空隙磁束、磁気飽和、スロットパーミアンス脈動、
 * マクスウェル応力(空間モードr=0呼吸 / r=2p楕円)、並列モーダル共振、
 * 歯車噛み合い剛性パルス列、自己通風ファン、聴取位置伝搬までを
 * リアルタイム時間領域で計算する。
 *
 * 外部依存を持たない単一ファクトリ関数として実装しており、
 * Node.jsでのオフライン検証とブラウザのAudioWorklet(Blob読込)の両方で
 * 完全に同一の数値演算を実行できる。
 */
(function (root) {
  "use strict";

  function createPhysicsKernel() {
    var TWO_PI = Math.PI * 2;
    var SQRT3_INV = 1 / Math.sqrt(3);
    var FOUR_OVER_PI = 4 / Math.PI;

    function clamp(x, lo, hi) {
      return x < lo ? lo : (x > hi ? hi : x);
    }

    function smoothstep(a, b, x) {
      var t = clamp((x - a) / (b - a || 1e-9), 0, 1);
      return t * t * (3 - 2 * t);
    }

    function lerp(a, b, t) {
      return a + (b - a) * t;
    }

    /** 2次双一次Biquadフィルタ(状態変数保持) */
    function Biquad() {
      this.b0 = 1; this.b1 = 0; this.b2 = 0;
      this.a1 = 0; this.a2 = 0;
      this.z1 = 0; this.z2 = 0;
    }
    Biquad.prototype.reset = function () {
      this.z1 = 0; this.z2 = 0;
    };
    Biquad.prototype.setLowpass = function (sr, freq, q) {
      var f = clamp(freq, 10, sr * 0.45);
      var w0 = TWO_PI * f / sr;
      var c = Math.cos(w0);
      var s = Math.sin(w0);
      var alpha = s / (2 * Math.max(0.1, q));
      var a0 = 1 + alpha;
      this.b0 = ((1 - c) * 0.5) / a0;
      this.b1 = (1 - c) / a0;
      this.b2 = ((1 - c) * 0.5) / a0;
      this.a1 = (-2 * c) / a0;
      this.a2 = (1 - alpha) / a0;
    };
    Biquad.prototype.setHighpass = function (sr, freq, q) {
      var f = clamp(freq, 5, sr * 0.45);
      var w0 = TWO_PI * f / sr;
      var c = Math.cos(w0);
      var s = Math.sin(w0);
      var alpha = s / (2 * Math.max(0.1, q));
      var a0 = 1 + alpha;
      this.b0 = ((1 + c) * 0.5) / a0;
      this.b1 = -(1 + c) / a0;
      this.b2 = ((1 + c) * 0.5) / a0;
      this.a1 = (-2 * c) / a0;
      this.a2 = (1 - alpha) / a0;
    };
    Biquad.prototype.setBandpassPeak = function (sr, freq, q) {
      var f = clamp(freq, 20, sr * 0.45);
      var w0 = TWO_PI * f / sr;
      var c = Math.cos(w0);
      var s = Math.sin(w0);
      var alpha = s / (2 * Math.max(0.2, q));
      var a0 = 1 + alpha;
      /* 0dBピークゲイン正規化バンドパス(共振モード伝達関数用) */
      this.b0 = alpha / a0;
      this.b1 = 0;
      this.b2 = -alpha / a0;
      this.a1 = (-2 * c) / a0;
      this.a2 = (1 - alpha) / a0;
    };
    Biquad.prototype.setLowShelf = function (sr, freq, gainDb, slope) {
      var f = clamp(freq, 20, sr * 0.45);
      var A = Math.pow(10, gainDb / 40);
      var w0 = TWO_PI * f / sr;
      var c = Math.cos(w0);
      var s = Math.sin(w0);
      var S = slope || 0.7;
      var alpha = (s * 0.5) * Math.sqrt((A + 1 / A) * (1 / S - 1) + 2);
      var twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      var a0 = (A + 1) + (A - 1) * c + twoSqrtAAlpha;
      this.b0 = (A * ((A + 1) - (A - 1) * c + twoSqrtAAlpha)) / a0;
      this.b1 = (2 * A * ((A - 1) - (A + 1) * c)) / a0;
      this.b2 = (A * ((A + 1) - (A - 1) * c - twoSqrtAAlpha)) / a0;
      this.a1 = (-2 * ((A - 1) + (A + 1) * c)) / a0;
      this.a2 = ((A + 1) + (A - 1) * c - twoSqrtAAlpha) / a0;
    };
    Biquad.prototype.setHighShelf = function (sr, freq, gainDb, slope) {
      var f = clamp(freq, 20, sr * 0.45);
      var A = Math.pow(10, gainDb / 40);
      var w0 = TWO_PI * f / sr;
      var c = Math.cos(w0);
      var s = Math.sin(w0);
      var S = slope || 0.7;
      var alpha = (s * 0.5) * Math.sqrt((A + 1 / A) * (1 / S - 1) + 2);
      var twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      var a0 = (A + 1) - (A - 1) * c + twoSqrtAAlpha;
      this.b0 = (A * ((A + 1) + (A - 1) * c + twoSqrtAAlpha)) / a0;
      this.b1 = (-2 * A * ((A - 1) + (A + 1) * c)) / a0;
      this.b2 = (A * ((A + 1) + (A - 1) * c - twoSqrtAAlpha)) / a0;
      this.a1 = (2 * ((A - 1) - (A + 1) * c)) / a0;
      this.a2 = ((A + 1) - (A - 1) * c - twoSqrtAAlpha) / a0;
    };
    Biquad.prototype.setPeaking = function (sr, freq, q, gainDb) {
      var f = clamp(freq, 20, sr * 0.45);
      var A = Math.pow(10, gainDb / 40);
      var w0 = TWO_PI * f / sr;
      var c = Math.cos(w0);
      var s = Math.sin(w0);
      var alpha = s / (2 * Math.max(0.2, q));
      var a0 = 1 + alpha / A;
      this.b0 = (1 + alpha * A) / a0;
      this.b1 = (-2 * c) / a0;
      this.b2 = (1 - alpha * A) / a0;
      this.a1 = (-2 * c) / a0;
      this.a2 = (1 - alpha / A) / a0;
    };
    Biquad.prototype.process = function (x) {
      var y = this.b0 * x + this.z1;
      this.z1 = this.b1 * x - this.a1 * y + this.z2;
      this.z2 = this.b2 * x - this.a2 * y;
      return y;
    };

    /** 4次バタワースLPF(オーバーサンプリング間引き用) */
    function Decimator4() {
      this.f1 = new Biquad();
      this.f2 = new Biquad();
    }
    Decimator4.prototype.configure = function (highSr, cutoffHz) {
      this.f1.setLowpass(highSr, cutoffHz, 0.5411961);
      this.f2.setLowpass(highSr, cutoffHz, 1.3065630);
    };
    Decimator4.prototype.process = function (x) {
      return this.f2.process(this.f1.process(x));
    };

    /** 決定的な疑似乱数生成器(xorshift32) */
    function makeRng(seed) {
      var s = (seed >>> 0) || 0x12345678;
      return function () {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        return ((s >>> 0) / 4294967296) * 2 - 1;
      };
    }

    /** 三角波関数: phase in [0, 1) -> [-1, 1], 0で0・上り、0.25で+1、0.75で-1 */
    function triangleWave(phase01) {
      var p = phase01 - Math.floor(phase01);
      if (p < 0.25) return p * 4;
      if (p < 0.75) return 2 - p * 4;
      return p * 4 - 4;
    }

    /** 1サンプル区間内の厳密な積分平均PWM比較(d0=u0-c0, d1=u1-c1) */
    function areaAveragedSwitch(d0, d1) {
      if (d0 >= 0 && d1 >= 0) return 1.0;
      if (d0 <= 0 && d1 <= 0) return 0.0;
      if (d0 < 0 && d1 > 0) {
        /* 区間内のtau = -d0 / (d1 - d0)で立ち上がり */
        return 1.0 - (-d0 / (d1 - d0));
      }
      /* d0 > 0 && d1 < 0: tau = d0 / (d0 - d1)で立ち下がり */
      return d0 / (d0 - d1);
    }

    /** 帯域制限PolyBLEP補正(歯車噛み合いパルス列用) */
    function polyBlep(t, dt) {
      if (t < dt) {
        var x = t / dt;
        return x + x - x * x - 1.0;
      }
      if (t > 1.0 - dt) {
        var y = (t - 1.0) / dt;
        return y * y + y + y + 1.0;
      }
      return 0.0;
    }

    /** 制御プロファイルから現在速度・基本波での変調モードとキャリアを評価 */
    function evaluateInverterPlan(profile, f1, vKmh, torque, overrides) {
      var inv = profile.inverter;
      var f1Abs = Math.max(0, f1);
      var fSync = inv.sync_start_f1_hz;
      var f1p = inv.one_pulse_f1_hz;
      var f9p = inv.nine_pulse_f1_hz || 0;
      var baseFc = overrides.carrierBaseHz != null ? overrides.carrierBaseHz : inv.async_carrier_hz;
      var bottomFc = overrides.crashBottomHz != null ? overrides.crashBottomHz : (inv.crash ? inv.crash.bottom_fc_hz : baseFc);

      /* V/f変調率の算出(基底周波数fSyncで線形上限付近へ到達) */
      var m0 = inv.boost_mod != null ? inv.boost_mod : 0.055;
      var mLinMax = overrides.modulationScheme === "spwm" ? 0.98 : 1.12;
      var loadFlux = 0.80 + 0.20 * Math.abs(torque);

      /* 非同期域か同期域かの判定 */
      var mode = "async";
      var modeLabel = "非同期";
      var fc = baseFc;
      var modIndex = m0;
      var pulseRatio = 0;

      if (f9p > 0 && f1Abs >= f9p && f1Abs < fSync) {
        mode = "sync_9p";
        modeLabel = "同期 9パルス";
        pulseRatio = 9;
        fc = 9 * f1Abs;
        var r9 = clamp(f1Abs / Math.max(1, fSync), 0, 1);
        modIndex = clamp(lerp(m0, mLinMax, r9), m0, mLinMax) * loadFlux;
      } else if (f1Abs < fSync) {
        mode = "async";
        var rAsync = clamp(f1Abs / Math.max(1, fSync), 0, 1);
        modIndex = clamp(lerp(m0, mLinMax, rAsync), m0, mLinMax) * loadFlux;

        if (inv.carrier_table && inv.carrier_table.length > 0) {
          /* 音階状ステップキャリア(京急2100形ドレミファ等) */
          var tbl = inv.carrier_table;
          fc = tbl[tbl.length - 1].fc_hz;
          modeLabel = "非同期(音階キャリア)";
          for (var i = 0; i < tbl.length; i++) {
            if (f1Abs <= tbl[i].max_f1_hz) {
              fc = tbl[i].fc_hz;
              modeLabel = tbl[i].label || "非同期";
              break;
            }
          }
        } else if (inv.crash) {
          /* 日立SC59A 墜落キャリア軌跡 */
          var cr = inv.crash;
          var sF1 = cr.start_f1_hz;
          var bF1 = cr.bottom_f1_hz;
          var pFc = cr.peak_fc_hz;
          if (f1Abs <= sF1) {
            fc = baseFc;
            modeLabel = "非同期(定常)";
          } else if (f1Abs <= bF1) {
            var u = clamp((f1Abs - sF1) / Math.max(0.5, bF1 - sF1), 0, 1);
            var blendD = 0.55 * u + 0.45 * smoothstep(0, 1, u);
            fc = lerp(baseFc, Math.min(bottomFc, baseFc), blendD);
            modeLabel = torque < -0.05 ? "非同期(墜落逆行)" : "非同期(墜落下降)";
          } else {
            var w = clamp((f1Abs - bF1) / Math.max(0.5, fSync - bF1), 0, 1);
            var blendU = 0.5 * w + 0.5 * smoothstep(0, 1, w);
            fc = lerp(Math.min(bottomFc, baseFc), pFc, blendU);
            modeLabel = torque < -0.05 ? "非同期(急下降)" : "非同期(急上昇)";
          }
        } else {
          fc = baseFc;
          modeLabel = "非同期";
        }
      } else if (f1Abs < f1p) {
        /* 日立 広域3パルス制御: 3*f1の同期三角波に対し過変調率1.05→2.05へ連続拡大して1パルスへ無衝撃移行 */
        mode = "wide_3p";
        modeLabel = "同期 広域3パルス";
        pulseRatio = 3;
        fc = 3 * f1Abs;
        var p3 = clamp((f1Abs - fSync) / Math.max(1, f1p - fSync), 0, 1);
        /* 過変調度: 1.08で明瞭な3パルス、2.02でノッチ幅ゼロ(=1パルス)に連続収束 */
        modIndex = lerp(1.08, 2.04, Math.pow(p3, 0.85));
      } else {
        /* 同期 1パルス(矩形波・6ステップ運転) */
        mode = "one_pulse";
        modeLabel = "同期 1パルス";
        pulseRatio = 1;
        fc = f1Abs;
        modIndex = 2.5;
      }

      /* 同期遷移境界での瞬間的な不連続を抑えるためのブレンド係数(0=非同期, 1=同期3P) */
      var syncBlend = smoothstep(fSync - 1.2, fSync + 1.2, f1Abs);
      return {
        mode: mode,
        modeLabel: modeLabel,
        fc: fc,
        modIndex: modIndex,
        pulseRatio: pulseRatio,
        syncBlend: syncBlend
      };
    }

    /**
     * 物理モデリング音響エンジン本体
     * @param {number} sampleRate 出力サンプリング周波数(例: 48000)
     * @param {object} profile 車両物理プロファイルJSON
     */
    function MotorPhysicsEngine(sampleRate, profile) {
      this.sr = sampleRate || 48000;
      this.oversample = 4;
      this.highSr = this.sr * this.oversample;
      this.dt = 1 / this.sr;
      this.hdt = 1 / this.highSr;

      this.rng = makeRng(0xE2311000);
      this.profile = null;

      /* 運転状態(第1層) */
      this.speedKmh = 0;
      this.accKmhS = 0;
      this.torque = 0;
      this.gateEnv = 0;
      this.f1 = 0;
      this.fr = 0;
      this.fg = 0;
      this.fc = 1050;
      this.modIndex = 0.05;
      this.mode = "async";
      this.modeLabel = "停止";

      /* デバッグ・実験用オーバーライド(E231-1000 調整済み既定値) */
      this.overrides = {
        masterGain: 0.72,
        carrierBaseHz: 1050,
        crashBottomHz: 730,
        modulationScheme: "svpwm",
        listeningMode: "raw",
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

      /* 連続位相アキュムレータ(高レート) */
      this.phaseF1 = 0;
      this.phaseFc = 0;
      this.phaseFr = 0;
      this.phaseFg = 0;
      this.phaseFan = 0;

      /* 補助電源(SIV)連続状態 */
      this.sivRng = makeRng(0x51750042);
      this.phaseSivOut = 0;
      this.phaseSivFc = 0;
      this.sivJitter = 0;
      this.sivLpfY = 0;
      this.prevSivD = 0;
      this.sivInit = false;
      this.sivEnv = 0;

      /* 1ステップ前のPWM指令・キャリア差分(積分平均用) */
      this.prevDa = 0; this.prevDb = 0; this.prevDc = 0;
      this.prevSa = 0.5; this.prevSb = 0.5; this.prevSc = 0.5;
      this.pwmInit = false;

      /* 固定子空隙磁束状態(αβ2相) */
      this.psiA = 0;
      this.psiB = 0;
      /* ランダムキャリア微小揺らぎ(東武50000系等の実験用、E231初期は既定0) */
      this.randFcOffset = 0;
      this.randFcTarget = 0;
      this.randTimer = 0;

      /* マクスウェル応力DCカット(高レート1次HPF) */
      this.dcF0 = 0;
      this.dcF4c = 0;
      this.dcF4s = 0;

      /* オーバーサンプリング間引きLPF */
      this.decF0 = new Decimator4();
      this.decF4 = new Decimator4();
      this.decF0.configure(this.highSr, Math.min(17500, this.sr * 0.40));
      this.decF4.configure(this.highSr, Math.min(17500, this.sr * 0.40));

      /* 放射効率(力→加速度→音圧): 円筒殻の音響ショート効果(低域減衰+リング周波数帯の放射上昇) */
      this.radF0 = new Biquad();
      this.radF0Hp = new Biquad();
      this.radF4 = new Biquad();
      this.radF4Hp = new Biquad();
      this.radF0.setHighShelf(this.sr, 1250, 14.5, 0.55);
      this.radF0Hp.setHighpass(this.sr, 165, 0.65);
      this.radF4.setHighShelf(this.sr, 950, 10.5, 0.55);
      this.radF4Hp.setHighpass(this.sr, 85, 0.65);

      /* 空間モード別・並列モーダル共振バンク */
      this.r0Modes = [];
      this.r4Modes = [];
      this.gearModes = [];

      /* 歯車摩擦・冷却ファン・車輪レール転動音用フィルタ */
      this.gearFricBP = new Biquad();
      this.gearHP = new Biquad();
      this.gearHP.setHighpass(this.sr, 80, 0.707);
      this.fanDuctBP = new Biquad();
      this.fanBpfBP = new Biquad();
      this.fanLP = new Biquad();
      this.fanLP.setLowpass(this.sr, 2600, 0.7);
      this.railRumbleLP = new Biquad();
      this.railRumbleLP.setLowpass(this.sr, 130, 0.85);
      this.railLowBP = new Biquad();
      this.railMidBP = new Biquad();
      this.railAirLP = new Biquad();
      this.railAirLP.setLowpass(this.sr, 1800, 0.707);
      this.railMod = 0;
      this.railModTarget = 0;
      this.railModTimer = 0;

      /* 聴取位置伝搬フィルタ(車内床下遮音 / 床下近接 / 生加振力) */
      this.listenLP = new Biquad();
      this.listenLowShelf = new Biquad();
      this.listenBody = new Biquad();
      this.listenPresence = new Biquad();
      this.outHP = new Biquad();
      this.outHP.setHighpass(this.sr, 26, 0.707);

      /* 制御補間用平滑状態 */
      this.smFc = 1050;
      this.smMod = 0.05;
      this.smF1 = 0;
      this.smFr = 0;
      this.smTq = 0;
      this.smSpeed = 0;

      /* オシロスコープ・デバッグ用リングバッファ(直近256サンプル: 48kHz換算約5.3ms) */
      this.scopeLen = 256;
      this.scopeV = new Float32Array(this.scopeLen);
      this.scopeB = new Float32Array(this.scopeLen);
      this.scopeF = new Float32Array(this.scopeLen);
      this.scopeIdx = 0;
      this.lastVa = 0;
      this.lastBa = 0;
      this.lastF0 = 0;

      this.setProfile(profile);
      this.configureListeningPath();
    }

    MotorPhysicsEngine.prototype.setProfile = function (profile) {
      this.profile = profile;
      var modal = profile.modal || {};
      var r0List = modal.breathing_r0 || [];
      var r4List = modal.elliptic_r4 || [];
      var gList = modal.gearbox || [];

      this.r0Modes = r0List.map(function (m) {
        var f = new Biquad();
        f.setBandpassPeak(this.sr, m.freq_hz, m.q);
        return { filter: f, gain: m.gain, freq: m.freq_hz, q: m.q };
      }, this);

      this.r4Modes = r4List.map(function (m) {
        var f = new Biquad();
        f.setBandpassPeak(this.sr, m.freq_hz, m.q);
        return { filter: f, gain: m.gain, freq: m.freq_hz, q: m.q };
      }, this);

      this.gearModes = gList.map(function (m) {
        var f = new Biquad();
        f.setBandpassPeak(this.sr, m.freq_hz, m.q);
        return { filter: f, gain: m.gain, freq: m.freq_hz, q: m.q };
      }, this);

      if (profile.inverter) {
        this.smFc = profile.inverter.async_carrier_hz || 1050;
      }
      if (profile.defaults) {
        this.updateOverrides(profile.defaults);
      }
    };

    MotorPhysicsEngine.prototype.configureListeningPath = function () {
      var mode = this.overrides.listeningMode;
      if (mode === "cabin") {
        /* 車内床下透過: 床板の高域減衰、低域シェルフ補強、座席下キャビティ共鳴 */
        this.listenLP.setLowpass(this.sr, 4700, 0.65);
        this.listenLowShelf.setLowShelf(this.sr, 145, 5.5, 0.75);
        this.listenBody.setPeaking(this.sr, 230, 1.15, 2.0);
        this.listenPresence.setPeaking(this.sr, 2050, 1.0, 1.8);
      } else if (mode === "underfloor") {
        /* 床下近接: 広帯域・直接放射の金属感に台車低域の量感を付加 */
        this.listenLP.setLowpass(this.sr, 11500, 0.707);
        this.listenLowShelf.setLowShelf(this.sr, 125, 3.0, 0.75);
        this.listenBody.setPeaking(this.sr, 300, 1.0, 0.8);
        this.listenPresence.setPeaking(this.sr, 2200, 1.0, 1.5);
      } else {
        /* 生加振力(デバッグ): フィルタバイパス相当 */
        this.listenLP.setLowpass(this.sr, 18000, 0.707);
        this.listenLowShelf.setLowShelf(this.sr, 120, 0, 0.75);
        this.listenBody.setPeaking(this.sr, 500, 1.0, 0);
        this.listenPresence.setPeaking(this.sr, 2000, 1.0, 0);
      }
    };

    MotorPhysicsEngine.prototype.setControl = function (speedKmh, torque, accKmhS, snapSpeed) {
      this.speedKmh = Math.max(0, speedKmh);
      this.torque = clamp(torque, -1, 1);
      this.accKmhS = accKmhS || 0;
      if (snapSpeed) {
        this.smSpeed = this.speedKmh;
      }
    };

    MotorPhysicsEngine.prototype.updateOverrides = function (patch) {
      var prevListen = this.overrides.listeningMode;
      for (var k in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, k)) {
          this.overrides[k] = patch[k];
        }
      }
      if (patch.listeningMode && patch.listeningMode !== prevListen) {
        this.configureListeningPath();
      }
    };

    /** 1ブロック(通常128サンプル)を物理計算して出力バッファへ書き込む */
    MotorPhysicsEngine.prototype.renderBlock = function (outL, outR) {
      var nSamples = outL.length;
      var mech = this.profile.mechanics;
      var inv = this.profile.inverter;
      var ov = this.overrides;
      var blockDt = nSamples * this.dt;

      /* 1. 車両力学から電気基本波・歯車・ファン周波数を更新 */
      var wheelCirc = Math.PI * (mech.wheel_diameter_mm / 1000);
      var wheelRps = (this.speedKmh / 3.6) / wheelCirc;
      var frTarget = wheelRps * mech.gear_ratio;

      /* 誘導電動機のすべり周波数(定出力域ではトルク維持のためすべりやや増大) */
      var slipBase = mech.rated_slip_hz || 1.45;
      var fieldWeak = this.speedKmh > 45 ? (1 + 0.35 * clamp((this.speedKmh - 45) / 60, 0, 1)) : 1.0;
      var slipHz = this.torque * slipBase * fieldWeak;
      var f1Target = Math.max(0, frTarget * mech.pole_pairs + slipHz);
      if (Math.abs(this.torque) > 0.03 && this.speedKmh < 1.0) {
        /* 起動瞬間(0 km/h)のすべり励磁下限 */
        f1Target = Math.max(f1Target, Math.abs(slipHz));
      }

      /* 2. インバータ変調計画の評価 */
      var plan = evaluateInverterPlan(this.profile, f1Target, this.speedKmh, this.torque, ov);

      /* ランダムキャリア揺らぎ(設定値が0なら完全に静止) */
      var randW = ov.randomCarrierHz != null ? ov.randomCarrierHz : (inv.random_width_hz || 0);
      if (randW > 0.5 && plan.mode === "async") {
        this.randTimer -= blockDt;
        if (this.randTimer <= 0) {
          this.randTimer = 0.045;
          this.randFcTarget = this.rng() * randW * 0.5;
        }
        this.randFcOffset += (this.randFcTarget - this.randFcOffset) * (1 - Math.exp(-blockDt / 0.025));
      } else {
        this.randFcOffset *= 0.85;
      }

      this.fr = frTarget;
      this.f1 = f1Target;
      this.fg = frTarget * mech.pinion_teeth;
      this.fc = plan.fc + this.randFcOffset;
      this.modIndex = plan.modIndex;
      this.mode = plan.mode;
      var coastLevel = ov.coastMotorGain != null ? clamp(ov.coastMotorGain, 0, 1) : 0.42;
      var isDriven = Math.abs(this.torque) > 0.03 && (this.speedKmh > 0.05 || Math.abs(this.torque) > 0.06);
      var isCoasting = !isDriven && this.speedKmh > 0.4;
      this.modeLabel = !isDriven
        ? (this.speedKmh > 0.4 ? (coastLevel > 0.001 ? "惰行(" + plan.modeLabel + ")" : "惰行(ゲートブロック)") : "停止")
        : plan.modeLabel;

      /* ゲートエンベロープ（惰行時も設定値に応じて励磁を維持し、停車時は0へ収束） */
      var gateActive = isDriven
        ? 1.0
        : (isCoasting && coastLevel > 0.001 ? smoothstep(0.4, 2.5, this.speedKmh) : 0.0);

      /* 歯車摩擦・冷却ファン・転動音共振のブロック更新 */
      var fgSafe = clamp(this.fg, 30, 8000);
      this.gearFricBP.setBandpassPeak(this.sr, clamp(fgSafe * 1.4 + 350, 200, 6500), 2.2);
      this.fanDuctBP.setBandpassPeak(this.sr, clamp(240 + frTarget * 11.5, 160, 2600), 1.3);
      var fanBlades = mech.fan_blades || 12;
      this.fanBpfBP.setBandpassPeak(this.sr, clamp(frTarget * fanBlades, 60, 4000), 6.0);
      var vRatio = clamp(this.speedKmh / (mech.max_speed_kmh || 120), 0, 1.2);
      this.railLowBP.setBandpassPeak(this.sr, clamp(75 + vRatio * 115, 65, 220), 0.90);
      this.railMidBP.setBandpassPeak(this.sr, clamp(300 + vRatio * 520, 260, 950), 0.85);
      this.railModTimer -= blockDt;
      if (this.railModTimer <= 0) {
        this.railModTimer = 0.14;
        this.railModTarget = this.rng();
      }
      this.railMod += (this.railModTarget - this.railMod) * (1 - Math.exp(-blockDt / 0.12));
      var railModGain = 1.0 + 0.14 * this.railMod;

      /* 磁束積分器の係数(コーナー周波数4.5Hz、基底周波数で振幅~1.0正規化) */
      var fCorner = 4.5;
      var aPsi = Math.exp(-TWO_PI * fCorner * this.hdt);
      var gPsi = TWO_PI * (inv.sync_start_f1_hz || 62) * this.hdt;

      /* マクスウェル応力DCカット係数(25Hz) */
      var dcAlpha = 1 - Math.exp(-TWO_PI * 25 * this.hdt);

      var rotorSlots = mech.rotor_slots || 28;
      var satK = Math.max(0.01, ov.saturation);
      var satInv = 1 / Math.tanh(satK);
      var slotDepth = ov.muteSlot ? 0 : ov.slotDepth;
      var useSvpwm = ov.modulationScheme !== "spwm";
      var rawDebug = ov.listeningMode === "raw";

      var os = this.oversample;
      var hdt = this.hdt;
      var dt = this.dt;

      /* サンプルごとの平滑係数 */
      var alphaCtrl = 1 - Math.exp(-dt / 0.018);
      var alphaGate = 1 - Math.exp(-dt / (gateActive > this.gateEnv ? 0.022 : 0.035));

      /* 補助電源(SIV)設定と係数 */
      var sivCfg = this.profile.siv || {};
      var sivOutHz = sivCfg.out_freq_hz != null ? sivCfg.out_freq_hz : 50;
      var sivFcBase = sivCfg.carrier_hz != null ? sivCfg.carrier_hz : 7500;
      var sivMod = sivCfg.mod_index != null ? sivCfg.mod_index : 0.85;
      var sivJitterHz = sivCfg.jitter_hz != null ? sivCfg.jitter_hz : 15;
      var sivLpfHz = sivCfg.lpf_cutoff_hz != null ? sivCfg.lpf_cutoff_hz : 1140;
      var sivHumLv = sivCfg.hum_level != null ? sivCfg.hum_level : 0.45;
      var sivPwmLv = sivCfg.pwm_level != null ? sivCfg.pwm_level : 0.35;
      var sivNoiseLv = sivCfg.noise_level != null ? sivCfg.noise_level : 0.02;
      var sivGain = ov.sivGain != null ? ov.sivGain : 0.05;
      var sivActive = (!ov.muteSiv && sivGain > 0.0001) ? 1.0 : 0.0;
      var alphaSivEnv = 1 - Math.exp(-dt / 0.025);
      var alphaSivJitter = 1 - Math.exp(-TWO_PI * 235 * dt);
      var alphaSivLpf = 1 - Math.exp(-TWO_PI * sivLpfHz * dt);

      for (var n = 0; n < nSamples; n++) {
        this.smFc += (this.fc - this.smFc) * alphaCtrl;
        this.smMod += (this.modIndex - this.smMod) * alphaCtrl;
        this.smF1 += (this.f1 - this.smF1) * alphaCtrl;
        this.smFr += (this.fr - this.smFr) * alphaCtrl;
        this.smTq += (this.torque - this.smTq) * alphaCtrl;
        this.smSpeed += (this.speedKmh - this.smSpeed) * alphaCtrl;
        this.gateEnv += (gateActive - this.gateEnv) * alphaGate;
        this.sivEnv += (sivActive - this.sivEnv) * alphaSivEnv;

        var sivRunning = this.sivEnv > 0.0001 || sivActive > 0;
        var sivPwmAcc = 0;
        if (sivRunning) {
          this.sivJitter += alphaSivJitter * (this.sivRng() * sivJitterHz - this.sivJitter);
        }
        var sivFcNow = sivFcBase + this.sivJitter;

        var f0Dec = 0;
        var f4Dec = 0;
        var f1Now = this.smF1;
        var fcNow = this.smFc;
        var frNow = this.smFr;
        var modNow = this.smMod;
        var tqAbs = Math.abs(this.smTq);
        var gate = this.gateEnv;
        var isSync = (this.mode === "wide_3p" || this.mode === "one_pulse" || this.mode === "sync_9p");
        var pRatio = plan.pulseRatio;

        /* === 4倍オーバーサンプリング内部物理ループ(192kHz) === */
        for (var k = 0; k < os; k++) {
          if (sivRunning) {
            this.phaseSivOut += sivOutHz * hdt;
            if (this.phaseSivOut >= 1) this.phaseSivOut -= Math.floor(this.phaseSivOut);
            this.phaseSivFc += sivFcNow * hdt;
            if (this.phaseSivFc >= 1) this.phaseSivFc -= Math.floor(this.phaseSivFc);
            var sivRef = sivMod * Math.sin(TWO_PI * this.phaseSivOut);
            var sivCar = triangleWave(this.phaseSivFc);
            var sivD = sivRef - sivCar;
            var sivSw = !this.sivInit ? (sivD >= 0 ? 1 : 0) : areaAveragedSwitch(this.prevSivD, sivD);
            this.prevSivD = sivD;
            this.sivInit = true;
            sivPwmAcc += (2 * sivSw - 1) - sivRef;
          }
          this.phaseF1 += f1Now * hdt;
          if (this.phaseF1 >= 1) this.phaseF1 -= Math.floor(this.phaseF1);

          this.phaseFr += frNow * hdt;
          if (this.phaseFr >= 1) this.phaseFr -= Math.floor(this.phaseFr);

          if (!isSync) {
            this.phaseFc += fcNow * hdt;
            if (this.phaseFc >= 1) this.phaseFc -= Math.floor(this.phaseFc);
          } else if (pRatio > 0) {
            /* 同期モード: 三角波位相を基本波位相へ厳密に位相同期 */
            this.phaseFc = (this.phaseF1 * pRatio) % 1;
          }

          /* 3相電圧指令波形 */
          var th = TWO_PI * this.phaseF1;
          var ua = Math.sin(th);
          var ub = Math.sin(th - TWO_PI / 3);
          var uc = Math.sin(th - (2 * TWO_PI) / 3);

          var ra, rb, rc;
          if (this.mode === "one_pulse") {
            /* 1パルス矩形波: 指令を大きな振幅にしてゼロ交差で厳密に積分平均スイッチング */
            ra = ua * 20;
            rb = ub * 20;
            rc = uc * 20;
          } else {
            if (useSvpwm && !isSync) {
              /* 空間ベクトル変調(min-maxゼロ相注入) */
              var umax = ua > ub ? (ua > uc ? ua : uc) : (ub > uc ? ub : uc);
              var umin = ua < ub ? (ua < uc ? ua : uc) : (ub < uc ? ub : uc);
              var vz = -0.5 * (umax + umin);
              ra = modNow * (ua + vz);
              rb = modNow * (ub + vz);
              rc = modNow * (uc + vz);
            } else if (this.mode === "wide_3p") {
              /* 広域3パルス: 3*f1三角波との過変調比較(ノッチ幅が連続的にゼロへ収束) */
              ra = modNow * ua;
              rb = modNow * ub;
              rc = modNow * uc;
            } else {
              ra = modNow * ua;
              rb = modNow * ub;
              rc = modNow * uc;
            }
          }

          /* 搬送波(1パルス時は0固定で厳密な矩形波ゼロ交差になる) */
          var car = this.mode === "one_pulse" ? 0 : triangleWave(this.phaseFc);

          var da = ra - car;
          var db = rb - car;
          var dc = rc - car;

          var sa, sb, sc;
          if (!this.pwmInit) {
            sa = da >= 0 ? 1 : 0;
            sb = db >= 0 ? 1 : 0;
            sc = dc >= 0 ? 1 : 0;
            this.pwmInit = true;
          } else {
            sa = areaAveragedSwitch(this.prevDa, da);
            sb = areaAveragedSwitch(this.prevDb, db);
            sc = areaAveragedSwitch(this.prevDc, dc);
          }
          this.prevDa = da; this.prevDb = db; this.prevDc = dc;

          /* ゲートブロック時は中性状態(電圧0)へ滑らかに収束 */
          var va = ((2 * sa - sb - sc) / 3) * gate;
          var vb = ((sb - sc) * SQRT3_INV) * gate;

          /* αβ固定子空隙磁束の積分 */
          this.psiA = aPsi * this.psiA + gPsi * va;
          this.psiB = aPsi * this.psiB + gPsi * vb;

          /* B-H鉄心磁気飽和 */
          var bA = Math.tanh(satK * this.psiA) * satInv;
          var bB = Math.tanh(satK * this.psiB) * satInv;

          /* 回転子スロットパーミアンス脈動(低速時は自然にフェード) */
          if (slotDepth > 0.0001) {
            var slotSpeedScale = clamp(this.smSpeed / 12, 0, 1);
            var perm = 1 + slotDepth * slotSpeedScale * Math.cos(TWO_PI * rotorSlots * this.phaseFr);
            bA *= perm;
            bB *= perm;
          }

          /* マクスウェル応力(半径方向電磁加振力) */
          var rawF0 = bA * bA + bB * bB;
          var rawF4c = bA * bA - bB * bB;
          var rawF4s = 2 * bA * bB;

          /* DC成分除去(振動音に寄与するのは交流変動分のみ) */
          this.dcF0 += (rawF0 - this.dcF0) * dcAlpha;
          this.dcF4c += (rawF4c - this.dcF4c) * dcAlpha;
          this.dcF4s += (rawF4s - this.dcF4s) * dcAlpha;

          var acF0 = rawF0 - this.dcF0;
          /* 空間4節モード(cos/sinの合成放射) */
          var acF4 = 0.7071 * ((rawF4c - this.dcF4c) + 0.55 * (rawF4s - this.dcF4s));

          /* トルク負荷による磁歪・電磁力実効ゲイン（惰行維持時は最小負荷係数を滑らかに確保） */
          var baseLoad = coastLevel > 0.001 ? coastLevel : 0.30;
          var loadScale = baseLoad + (1.0 - baseLoad) * tqAbs;
          f0Dec = this.decF0.process(acF0 * loadScale);
          f4Dec = this.decF4.process(acF4 * loadScale);

          if (k === os - 1) {
            this.lastVa = va;
            this.lastBa = bA;
            this.lastF0 = acF0;
          }
        }

        /* デバッグオシロ用リングバッファへ記録 */
        this.scopeV[this.scopeIdx] = this.lastVa;
        this.scopeB[this.scopeIdx] = this.lastBa;
        this.scopeF[this.scopeIdx] = this.lastF0;
        this.scopeIdx = (this.scopeIdx + 1) & (this.scopeLen - 1);

        /* === 第4層: 音響放射・並列モーダル共振(48kHz) === */
        var motorAudio = 0;
        if (rawDebug) {
          var r0Raw = ov.muteR0 ? 0 : f0Dec * ov.r0Gain * 4.5;
          var r4Raw = ov.muteR4 ? 0 : f4Dec * ov.r4Gain * 2.2;
          motorAudio = r0Raw + r4Raw;
        } else {
          /* 呼吸モード(r=0): 加速度放射フィルタ + 並列モーダル共振 */
          if (!ov.muteR0) {
            var r0Exc = this.radF0.process(this.radF0Hp.process(f0Dec));
            var r0Out = r0Exc * 0.34;
            for (var m0 = 0; m0 < this.r0Modes.length; m0++) {
              r0Out += this.r0Modes[m0].filter.process(r0Exc) * this.r0Modes[m0].gain;
            }
            motorAudio += r0Out * ov.r0Gain * 4.4;
          }

          /* 楕円モード(r=2p): 加速度放射フィルタ + 並列モーダル共振 */
          if (!ov.muteR4) {
            var r4Exc = this.radF4.process(this.radF4Hp.process(f4Dec));
            var r4Out = r4Exc * 0.24;
            for (var m4 = 0; m4 < this.r4Modes.length; m4++) {
              r4Out += this.r4Modes[m4].filter.process(r4Exc) * this.r4Modes[m4].gain;
            }
            motorAudio += r4Out * ov.r4Gain * 2.1;
          }
        }

        /* === 平行カルダン歯車噛み合い物理モデル === */
        var gearAudio = 0;
        if (!ov.muteGear && this.smSpeed > 0.2) {
          var fgNow = frNow * mech.pinion_teeth;
          var dFg = clamp(fgNow * dt, 0, 0.45);
          this.phaseFg += dFg;
          if (this.phaseFg >= 1) this.phaseFg -= 1;

          /* 歯面噛み合い剛性の非対称パルス(トルクが大きいほど接触が硬く高次倍音が伸びる) */
          var duty = clamp(0.38 - 0.16 * tqAbs, 0.16, 0.42);
          var p = this.phaseFg;
          var pulse = (p < duty ? 1.0 : -1.0);
          pulse += polyBlep(p, dFg);
          var pShift = p - duty;
          if (pShift < 0) pShift += 1;
          pulse -= polyBlep(pShift, dFg);
          /* 基本噛み合い波と硬質パルスを合成し、回転周期frの微小偏心(8%)を乗せる */
          var toothWave = 0.58 * Math.sin(TWO_PI * p) + 0.42 * pulse;
          var ecc = 1.0 + 0.08 * Math.sin(TWO_PI * this.phaseFr);
          var fricNoise = this.gearFricBP.process(this.rng()) * (0.28 + 0.45 * tqAbs);

          var gearSpeedEnv = clamp(this.smSpeed / 14, 0, 1);
          var gearLoad = 0.45 + 0.55 * tqAbs;
          var gearExc = this.gearHP.process((toothWave * ecc * 0.34 + fricNoise * 0.22) * gearSpeedEnv * gearLoad);

          var gearOut = gearExc * 0.35;
          for (var mg = 0; mg < this.gearModes.length; mg++) {
            gearOut += this.gearModes[mg].filter.process(gearExc) * this.gearModes[mg].gain;
          }
          gearAudio = gearOut * ov.gearGain * 1.45;
        }

        /* === 自己通風冷却ファン(BPF + 空力ノイズ) === */
        var fanAudio = 0;
        if (!ov.muteFan && this.smSpeed > 1.0) {
          var vNorm = clamp(this.smSpeed / (mech.max_speed_kmh || 120), 0, 1.15);
          var fanEnv = Math.pow(vNorm, 1.65);
          var wNoise = this.rng();
          var duct = this.fanDuctBP.process(wNoise);
          var bpf = this.fanBpfBP.process(wNoise) * 0.35;
          fanAudio = this.fanLP.process(duct + bpf) * fanEnv * ov.fanGain * 1.65;
        }

        /* === 車輪・レール転動走行音(低域振動 + 中域転動ノイズ) === */
        var railAudio = 0;
        var railGain = ov.railGain != null ? ov.railGain : 0.65;
        if (!ov.muteRail && railGain > 0.0001 && this.smSpeed > 0.3) {
          var rSpeed = clamp(this.smSpeed / (mech.max_speed_kmh || 120), 0, 1.2);
          var rFade = smoothstep(0.3, 8.0, this.smSpeed);
          var rEnv = rFade * (0.18 + 0.82 * Math.pow(rSpeed, 1.25));
          var rNoise = this.rng();
          var rRumble = this.railRumbleLP.process(rNoise) * 3.8;
          var rLow = this.railLowBP.process(rNoise) * 2.75;
          var rMid = this.railMidBP.process(rNoise) * 1.25;
          railAudio = this.railAirLP.process(rRumble + rLow + rMid) * rEnv * railModGain * railGain * 1.65;
        }

        /* === 補助電源(SIV)ノイズ(磁歪音 + PWMスイッチング音 + 暗騒音) === */
        var sivAudio = 0;
        if (sivRunning) {
          this.sivLpfY += alphaSivLpf * (sivPwmAcc * 0.25 - this.sivLpfY);
          var sivPwmNorm = this.sivLpfY * 2.743;
          var sivHumTh = TWO_PI * 2 * this.phaseSivOut;
          var sivHumRaw = 0;
          var sivAmp = 1.0;
          for (var hk = 1; hk <= 6; hk++) {
            sivHumRaw += sivAmp * Math.sin(hk * sivHumTh);
            sivAmp *= 0.55;
          }
          var sivHumNorm = sivHumRaw * 0.6767;
          var sivNoise = this.sivRng() * 1.73205;
          var sivMix = (sivHumLv * sivHumNorm + sivPwmLv * sivPwmNorm + sivNoiseLv * sivNoise) * 1.14;
          sivAudio = sivMix * this.sivEnv * sivGain;
        }

        /* === 合算・聴取位置伝搬・ソフトリミッタ === */
        var sum = motorAudio + gearAudio + fanAudio + railAudio + sivAudio;
        if (!rawDebug) {
          sum = this.listenPresence.process(
            this.listenBody.process(
              this.listenLowShelf.process(
                this.listenLP.process(sum)
              )
            )
          );
        }
        sum = this.outHP.process(sum) * ov.masterGain;

        /* 厳密に±0.95以内へ収めるソフトリミッタ（±1.0超過によるOS/DACクリップを防止） */
        var limited = 0.95 * Math.tanh(sum / 0.95);
        outL[n] = limited;
        if (outR) outR[n] = limited;
      }
    };

    MotorPhysicsEngine.prototype.getTelemetry = function () {
      var v = new Float32Array(this.scopeLen);
      var b = new Float32Array(this.scopeLen);
      var f = new Float32Array(this.scopeLen);
      var idx = this.scopeIdx;
      var len = this.scopeLen;
      for (var i = 0; i < len; i++) {
        var j = (idx + i) & (len - 1);
        v[i] = this.scopeV[j];
        b[i] = this.scopeB[j];
        f[i] = this.scopeF[j];
      }
      return {
        speedKmh: this.speedKmh,
        accKmhS: this.accKmhS,
        torque: this.torque,
        fr: this.fr,
        f1: this.f1,
        fc: this.fc,
        fg: this.fg,
        modIndex: this.modIndex,
        mode: this.mode,
        modeLabel: this.modeLabel,
        gateEnv: this.gateEnv,
        scopeV: v,
        scopeB: b,
        scopeF: f
      };
    };

    /**
     * 列車縦方向力学(E231系1000番台 3領域引張力曲線 + Davis走行抵抗 + 回生協調ブレーキ)
     * 14段マスコン: notchIndex 0..7 = B8..B1, 8 = N, 9..13 = P1..P5
     */
    function computeResistanceDecel(mech, vKmh) {
      if (vKmh <= 0.001) return 0;
      var res = mech.resistance || { a_kgf_t: 1.45, b_kgf_t_per_kmh: 0.0197, c_kgf_t_per_kmh2: 0.00031, kgf_t_per_kmhs: 30.9 };
      var rKgfT = res.a_kgf_t + res.b_kgf_t_per_kmh * vKmh + res.c_kgf_t_per_kmh2 * vKmh * vKmh;
      var lowSpeedBreakaway = vKmh < 1.5 ? 0.08 * (1 - vKmh / 1.5) : 0;
      return rKgfT / (res.kgf_t_per_kmhs || 30.9) + lowSpeedBreakaway;
    }

    /** フルノッチ(P5)時のモーター最大引張加速度 [km/h/s] (走行抵抗差し引き前) */
    function maxMotorAccelAtSpeed(mech, vKmh) {
      var a0 = mech.accel_kmh_s || 2.3;
      var v1 = mech.base_speed_kmh || 45;
      var v2 = mech.char_speed_kmh || 75;
      /* 起動時の走行抵抗を補償して実効2.3km/h/sが出るモーター出力基準 */
      var aMotor0 = a0 + computeResistanceDecel(mech, 10);
      if (vKmh <= v1) {
        return { accel: aMotor0, regime: "定トルク域" };
      }
      if (vKmh <= v2) {
        return { accel: aMotor0 * (v1 / vKmh), regime: "定出力域" };
      }
      var r2 = v2 / vKmh;
      return { accel: aMotor0 * (v1 / v2) * r2 * r2, regime: "特性域" };
    }

    /**
     * ノッチまたは目標速度から、次ステップの目標加速度・電気トルク・運転領域を算出
     * @param {object} profile 車両プロファイル
     * @param {object} state { mode: 'gps'|'direct'|'notch', v, target, notchIdx, holdLoad }
     */
    function evaluateTractionCommand(profile, state) {
      var mech = profile.mechanics;
      var maxV = mech.max_speed_kmh || 120;
      var v = clamp(state.v, 0, maxV);
      var resDecel = computeResistanceDecel(mech, v);
      var motorCap = maxMotorAccelAtSpeed(mech, v);
      var maxBrake = mech.max_service_decel_kmh_s || 4.2;
      var regenMax = mech.regen_max_equiv_kmh_s || 2.8;
      var regenHi = mech.regen_fade_hi_kmh || 6.0;
      var regenLo = mech.regen_fade_lo_kmh || 1.5;

      var desiredAcc = 0;
      var desiredTorque = 0;
      var regime = v > 0.3 ? "惰行" : "停止";

      if (state.mode === "gps") {
        var targetGps = clamp(state.target || 0, 0, maxV);
        var errGps = targetGps - v;
        var holdTq = clamp(resDecel / Math.max(0.25, motorCap.accel) + 0.30, 0.32, 0.55);

        if (v < 0.15 && targetGps < 0.15) {
          desiredAcc = 0;
          desiredTorque = 0;
          regime = "停止";
        } else if (Math.abs(errGps) < 0.15) {
          /* 目標速度到達・維持中もゲート遮断せずモーター音を鳴らし続ける */
          desiredAcc = 0;
          desiredTorque = holdTq;
          regime = "速度維持";
        } else if (errGps > 0) {
          var reqMotorAccGps = clamp(errGps * 0.65 + resDecel, 0, motorCap.accel);
          desiredAcc = reqMotorAccGps - resDecel;
          desiredTorque = clamp(Math.max(reqMotorAccGps / Math.max(0.2, motorCap.accel), holdTq), 0, 1);
          regime = motorCap.regime;
        } else {
          var reqBrakeGps = clamp(-errGps * 0.75, 0, maxBrake);
          desiredAcc = -(reqBrakeGps + resDecel);
          var rFadeGps = smoothstep(regenLo, regenHi, v);
          var hiRegenGps = v > 75 ? (75 / v) : 1.0;
          var elecGps = Math.min(reqBrakeGps, regenMax * hiRegenGps);
          if (rFadeGps > 0.05) {
            desiredTorque = -clamp(Math.max(elecGps / regenMax, 0.22), 0, 1) * rFadeGps;
            regime = "回生制動";
          } else if (targetGps >= 0.3) {
            desiredTorque = holdTq;
            regime = "速度維持";
          } else {
            desiredTorque = 0;
            regime = "空気制動";
          }
        }
      } else if (state.mode === "direct") {
        var err = state.target - v;
        if (Math.abs(err) < 0.08) {
          if (state.holdLoad && v > 1.0) {
            desiredAcc = 0;
            desiredTorque = clamp(resDecel / Math.max(0.25, motorCap.accel) + 0.28, 0.25, 0.55);
            regime = motorCap.regime + "(保持)";
          } else {
            desiredAcc = 0;
            desiredTorque = 0;
            regime = v > 0.3 ? "惰行" : "停止";
          }
        } else if (err > 0) {
          var reqMotorAcc = clamp(err * 0.65 + resDecel, 0, motorCap.accel);
          desiredAcc = reqMotorAcc - resDecel;
          desiredTorque = clamp(reqMotorAcc / Math.max(0.2, motorCap.accel), 0, 1);
          regime = motorCap.regime;
        } else {
          var reqBrake = clamp(-err * 0.75, 0, maxBrake);
          desiredAcc = -(reqBrake + resDecel);
          var rFade = smoothstep(regenLo, regenHi, v);
          var highSpeedRegenCap = v > 75 ? (75 / v) : 1.0;
          var elecBrake = Math.min(reqBrake, regenMax * highSpeedRegenCap);
          desiredTorque = -clamp(elecBrake / regenMax, 0, 1) * rFade;
          regime = rFade > 0.05 ? "回生制動" : "空気制動";
        }
        if (v < 0.15 && state.target < 0.15) {
          desiredAcc = 0;
          desiredTorque = 0;
          regime = "停止";
        }
      } else {
        /* 14段マスコン: 0..7=B8..B1, 8=N, 9..13=P1..P5 */
        var idx = clamp(Math.round(state.notchIdx), 0, 13);
        if (idx > 8) {
          var pNotches = mech.power_notches || [
            { torque_ratio: 0.36, balance_kmh: 18 },
            { torque_ratio: 0.56, balance_kmh: 48 },
            { torque_ratio: 0.76, balance_kmh: 85 },
            { torque_ratio: 0.90, balance_kmh: 112 },
            { torque_ratio: 1.00, balance_kmh: 125 }
          ];
          var pn = pNotches[idx - 9] || pNotches[pNotches.length - 1];
          /* 均衡速度へ近づくとなめらかにトルクが絞られる(実車E231のP1〜P4速度特性、P5は特性曲線そのまま) */
          var balV = pn.balance_kmh;
          var speedTaper = 1.0;
          if (balV != null) {
            var taperWindow = Math.max(6, balV * 0.20);
            speedTaper = 1.0 - smoothstep(balV - taperWindow, balV + 2.0, v);
          }
          /* 最高速度リミッタ(120km/h) */
          var maxCap = 1.0 - smoothstep(maxV - 2.0, maxV + 0.5, v);
          var motorAcc = motorCap.accel * pn.torque_ratio * speedTaper * maxCap;
          desiredAcc = motorAcc - resDecel;
          /* 均衡速度に達したら走行抵抗と釣り合う微小トルクのみ維持 */
          if (balV != null && v >= balV - 0.5 && speedTaper < 0.05) {
            desiredAcc = 0;
            desiredTorque = clamp(resDecel / Math.max(0.25, motorCap.accel), 0.05, 0.30);
            regime = "均衡維持";
          } else {
            desiredTorque = clamp((motorAcc / Math.max(0.2, motorCap.accel)), 0, 1);
            regime = motorCap.regime;
          }
          if (v >= maxV && desiredAcc > 0) desiredAcc = 0;
        } else if (idx < 8) {
          /* B1(idx=7) .. B8(idx=0) */
          var bStep = 8 - idx; // 1..8
          var cmdDecel = maxBrake * (bStep / 8);
          desiredAcc = v > 0.02 ? -(cmdDecel + resDecel) : 0;
          var fade = smoothstep(regenLo, regenHi, v);
          var hiCap = v > 75 ? (75 / v) : 1.0;
          var elec = Math.min(cmdDecel, regenMax * hiCap);
          desiredTorque = v > 0.05 ? -clamp(elec / regenMax, 0, 1) * fade : 0;
          regime = v <= 0.05 ? "停車(制動)" : (fade > 0.05 ? "回生協調 B" + bStep : "空気制動 B" + bStep);
        } else {
          /* N(切): 走行抵抗のみで自然減速 */
          desiredAcc = v > 0.02 ? -resDecel : 0;
          desiredTorque = 0;
          regime = v > 0.3 ? "惰行" : "停止";
        }
      }

      return {
        desiredAcc: desiredAcc,
        desiredTorque: desiredTorque,
        resistanceDecel: resDecel,
        regime: regime
      };
    }

    /**
     * 第1層車両縦方向力学を1ステップ進める。
     * メインスレッド(rAF)とオーディオスレッド(AudioWorklet)で同一の数式を共有する。
     * @param {object} profile 車両プロファイル
     * @param {object} vehicleState { v, acc, torque, regime } (in-place更新)
     * @param {object} inputState { mode, target, notchIdx, timeScale, holdLoad }
     * @param {number} dtReal 実経過時間 [s]
     */
    function stepVehicleDynamics(profile, vehicleState, inputState, dtReal) {
      var mech = (profile && profile.mechanics) || {};
      var inv = (profile && profile.inverter) || {};
      var mv = mech.max_speed_kmh || 120;
      var scale = inputState.mode === "gps" ? 1 : (inputState.timeScale || 1);
      var dt = Math.min(Math.max(dtReal || 0, 0), 0.05) * scale;
      if (dt <= 0) return vehicleState;

      var cmd = evaluateTractionCommand(profile, {
        mode: inputState.mode,
        v: vehicleState.v,
        target: inputState.target,
        notchIdx: inputState.notchIdx,
        holdLoad: !!inputState.holdLoad
      });

      var aAcc = 1 - Math.exp(-dt / 0.28);
      vehicleState.acc += (cmd.desiredAcc - vehicleState.acc) * aAcc;

      var jerkTau = (inv.jerk_tau_ms ? inv.jerk_tau_ms : 80) / 1000;
      var aTq = 1 - Math.exp(-dt / jerkTau);
      vehicleState.torque += (cmd.desiredTorque - vehicleState.torque) * aTq;

      vehicleState.v = clamp(vehicleState.v + vehicleState.acc * dt, 0, mv);
      if (vehicleState.v <= 0.001 && vehicleState.acc < 0) {
        vehicleState.v = 0;
        vehicleState.acc = 0;
      }
      if (vehicleState.v >= mv && vehicleState.acc > 0) {
        vehicleState.v = mv;
        vehicleState.acc = 0;
      }
      vehicleState.regime = cmd.regime;
      return vehicleState;
    }

    return {
      MotorPhysicsEngine: MotorPhysicsEngine,
      evaluateInverterPlan: evaluateInverterPlan,
      computeResistanceDecel: computeResistanceDecel,
      maxMotorAccelAtSpeed: maxMotorAccelAtSpeed,
      evaluateTractionCommand: evaluateTractionCommand,
      stepVehicleDynamics: stepVehicleDynamics
    };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = createPhysicsKernel();
    module.exports.createPhysicsKernel = createPhysicsKernel;
  } else {
    root.createPhysicsKernel = createPhysicsKernel;
    root.PhysicsKernel = createPhysicsKernel();
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
