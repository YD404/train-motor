/**
 * 鉄道モーター音 物理モデリングDSPカーネル（E231系1000番台 逆コンパイル改修版）
 *
 * 主な物理モデル:
 * 1. 3相2レベルIGBTインバータ(積分平均PWM・4倍オーバーサンプリング)
 *    - 日立H2I-2(SC59A) 実測線形墜落(1050→670Hz)＋急上昇(→1750Hz)＋力行/回生非対称シフト
 *    - 日立「広域3パルス」同期3倍三角波過変調(1.08→2.04)による無衝撃1パルス移行
 *    - 惰行ゲートブロック時の回転子残留磁束減衰（時定数切替）
 * 2. 誘導電動機(MT73) αβ空隙磁束、B-H磁気飽和、回転子スロット高調波(Z2*fr ± 2*f1)、
 *    マクスウェル応力(r=0呼吸 / r=2p楕円)＋並列モーダル共振バンク
 * 3. 1C4M 2台車並列駆動(車輪径摩耗差±0.2%)による歯車噛み合い音(fg, 2fg, 大歯車軸fw側帯波)
 * 4. 床下地面反射コムフィルタ(3.4ms)＋前後台車遅延差＋4タップ車内初期反射によるステレオ拡散音場
 *
 * 外部依存を持たない単一ファクトリ関数として実装しており、
 * Node.jsでのオフライン検証とブラウザのAudioWorklet(Blob読込)の両方で同一演算を実行可能。
 */
