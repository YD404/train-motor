/**
 * JR東日本 情報提供装置（VIS）運行情報更新チャイム（= 205系1000・3100番台ドアチャイム）
 * 実車録音に基づく「音源部＋8kHz ROM量子化＋鴨居スピーカー＋車内複数スピーカー音響」再現エンジン
 *
 * Python版シンセサイザーのシグナルチェーンを外部依存ゼロの純粋 JavaScript へ移植したもの。
 * 1. 電子チャイム音源部（D♭5-F5-A♭5-D♭6 ポリフォニック、強い奇数次倍音 H3/H5）
 * 2. 8kHz / 8-bit μ-law ROM・DAC 模擬（アンチエイリアス＋μ-law量子化＋3.45kHz再構成LPF）
 * 3. ドア鴨居スピーカー特性＋PAアンプ非線形飽和（420Hz HPF / 3段ピーキングEQ / 3.3kHz LPF / tanh軟飽和）
 * 4. 車内複数ドアスピーカー空間遅延合成＋車内短残響（cabinLevel で調整、既定 0.0）
 *
 * Node.js（module.exports）、ブラウザ（window.VisChimeSynth）、Blob Web Worker（createVisChimeSynth.toString()）
 * のすべてで同一の数値演算を実行できる。
 */
(function (root) {
  "use strict";

  function createVisChimeSynth() {
    var TWO_PI = Math.PI * 2;

    var MEASURED_NOTES = [
      { onsetS: 0.040, freqHz: 557.80, gain: 1.00, decayScale: 0.96 }, // D♭5
      { onsetS: 0.225, freqHz: 698.04, gain: 0.92, decayScale: 0.96 }, // F5
      { onsetS: 0.410, freqHz: 836.29, gain: 0.98, decayScale: 1.00 }, // A♭5
      { onsetS: 0.595, freqHz: 1107.41, gain: 1.06, decayScale: 1.12 } // D♭6
    ];

    var EQUAL_TEMP_NOTES = [
      { onsetS: 0.040, freqHz: 554.37, gain: 1.00, decayScale: 0.96 },
      { onsetS: 0.225, freqHz: 698.46, gain: 0.92, decayScale: 0.96 },
      { onsetS: 0.410, freqHz: 830.61, gain: 0.98, decayScale: 1.00 },
      { onsetS: 0.595, freqHz: 1108.73, gain: 1.06, decayScale: 1.12 }
    ];

    var RAW_PARTIALS = [
      { ratio: 1.0, amp: 1.00, decayTau: 0.48 },
      { ratio: 2.0, amp: 0.16, decayTau: 0.17 },
      { ratio: 3.0, amp: 0.68, decayTau: 0.14 },
      { ratio: 4.0, amp: 0.14, decayTau: 0.08 },
      { ratio: 5.0, amp: 0.24, decayTau: 0.06 }
    ];

    /* ---------- フィルタ設計（Butterworth SOS / RBJ Peaking EQ） ---------- */

    function biquadPeakingSos(fc, gainDb, q, sr) {
      var A = Math.pow(10.0, gainDb / 40.0);
      var w0 = TWO_PI * fc / sr;
      var cosW0 = Math.cos(w0);
      var alpha = Math.sin(w0) / (2.0 * q);
      var b0 = 1.0 + alpha * A;
      var b1 = -2.0 * cosW0;
      var b2 = 1.0 - alpha * A;
      var a0 = 1.0 + alpha / A;
      var a1 = -2.0 * cosW0;
      var a2 = 1.0 - alpha / A;
      return [[b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0]];
    }

    /**
     * scipy.signal.butter(order, fc, btype, fs=sr, output="sos") 互換のSOS設計
     * アナログButterworth極を双一次変換でデジタルSOSセクション配列へ変換する。
     */
    function butterSos(order, fc, btype, sr) {
      var n = Math.max(1, order | 0);
      var isHp = (btype === "highpass");
      var wc = Math.tan(Math.PI * Math.min(fc, sr * 0.495) / sr);
      var sos = [];

      // 奇数次の実数極（1次セクション）
      if (n % 2 === 1) {
        if (!isHp) {
          var a0 = 1.0 + wc;
          var b0 = wc / a0;
          sos.push([b0, b0, 0.0, 1.0, (wc - 1.0) / a0, 0.0]);
        } else {
          var ha0 = 1.0 + wc;
          var hb0 = 1.0 / ha0;
          sos.push([hb0, -hb0, 0.0, 1.0, (wc - 1.0) / ha0, 0.0]);
        }
      }

      // 共役複素極ペア（2次セクション）
      var pairs = Math.floor(n / 2);
      for (var k = 0; k < pairs; k++) {
        var theta = Math.PI * (2 * k + 1) / (2 * n);
        var sinT = Math.sin(theta);
        var wc2 = wc * wc;
        if (!isHp) {
          var d0 = 1.0 + 2.0 * sinT * wc + wc2;
          var num = wc2 / d0;
          sos.push([
            num,
            2.0 * num,
            num,
            1.0,
            2.0 * (wc2 - 1.0) / d0,
            (1.0 - 2.0 * sinT * wc + wc2) / d0
          ]);
        } else {
          var hd0 = 1.0 + 2.0 * sinT * wc + wc2;
          var hnum = 1.0 / hd0;
          sos.push([
            hnum,
            -2.0 * hnum,
            hnum,
            1.0,
            2.0 * (wc2 - 1.0) / hd0,
            (1.0 - 2.0 * sinT * wc + wc2) / hd0
          ]);
        }
      }
      return sos;
    }

    function sosfilt(sos, x) {
      var y = new Float64Array(x.length);
      for (var i = 0; i < x.length; i++) y[i] = x[i];
      for (var s = 0; s < sos.length; s++) {
        var c = sos[s];
        var b0 = c[0], b1 = c[1], b2 = c[2], a1 = c[4], a2 = c[5];
        var z1 = 0.0, z2 = 0.0;
        for (var n = 0; n < y.length; n++) {
          var xn = y[n];
          var yn = b0 * xn + z1;
          z1 = b1 * xn - a1 * yn + z2;
          z2 = b2 * xn - a2 * yn;
          y[n] = yn;
        }
      }
      return y;
    }

    /* ---------- 帯域制限リサンプリング（Hann窓付きSinc） ---------- */

    function sinc(x) {
      if (Math.abs(x) < 1e-12) return 1.0;
      var px = Math.PI * x;
      return Math.sin(px) / px;
    }

    function resampleBandlimited(x, srcSr, dstSr, outLen) {
      var ratio = dstSr / srcSr;
      var nOut = outLen != null ? outLen : Math.max(1, Math.round(x.length * ratio));
      var out = new Float64Array(nOut);
      var cutoff = Math.min(1.0, ratio) * 0.96;
      var halfWidth = 14;
      var scale = Math.min(1.0, ratio);
      var invRatio = srcSr / dstSr;
      var nIn = x.length;

      for (var i = 0; i < nOut; i++) {
        var center = i * invRatio;
        var i0 = Math.floor(center) - halfWidth + 1;
        var i1 = Math.floor(center) + halfWidth;
        var sum = 0.0;
        var wSum = 0.0;
        for (var j = i0; j <= i1; j++) {
          var dist = center - j;
          var u = dist / halfWidth;
          if (u <= -1.0 || u >= 1.0) continue;
          var win = 0.5 * (1.0 + Math.cos(Math.PI * u));
          var h = cutoff * sinc(cutoff * dist) * win;
          wSum += h;
          if (j >= 0 && j < nIn) {
            sum += x[j] * h;
          }
        }
        out[i] = wSum > 1e-12 ? (sum / wSum) : 0.0;
      }
      return out;
    }

    /* ---------- Radix-2 FFT 畳み込み（車内残響用） ---------- */

    function fftInPlace(re, im, invert) {
      var n = re.length;
      for (var i = 1, j = 0; i < n; i++) {
        var bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
          var tr = re[i]; re[i] = re[j]; re[j] = tr;
          var ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
      }
      for (var len = 2; len <= n; len <<= 1) {
        var ang = (invert ? TWO_PI : -TWO_PI) / len;
        var wlenR = Math.cos(ang);
        var wlenI = Math.sin(ang);
        var half = len >> 1;
        for (var start = 0; start < n; start += len) {
          var wr = 1.0, wi = 0.0;
          for (var k = 0; k < half; k++) {
            var uR = re[start + k], uI = im[start + k];
            var vR = re[start + k + half] * wr - im[start + k + half] * wi;
            var vI = re[start + k + half] * wi + im[start + k + half] * wr;
            re[start + k] = uR + vR;
            im[start + k] = uI + vI;
            re[start + k + half] = uR - vR;
            im[start + k + half] = uI - vI;
            var nwr = wr * wlenR - wi * wlenI;
            wi = wr * wlenI + wi * wlenR;
            wr = nwr;
          }
        }
      }
      if (invert) {
        var invN = 1.0 / n;
        for (var p = 0; p < n; p++) {
          re[p] *= invN;
          im[p] *= invN;
        }
      }
    }

    function fftConvolveSame(x, ir) {
      var total = x.length + ir.length - 1;
      var n = 1;
      while (n < total) n <<= 1;
      var aRe = new Float64Array(n);
      var aIm = new Float64Array(n);
      var bRe = new Float64Array(n);
      var bIm = new Float64Array(n);
      aRe.set(x);
      bRe.set(ir);
      fftInPlace(aRe, aIm, false);
      fftInPlace(bRe, bIm, false);
      for (var i = 0; i < n; i++) {
        var rr = aRe[i] * bRe[i] - aIm[i] * bIm[i];
        var ii = aRe[i] * bIm[i] + aIm[i] * bRe[i];
        aRe[i] = rr;
        aIm[i] = ii;
      }
      fftInPlace(aRe, aIm, true);
      var out = new Float64Array(x.length);
      for (var k = 0; k < x.length; k++) out[k] = aRe[k];
      return out;
    }

    /* ---------- 決定論的ガウス乱数（seed対応） ---------- */

    function createRng(seed) {
      var s = (seed >>> 0) || 233;
      function nextU() {
        s = (s + 0x6D2B79F5) >>> 0;
        var t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      }
      return function nextGaussian() {
        var u1 = Math.max(1e-12, nextU());
        var u2 = nextU();
        return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(TWO_PI * u2);
      };
    }

    /* ---------- 1. 電子チャイム音源部 ---------- */

    function synthNote(remSamples, sr, freqHz, partials, attackS, decayScale) {
      var y = new Float64Array(remSamples);
      var atk = attackS != null ? attackS : 0.002;
      var dScale = decayScale != null ? decayScale : 1.0;
      var invSr = 1.0 / sr;

      for (var pIdx = 0; pIdx < partials.length; pIdx++) {
        var p = partials[pIdx];
        var f = freqHz * p.ratio;
        if (f >= 18000.0) continue;
        var tau = p.decayTau * dScale;
        var invTau = 1.0 / tau;
        var omega = TWO_PI * f;
        var amp = p.amp;
        for (var i = 0; i < remSamples; i++) {
          var t = i * invSr;
          var aEnv = 1.0;
          if (t < atk) {
            var s = Math.sin(0.5 * Math.PI * (t / atk));
            aEnv = s * s;
          }
          y[i] += amp * aEnv * Math.exp(-t * invTau) * Math.sin(omega * t);
        }
      }
      return y;
    }

    /* ---------- 2. 8kHz / 8-bit μ-law ROM・DAC 模擬 ---------- */

    function emulate8kHzRomDac(x, sr, romSr, mu) {
      var targetRomSr = romSr || 8000;
      var muVal = mu || 255.0;
      var peak = 0.0;
      for (var i = 0; i < x.length; i++) {
        var a = Math.abs(x[i]);
        if (a > peak) peak = a;
      }
      peak += 1e-12;
      var norm = 0.92 / peak;
      var xn = new Float64Array(x.length);
      for (var j = 0; j < x.length; j++) xn[j] = x[j] * norm;

      // 8kHzへダウンサンプリング（アンチエイリアスフィルタ込み）
      var aaSos = butterSos(6, Math.min(3600.0, targetRomSr * 0.45), "lowpass", sr);
      var xFilt = sosfilt(aaSos, xn);
      var xLow = resampleBandlimited(xFilt, sr, targetRomSr, Math.round(x.length * targetRomSr / sr));

      // 8-bit μ-law 圧縮 → 量子化 → 伸長
      var log1pMu = Math.log(1.0 + muVal);
      var xQ = new Float64Array(xLow.length);
      for (var k = 0; k < xLow.length; k++) {
        var v = xLow[k];
        var sign = v < 0 ? -1.0 : (v > 0 ? 1.0 : 0.0);
        var mag = Math.abs(v);
        var comp = sign * Math.log(1.0 + muVal * mag) / log1pMu;
        var qComp = Math.round(comp * 127.0) / 127.0;
        var qSign = qComp < 0 ? -1.0 : (qComp > 0 ? 1.0 : 0.0);
        xQ[k] = qSign * (Math.pow(1.0 + muVal, Math.abs(qComp)) - 1.0) / muVal;
      }

      // 元のサンプルレートへ再サンプリング＋DAC再構成フィルタ（3.45kHz 4次LPF）
      var y = resampleBandlimited(xQ, targetRomSr, sr, x.length);
      var lpSos = butterSos(4, 3450.0, "lowpass", sr);
      var yLp = sosfilt(lpSos, y);
      for (var m = 0; m < yLp.length; m++) yLp[m] *= peak;
      return yLp;
    }

    /* ---------- 3. ドア鴨居スピーカー特性＋PAアンプ軟飽和 ---------- */

    function applyPaSpeakerAndAmp(x, sr) {
      var hpSos = butterSos(3, 420.0, "highpass", sr);
      var lpSos = butterSos(4, 3300.0, "lowpass", sr);
      var eq1 = biquadPeakingSos(1050.0, +2.5, 1.6, sr);
      var eq2 = biquadPeakingSos(1650.0, -3.0, 1.6, sr);
      var eq3 = biquadPeakingSos(2350.0, +2.5, 2.0, sr);

      var y = sosfilt(hpSos, x);
      y = sosfilt(eq1, y);
      y = sosfilt(eq2, y);
      y = sosfilt(eq3, y);
      y = sosfilt(lpSos, y);

      var peak = 0.0;
      for (var i = 0; i < y.length; i++) {
        var a = Math.abs(y[i]);
        if (a > peak) peak = a;
      }
      peak += 1e-12;
      var drive = 1.25;
      var invTanhDrive = 1.0 / Math.tanh(drive);
      var invPeak = 1.0 / peak;
      for (var j = 0; j < y.length; j++) {
        y[j] = Math.tanh(y[j] * invPeak * drive) * invTanhDrive * peak;
      }
      return y;
    }

    /* ---------- 4. 車内複数ドアスピーカー空間遅延合成＋車内短残響 ---------- */

    function applyTrainCabinAcoustics(x, sr, seed, level) {
      if (!(level > 0.0)) return x;
      var irLen = Math.floor(0.30 * sr);
      var ir = new Float64Array(irLen);
      ir[0] = 1.0;

      var speakerTaps = [
        [0.0073, 0.20],
        [0.0142, 0.11],
        [0.0168, 0.08],
        [0.0282, 0.05]
      ];
      var kLen = Math.max(4, Math.floor(0.004 * sr));
      var kernel = new Float64Array(kLen);
      kernel[0] = 1.0;
      kernel = sosfilt(butterSos(2, 2500.0, "lowpass", sr), kernel);
      var kPeak = 0.0;
      for (var ki = 0; ki < kLen; ki++) {
        var ka = Math.abs(kernel[ki]);
        if (ka > kPeak) kPeak = ka;
      }
      kPeak += 1e-12;
      for (var kj = 0; kj < kLen; kj++) kernel[kj] /= kPeak;

      for (var ti = 0; ti < speakerTaps.length; ti++) {
        var idx = Math.floor(speakerTaps[ti][0] * sr);
        var gain = speakerTaps[ti][1] * level;
        var end = Math.min(irLen, idx + kLen);
        for (var p = idx; p < end; p++) {
          ir[p] += gain * kernel[p - idx];
        }
      }

      var rng = createRng(seed != null ? seed : 233);
      var diffuse = new Float64Array(irLen);
      var invSr = 1.0 / sr;
      for (var di = 0; di < irLen; di++) {
        var tIr = di * invSr;
        var ramp = Math.min(1.0, Math.max(0.0, (tIr - 0.008) / 0.015));
        diffuse[di] = rng() * Math.exp(-tIr / 0.045) * ramp;
      }
      diffuse = sosfilt(butterSos(2, 500.0, "highpass", sr), diffuse);
      diffuse = sosfilt(butterSos(2, 2800.0, "lowpass", sr), diffuse);
      var dPeak = 0.0;
      for (var dp = 0; dp < irLen; dp++) {
        var da = Math.abs(diffuse[dp]);
        if (da > dPeak) dPeak = da;
      }
      var dScale = (0.035 * level) / (dPeak + 1e-12);
      for (var dj = 0; dj < irLen; dj++) {
        ir[dj] += diffuse[dj] * dScale;
      }

      return fftConvolveSame(x, ir);
    }

    /**
     * VIS運行情報更新チャイムを合成して Float32Array の波形を返す。
     */
    function synthesizeVisChime(opts) {
      var o = opts || {};
      var sr = o.sr || 44100;
      var durationS = o.durationS != null ? o.durationS : 2.6;
      var tuning = o.tuning || "measured";
      var mode = o.mode || "speaker";
      var repeats = Math.max(1, (o.repeats != null ? o.repeats : 1) | 0);
      var repeatGapS = o.repeatGapS != null ? o.repeatGapS : 1.65;
      var cabinLevel = o.cabinLevel != null ? o.cabinLevel : 0.0;
      var seed = o.seed != null ? o.seed : 233;

      var notes = tuning === "12tet" ? EQUAL_TEMP_NOTES : MEASURED_NOTES;
      var totalDur = durationS + (repeats - 1) * repeatGapS;
      var nSamples = Math.max(1, Math.floor(totalDur * sr));
      var buf = new Float64Array(nSamples);

      for (var rep = 0; rep < repeats; rep++) {
        var offsetS = rep * repeatGapS;
        for (var ni = 0; ni < notes.length; ni++) {
          var ev = notes[ni];
          var startIdx = Math.floor((ev.onsetS + offsetS) * sr);
          if (startIdx >= nSamples) continue;
          var rem = nSamples - startIdx;
          var tone = synthNote(rem, sr, ev.freqHz, RAW_PARTIALS, 0.002, ev.decayScale);
          var g = ev.gain;
          for (var i = 0; i < rem; i++) {
            buf[startIdx + i] += g * tone[i];
          }
        }
      }

      if (mode === "speaker") {
        buf = emulate8kHzRomDac(buf, sr, 8000, 255.0);
        buf = applyPaSpeakerAndAmp(buf, sr);
        buf = applyTrainCabinAcoustics(buf, sr, seed, cabinLevel);
      } else if (mode === "rom") {
        buf = emulate8kHzRomDac(buf, sr, 8000, 255.0);
      }

      // ピーク正規化 (-1 dBFS = 0.891)
      var peak = 0.0;
      for (var pi = 0; pi < buf.length; pi++) {
        var pa = Math.abs(buf[pi]);
        if (pa > peak) peak = pa;
      }
      var samples = new Float32Array(buf.length);
      if (peak > 0.0) {
        var norm = 0.891 / peak;
        for (var si = 0; si < buf.length; si++) {
          samples[si] = buf[si] * norm;
        }
      }

      return {
        sampleRate: sr,
        samples: samples,
        durationSec: samples.length / sr
      };
    }

    return {
      MEASURED_NOTES: MEASURED_NOTES,
      EQUAL_TEMP_NOTES: EQUAL_TEMP_NOTES,
      RAW_PARTIALS: RAW_PARTIALS,
      synthesizeVisChime: synthesizeVisChime
    };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = createVisChimeSynth();
    module.exports.createVisChimeSynth = createVisChimeSynth;
  } else {
    root.createVisChimeSynth = createVisChimeSynth;
    root.VisChimeSynth = createVisChimeSynth();
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