(function (root) {
  "use strict";

  function createPhysicsKernel() {
    var TWO_PI = Math.PI * 2;
    var SQRT3_INV = 1 / Math.sqrt(3);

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

    /** 三角波関数: phase in [0, 1) -> [-1, 1] */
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
        return 1.0 - (-d0 / (d1 - d0));
      }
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

      /* 力行・回生の一次抵抗降下差による等価電圧シフト（変調率ベース遷移の近似） */
      var shiftMot = inv.motoring_f1_shift_hz != null ? inv.motoring_f1_shift_hz : 1.8;
      var shiftReg = inv.regen_f1_shift_hz != null ? inv.regen_f1_shift_hz : -1.4;
      var f1Eff = Math.max(0, f1Abs + (torque >= 0 ? shiftMot * torque : shiftReg * Math.abs(torque)));

      var m0 = inv.boost_mod != null ? inv.boost_mod : 0.055;
      var mLinMax = overrides.modulationScheme === "spwm" ? 0.98 : 1.12;
      var loadFlux = 0.82 + 0.18 * Math.abs(torque);

      var mode = "async";
      var modeLabel = "非同期";
      var fc = baseFc;
      var modIndex = m0;
      var pulseRatio = 0;

      if (f9p > 0 && f1Eff >= f9p && f1Eff < fSync) {
        mode = "sync_9p";
        modeLabel = "同期 9パルス";
        pulseRatio = 9;
        fc = 9 * f1Abs;
        var r9 = clamp(f1Eff / Math.max(1, fSync), 0, 1);
        modIndex = clamp(lerp(m0, mLinMax, r9), m0, mLinMax) * loadFlux;
      } else if (f1Eff < fSync) {
        mode = "async";
        var rAsync = clamp(f1Eff / Math.max(1, fSync), 0, 1);
        modIndex = clamp(lerp(m0, mLinMax, rAsync), m0, mLinMax) * loadFlux;

        if (inv.carrier_table && inv.carrier_table.length > 0) {
          var tbl = inv.carrier_table;
          fc = tbl[tbl.length - 1].fc_hz;
          modeLabel = "非同期(音階キャリア)";
          for (var i = 0; i < tbl.length; i++) {
            if (f1Eff <= tbl[i].max_f1_hz) {
              fc = tbl[i].fc_hz;
              modeLabel = tbl[i].label || "非同期";
              break;
            }
          }
        } else if (inv.crash) {
          /* 日立SC59A 墜落キャリア軌跡: 実測準拠のほぼ線形な下降(約-42.5Hz/s)→急上昇(→1750Hz) */
          var cr = inv.crash;
          var sF1 = cr.start_f1_hz;
          var bF1 = cr.bottom_f1_hz;
          var pFc = cr.peak_fc_hz;
          if (f1Eff <= sF1) {
            fc = baseFc;
            modeLabel = "非同期(定常)";
          } else if (f1Eff <= bF1) {
            var u = clamp((f1Eff - sF1) / Math.max(0.5, bF1 - sF1), 0, 1);
            var blendD = 0.85 * u + 0.15 * smoothstep(0, 1, u);
            fc = lerp(baseFc, Math.min(bottomFc, baseFc), blendD);
            modeLabel = torque < -0.05 ? "非同期(墜落逆行)" : "非同期(墜落下降)";
          } else {
            var w = clamp((f1Eff - bF1) / Math.max(0.5, fSync - bF1), 0, 1);
            /* 底を抜けてから後半にかけて鋭く駆け上がる日立H2I-2特有の急上昇 */
            var blendU = 0.35 * w + 0.65 * w * w;
            fc = lerp(Math.min(bottomFc, baseFc), pFc, blendU);
            modeLabel = torque < -0.05 ? "非同期(急下降)" : "非同期(急上昇)";
          }
        } else {
          fc = baseFc;
          modeLabel = "非同期";
        }
      } else if (f1Eff < f1p) {
        /* 日立 広域3パルス制御: 3*f1の同期三角波に対し過変調率1.08→2.04へ連続拡大して1パルスへ移行 */
        mode = "wide_3p";
        modeLabel = "同期 広域3パルス";
        pulseRatio = 3;
        fc = 3 * f1Abs;
        var p3 = clamp((f1Eff - fSync) / Math.max(1, f1p - fSync), 0, 1);
        modIndex = lerp(1.08, 2.04, Math.pow(p3, 0.85));
      } else {
        /* 同期 1パルス(矩形波・6ステップ運転) */
        mode = "one_pulse";
        modeLabel = "同期 1パルス";
        pulseRatio = 1;
        fc = f1Abs;
        modIndex = 2.5;
      }

      var syncBlend = smoothstep(fSync - 1.2, fSync + 1.2, f1Eff);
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

      /* デバッグ・実験用オーバーライド(実車重低音・走行ノイズ・逆コンパイル制御の統合既定値) */
      this.overrides = {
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
      };

      /* 連続位相アキュムレータ */
      this.phaseF1 = 0;
      this.phaseFc = 0;
      this.phaseFr = 0;
      this.phaseFg1 = 0;
      this.phaseFg2 = 0.37;
      this.phaseFw = 0;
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

      /* 1ステップ前のPWM比較差分(積分平均用) */
      this.prevDa = 0; this.prevDb = 0; this.prevDc = 0;
      this.pwmInit = false;

      /* 固定子空隙磁束状態(αβ2相) */
      this.psiA = 0;
      this.psiB = 0;
      this.randFcOffset = 0;
      this.randFcTarget = 0;
      this.randTimer = 0;

      /* マクスウェル応力DCカット */
      this.dcF0 = 0;
      this.dcF4c = 0;
      this.dcF4s = 0;

      /* オーバーサンプリング間引きLPF */
      this.decF0 = new Decimator4();
      this.decF4 = new Decimator4();
      this.decF0.configure(this.highSr, Math.min(18500, this.sr * 0.42));
      this.decF4.configure(this.highSr, Math.min(18500, this.sr * 0.42));

      /* 放射効率(力→加速度→音圧): 円筒殻の音響ショート効果 */
      this.radF0 = new Biquad();
      this.radF0Hp = new Biquad();
      this.radF4 = new Biquad();
      this.radF4Hp = new Biquad();
      this.radF0.setHighShelf(this.sr, 1280, 14.5, 0.55);
      this.radF0Hp.setHighpass(this.sr, 165, 0.65);
      this.radF4.setHighShelf(this.sr, 950, 10.0, 0.55);
      this.radF4Hp.setHighpass(this.sr, 85, 0.65);

      /* 空間モード別・並列モーダル共振バンク */
      this.r0Modes = [];
      this.r4Modes = [];
      this.gearModes = [];

      /* 歯車摩擦・冷却ファン・車輪レール転動音用フィルタ */
      this.gearFricBP = new Biquad();
      this.gearHP = new Biquad();
      this.gearHP.setHighpass(this.sr, 85, 0.707);
      this.fanDuctBP = new Biquad();
      this.fanBpfBP = new Biquad();
      this.fanLP = new Biquad();
      this.fanLP.setLowpass(this.sr, 2700, 0.7);
      this.railRumbleLP = new Biquad();
      this.railRumbleLP.setLowpass(this.sr, 130, 0.85);
      this.railLowBP = new Biquad();
      this.railMidBP = new Biquad();
      this.railAirLP = new Biquad();
      this.railAirLP.setLowpass(this.sr, 2400, 0.707);
      this.railMod = 0;
      this.railModTarget = 0;
      this.railModTimer = 0;

      /* 聴取位置伝搬フィルタ(L/R 独立ステレオ処理) */
      this.listenLP_L = new Biquad();
      this.listenLowShelf_L = new Biquad();
      this.listenBody_L = new Biquad();
      this.listenPresence_L = new Biquad();
      this.outHP_L = new Biquad();
      this.outHP_L.setHighpass(this.sr, 26, 0.707);

      this.listenLP_R = new Biquad();
      this.listenLowShelf_R = new Biquad();
      this.listenBody_R = new Biquad();
      this.listenPresence_R = new Biquad();
      this.outHP_R = new Biquad();
      this.outHP_R.setHighpass(this.sr, 26, 0.707);

      /* 床下地面反射コムフィルタ＋前後台車遅延＋車内4タップ初期反射用リングバッファ(固定長4096, ~85ms@48kHz) */
      this.delayMask = 4095;
      this.delayBufA = new Float32Array(4096);
      this.delayBufB = new Float32Array(4096);
      this.delayIdx = 0;
      this.erLpL = 0;
      this.erLpR = 0;

      /* サンプル数換算の遅延タップ */
      this.tapGround = Math.max(4, Math.round(this.sr * 0.0034));   /* 3.4ms: 床上/床下〜路盤反射 */
      this.tapBogieR = Math.max(8, Math.round(this.sr * 0.0115));   /* 11.5ms: 反対側台車の伝搬差 */
      this.tapEr1L   = Math.max(8, Math.round(this.sr * 0.0173));
      this.tapEr2L   = Math.max(8, Math.round(this.sr * 0.0317));
      this.tapEr3L   = Math.max(8, Math.round(this.sr * 0.0489));
      this.tapEr1R   = Math.max(8, Math.round(this.sr * 0.0211));
      this.tapEr2R   = Math.max(8, Math.round(this.sr * 0.0379));
      this.tapEr3R   = Math.max(8, Math.round(this.sr * 0.0563));

      /* 制御補間用平滑状態 */
      this.smFc = 1050;
      this.smMod = 0.05;
      this.smF1 = 0;
      this.smFr = 0;
      this.smTq = 0;
      this.smSpeed = 0;

      /* オシロスコープ・デバッグ用リングバッファ */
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
      var lpHz, lpQ, lsHz, lsDb, bHz, bQ, bDb, pHz, pQ, pDb;
      if (mode === "cabin") {
        /* 車内床下透過: 床板の高域減衰、重低音シェルフ補強、座席下キャビティ共鳴、インバータ・歯車存在感 */
        lpHz = 6200; lpQ = 0.65;
        lsHz = 145;  lsDb = 4.5;
        bHz  = 230;  bQ = 1.15; bDb = 2.0;
        pHz  = 2250; pQ = 0.95; pDb = 2.0;
      } else if (mode === "underfloor") {
        /* 床下近接: 広帯域・直接放射の金属感に台車低域の量感を付加 */
        lpHz = 12500; lpQ = 0.707;
        lsHz = 125;   lsDb = 2.5;
        bHz  = 300;   bQ = 1.0; bDb = 0.8;
        pHz  = 2400;  pQ = 0.95; pDb = 1.5;
      } else {
        /* 生加振力(デバッグ): フィルタバイパス相当 */
        lpHz = 18500; lpQ = 0.707;
        lsHz = 120;   lsDb = 0;
        bHz  = 500;   bQ = 1.0; bDb = 0;
        pHz  = 2000;  pQ = 1.0; pDb = 0;
      }
      this.listenLP_L.setLowpass(this.sr, lpHz, lpQ);
      this.listenLowShelf_L.setLowShelf(this.sr, lsHz, lsDb, 0.75);
      this.listenBody_L.setPeaking(this.sr, bHz, bQ, bDb);
      this.listenPresence_L.setPeaking(this.sr, pHz, pQ, pDb);

      /* R側は微少に異なる床板・側壁反射を模擬して両耳相関を実車水準へ */
      this.listenLP_R.setLowpass(this.sr, lpHz * 0.97, lpQ);
      this.listenLowShelf_R.setLowShelf(this.sr, lsHz, lsDb, 0.75);
      this.listenBody_R.setPeaking(this.sr, bHz * 1.02, bQ, bDb);
      this.listenPresence_R.setPeaking(this.sr, pHz * 0.98, pQ, pDb);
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

      var slipBase = mech.rated_slip_hz || 1.45;
      var fieldWeak = this.speedKmh > 45 ? (1 + 0.35 * clamp((this.speedKmh - 45) / 60, 0, 1)) : 1.0;
      var slipHz = this.torque * slipBase * fieldWeak;
      var f1Target = Math.max(0, frTarget * mech.pole_pairs + slipHz);
      if (Math.abs(this.torque) > 0.03 && this.speedKmh < 1.0) {
        f1Target = Math.max(f1Target, Math.abs(slipHz));
      }

      /* 2. インバータ変調計画の評価 */
      var plan = evaluateInverterPlan(this.profile, f1Target, this.speedKmh, this.torque, ov);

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

      var coastLevel = ov.coastMotorGain != null ? clamp(ov.coastMotorGain, 0, 1) : 0.2;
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
      this.gearFricBP.setBandpassPeak(this.sr, clamp(fgSafe * 1.6 + 380, 220, 6800), 2.0);
      this.fanDuctBP.setBandpassPeak(this.sr, clamp(260 + frTarget * 11.5, 180, 2600), 1.3);
      var fanBlades = mech.fan_blades || 12;
      this.fanBpfBP.setBandpassPeak(this.sr, clamp(frTarget * fanBlades, 80, 4200), 5.5);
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

      /* 磁束積分器の係数（ゲートブロック時は回転子残留磁束時定数τ≈0.12s相当で自然減衰） */
      var fCorner = gateActive > 0.05 ? 4.5 : 1.4;
      var aPsi = Math.exp(-TWO_PI * fCorner * this.hdt);
      var gPsi = TWO_PI * (inv.sync_start_f1_hz || 62) * this.hdt;

      /* マクスウェル応力DCカット係数(25Hz) */
      var dcAlpha = 1 - Math.exp(-TWO_PI * 25 * this.hdt);

      var rotorSlots = mech.rotor_slots || 28;
      var detune = mech.bogie_detune_ratio || [1.0022, 0.9981];
      var det1 = detune[0] || 1.0022;
      var det2 = detune[1] || 0.9981;
      var gearRatio = mech.gear_ratio || 7.07;

      var satK = Math.max(0.01, ov.saturation);
      var satInv = 1 / Math.tanh(satK);
      var slotDepth = ov.muteSlot ? 0 : ov.slotDepth;
      var useSvpwm = ov.modulationScheme !== "spwm";
      var rawDebug = ov.listeningMode === "raw";
      var stereoWidth = ov.stereoWidth != null ? clamp(ov.stereoWidth, 0, 1) : 0.85;
      var isCabin = ov.listeningMode === "cabin";

      var os = this.oversample;
      var hdt = this.hdt;
      var dt = this.dt;

      var alphaCtrl = 1 - Math.exp(-dt / 0.018);
      /* 惰行遮断時はやや長めのフェードアウト(0.09s)で残留磁束減衰に連続接続 */
      var alphaGate = 1 - Math.exp(-dt / (gateActive > this.gateEnv ? 0.022 : 0.085));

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
      var sivGain = ov.sivGain != null ? ov.sivGain : 0.04;
      var sivActive = (!ov.muteSiv && sivGain > 0.0001) ? 1.0 : 0.0;
      var alphaSivEnv = 1 - Math.exp(-dt / 0.025);
      var alphaSivJitter = 1 - Math.exp(-TWO_PI * 235 * dt);
      var alphaSivLpf = 1 - Math.exp(-TWO_PI * sivLpfHz * dt);

      var isSync = (this.mode === "wide_3p" || this.mode === "one_pulse" || this.mode === "sync_9p");
      var isOnePulse = (this.mode === "one_pulse");
      var pRatio = plan.pulseRatio;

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
        var tqNow = this.smTq;
        var tqAbs = Math.abs(tqNow);
        var gate = this.gateEnv;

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
            this.phaseFc = (this.phaseF1 * pRatio) % 1;
          }

          var th = TWO_PI * this.phaseF1;
          var ua = Math.sin(th);
          var ub = Math.sin(th - TWO_PI / 3);
          var uc = Math.sin(th - (2 * TWO_PI) / 3);

          var da, db, dc;
          if (isOnePulse) {
            da = ua * 20;
            db = ub * 20;
            dc = uc * 20;
          } else {
            var ra, rb, rc;
            if (useSvpwm && !isSync) {
              var umax = ua > ub ? (ua > uc ? ua : uc) : (ub > uc ? ub : uc);
              var umin = ua < ub ? (ua < uc ? ua : uc) : (ub < uc ? ub : uc);
              var vz = -0.5 * (umax + umin);
              ra = modNow * (ua + vz);
              rb = modNow * (ub + vz);
              rc = modNow * (uc + vz);
            } else {
              ra = modNow * ua;
              rb = modNow * ub;
              rc = modNow * uc;
            }
            var car = triangleWave(this.phaseFc);
            da = ra - car;
            db = rb - car;
            dc = rc - car;
          }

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

          /* 回転子スロットパーミアンス脈動(Z2*fr ± 2*f1 対称側帯波) */
          if (slotDepth > 0.0001) {
            var slotSpeedScale = clamp(this.smSpeed / 16, 0, 1);
            var thSlot = TWO_PI * rotorSlots * this.phaseFr;
            var perm = 1 + slotDepth * slotSpeedScale * (Math.cos(thSlot) + 0.35 * Math.cos(2 * thSlot));
            bA *= perm;
            bB *= perm;
          }

          /* マクスウェル応力(半径方向電磁加振力) */
          var rawF0 = bA * bA + bB * bB;
          var rawF4c = bA * bA - bB * bB;
          var rawF4s = 2 * bA * bB;

          this.dcF0 += (rawF0 - this.dcF0) * dcAlpha;
          this.dcF4c += (rawF4c - this.dcF4c) * dcAlpha;
          this.dcF4s += (rawF4s - this.dcF4s) * dcAlpha;

          var acF0 = rawF0 - this.dcF0;
          var acF4 = 0.7071 * ((rawF4c - this.dcF4c) + 0.55 * (rawF4s - this.dcF4s));

          /* 惰行ゲートブロック時は残留磁束に応じてそのまま減衰（不自然な最小ゲイン底上げを撤廃） */
          var baseLoad = coastLevel > 0.001 ? coastLevel : 0.22;
          var loadScale = (baseLoad + (1.0 - baseLoad) * tqAbs) * (gate > 0.001 ? 1.0 : 0.85);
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
          if (!ov.muteR0) {
            var r0Exc = this.radF0.process(this.radF0Hp.process(f0Dec));
            var r0Out = r0Exc * 0.36;
            for (var m0 = 0; m0 < this.r0Modes.length; m0++) {
              r0Out += this.r0Modes[m0].filter.process(r0Exc) * this.r0Modes[m0].gain;
            }
            motorAudio += r0Out * ov.r0Gain * 4.4;
          }
          if (!ov.muteR4) {
            var r4Exc = this.radF4.process(this.radF4Hp.process(f4Dec));
            var r4Out = r4Exc * 0.22;
            for (var m4 = 0; m4 < this.r4Modes.length; m4++) {
              r4Out += this.r4Modes[m4].filter.process(r4Exc) * this.r4Modes[m4].gain;
            }
            motorAudio += r4Out * ov.r4Gain * 2.0;
          }
        }

        /* === 1C4M 2台車並列 歯車噛み合い物理モデル（中速域主役交代＋車輪径微小差） === */
        var gearAudio = 0;
        if (!ov.muteGear && this.smSpeed > 0.2) {
          var fgBase = frNow * mech.pinion_teeth;
          var dFg1 = clamp(fgBase * det1 * dt, 0, 0.45);
          var dFg2 = clamp(fgBase * det2 * dt, 0, 0.45);
          this.phaseFg1 += dFg1;
          if (this.phaseFg1 >= 1) this.phaseFg1 -= 1;
          this.phaseFg2 += dFg2;
          if (this.phaseFg2 >= 1) this.phaseFg2 -= 1;

          this.phaseFw += (frNow / gearRatio) * dt;
          if (this.phaseFw >= 1) this.phaseFw -= 1;

          /* 力行/回生で歯面当たり（ドライブ側/コースト側）による2次噛み合い比を変化 */
          var isRegen = tqNow < -0.05;
          var h2Weight = isRegen ? 0.62 : 0.48;
          var duty = clamp(0.36 - 0.14 * tqAbs, 0.16, 0.40);

          var p1 = this.phaseFg1;
          var pulse1 = (p1 < duty ? 1.0 : -1.0) + polyBlep(p1, dFg1);
          var p1s = p1 - duty; if (p1s < 0) p1s += 1;
          pulse1 -= polyBlep(p1s, dFg1);
          var w1 = 0.45 * Math.sin(TWO_PI * p1) + h2Weight * Math.sin(TWO_PI * 2 * p1) + 0.30 * pulse1;

          var p2 = this.phaseFg2;
          var w2 = 0.45 * Math.sin(TWO_PI * p2) + h2Weight * Math.sin(TWO_PI * 2 * p2);

          /* 小歯車周期fr + 大歯車(車軸)周期fw の偏心AM変調 */
          var ecc = 1.0 + 0.06 * Math.sin(TWO_PI * this.phaseFr) + 0.05 * Math.sin(TWO_PI * this.phaseFw);
          var fricNoise = this.gearFricBP.process(this.rng()) * (0.25 + 0.42 * tqAbs);

          /* 中高速域(30-80km/h)にかけて歯車放射パワーが伸び、実車の主役交代を再現 */
          var gearSpeedEnv = Math.pow(clamp(this.smSpeed / 52, 0, 1.45), 1.32);
          var gearLoad = 0.40 + 0.60 * tqAbs;
          var gearExc = this.gearHP.process((((w1 + 0.72 * w2) * 0.56) * ecc * 0.36 + fricNoise * 0.22) * gearSpeedEnv * gearLoad);

          var gearOut = gearExc * 0.34;
          for (var mg = 0; mg < this.gearModes.length; mg++) {
            gearOut += this.gearModes[mg].filter.process(gearExc) * this.gearModes[mg].gain;
          }
          gearAudio = gearOut * ov.gearGain * 1.55;
        }

        /* === 自己通風冷却ファン(BPF + 空力ノイズ) === */
        var fanAudio = 0;
        if (!ov.muteFan && this.smSpeed > 1.0) {
          var vNorm = clamp(this.smSpeed / (mech.max_speed_kmh || 120), 0, 1.15);
          var fanEnv = Math.pow(vNorm, 1.65);
          var wNoise = this.rng();
          var duct = this.fanDuctBP.process(wNoise);
          var bpf = this.fanBpfBP.process(wNoise) * 0.35;
          fanAudio = this.fanLP.process(duct + bpf) * fanEnv * ov.fanGain * 1.45;
        }

        /* === 車輪・レール転動走行音(重低音ゴロゴロ振動 + 中域転動ノイズ) === */
        var railAudio = 0;
        var railGain = ov.railGain != null ? ov.railGain : 0.65;
        if (!ov.muteRail && railGain > 0.0001 && this.smSpeed > 0.3) {
          var rSpeed = clamp(this.smSpeed / (mech.max_speed_kmh || 120), 0, 1.2);
          var rFade = smoothstep(0.3, 8.0, this.smSpeed);
          var rEnv = rFade * (0.18 + 0.82 * Math.pow(rSpeed, 1.25));
          var rNoise = this.rng();
          var rRumble = this.railRumbleLP.process(rNoise) * 3.3;
          var rLow = this.railLowBP.process(rNoise) * 2.4;
          var rMid = this.railMidBP.process(rNoise) * 1.15;
          railAudio = this.railAirLP.process(rRumble + rLow + rMid) * rEnv * railModGain * railGain * 1.60;
        }

        /* === 補助電源(SIV)ノイズ === */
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

        /* === 床下地面反射コムフィルタ + ステレオ車内空間化 === */
        var dryMain = motorAudio + gearAudio + fanAudio + railAudio + sivAudio;
        var drySecondary = motorAudio * 0.82 + gearAudio * 0.95 + fanAudio * 0.75 + railAudio * 1.15 + sivAudio * 0.6;

        var dIdx = this.delayIdx;
        var mask = this.delayMask;
        this.delayBufA[dIdx] = dryMain;
        this.delayBufB[dIdx] = drySecondary;

        var sigL = dryMain;
        var sigR = dryMain;

        if (!rawDebug) {
          /* 床下〜路盤間の3.4ms地面反射コムフィルタ */
          var gndRef = this.delayBufA[(dIdx - this.tapGround) & mask];
          var combL = dryMain + (isCabin ? 0.18 : 0.24) * gndRef;

          if (outR && stereoWidth > 0.01) {
            /* 反対側台車の伝搬遅延(11.5ms) + 車内初期反射3タップ(L/R非対称)で実測コヒーレンス0.25-0.45を実現 */
            var bogieDelayed = this.delayBufB[(dIdx - this.tapBogieR) & mask];
            var erL = 0.24 * this.delayBufA[(dIdx - this.tapEr1L) & mask]
                    - 0.17 * this.delayBufB[(dIdx - this.tapEr2L) & mask]
                    + 0.12 * this.delayBufA[(dIdx - this.tapEr3L) & mask];
            var erR = -0.22 * this.delayBufB[(dIdx - this.tapEr1R) & mask]
                    + 0.18 * this.delayBufA[(dIdx - this.tapEr2R) & mask]
                    - 0.13 * this.delayBufB[(dIdx - this.tapEr3R) & mask];
            /* 車内初期反射の穏やかな高域減衰(1次LPF) */
            this.erLpL += 0.38 * (erL - this.erLpL);
            this.erLpR += 0.38 * (erR - this.erLpR);

            var wetScale = isCabin ? stereoWidth : stereoWidth * 0.55;
            sigL = combL * 0.80 + this.erLpL * wetScale;
            sigR = (dryMain * (1.0 - 0.45 * wetScale) + bogieDelayed * (0.45 * wetScale) + 0.18 * gndRef) * 0.80 + this.erLpR * wetScale;
          } else {
            sigL = combL;
            sigR = combL;
          }

          sigL = this.listenPresence_L.process(
            this.listenBody_L.process(
              this.listenLowShelf_L.process(
                this.listenLP_L.process(sigL)
              )
            )
          );
          if (outR) {
            sigR = this.listenPresence_R.process(
              this.listenBody_R.process(
                this.listenLowShelf_R.process(
                  this.listenLP_R.process(sigR)
                )
              )
            );
          }
        }

        this.delayIdx = (dIdx + 1) & mask;

        sigL = this.outHP_L.process(sigL) * ov.masterGain;
        outL[n] = 0.95 * Math.tanh(sigL / 0.95);
        if (outR) {
          sigR = this.outHP_R.process(sigR) * ov.masterGain;
          outR[n] = 0.95 * Math.tanh(sigR / 0.95);
        }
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

    function computeResistanceDecel(mech, vKmh) {
      if (vKmh <= 0.001) return 0;
      var res = mech.resistance || { a_kgf_t: 1.45, b_kgf_t_per_kmh: 0.0197, c_kgf_t_per_kmh2: 0.00031, kgf_t_per_kmhs: 30.9 };
      var rKgfT = res.a_kgf_t + res.b_kgf_t_per_kmh * vKmh + res.c_kgf_t_per_kmh2 * vKmh * vKmh;
      var lowSpeedBreakaway = vKmh < 1.5 ? 0.08 * (1 - vKmh / 1.5) : 0;
      return rKgfT / (res.kgf_t_per_kmhs || 30.9) + lowSpeedBreakaway;
    }

    function maxMotorAccelAtSpeed(mech, vKmh) {
      var a0 = mech.accel_kmh_s || 2.3;
      var v1 = mech.base_speed_kmh || 45;
      var v2 = mech.char_speed_kmh || 75;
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

    function evaluateTractionCommand(profile, state) {
      var mech = profile.mechanics;
      var maxV = mech.max_speed_kmh || 120;
      var v = clamp(state.v, 0, maxV);
      var resDecel = computeResistanceDecel(mech, v);
      var motorCap = maxMotorAccelAtSpeed(mech, v);
      var maxBrake = mech.max_service_decel_kmh_s || 4.2;
      var regenMax = mech.regen_max_equiv_kmh_s || 2.8;
      var regenHi = mech.regen_fade_hi_kmh || 6.5;
      var regenLo = mech.regen_fade_lo_kmh || 2.0;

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
          var balV = pn.balance_kmh;
          var speedTaper = 1.0;
          if (balV != null) {
            var taperWindow = Math.max(6, balV * 0.20);
            speedTaper = 1.0 - smoothstep(balV - taperWindow, balV + 2.0, v);
          }
          var maxCap = 1.0 - smoothstep(maxV - 2.0, maxV + 0.5, v);
          var motorAcc = motorCap.accel * pn.torque_ratio * speedTaper * maxCap;
          desiredAcc = motorAcc - resDecel;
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
          var bStep = 8 - idx;
          var cmdDecel = maxBrake * (bStep / 8);
          desiredAcc = v > 0.02 ? -(cmdDecel + resDecel) : 0;
          var fade = smoothstep(regenLo, regenHi, v);
          var hiCap = v > 75 ? (75 / v) : 1.0;
          var elec = Math.min(cmdDecel, regenMax * hiCap);
          desiredTorque = v > 0.05 ? -clamp(elec / regenMax, 0, 1) * fade : 0;
          regime = v <= 0.05 ? "停車(制動)" : (fade > 0.05 ? "回生協調 B" + bStep : "空気制動 B" + bStep);
        } else {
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
