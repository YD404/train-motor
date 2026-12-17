/**
 * E231系1000番台 ドア開閉機構音（TKE152 32帯域設計図再合成）および 3点ドアチャイム合成エンジン
 *
 * e231_door_synth.py (v3) のアルゴリズムを外部依存ゼロの純粋 JavaScript へ移植したもの。
 * - ドア機構音: 20Hz〜12kHz の32対数帯域×11.6msフレーム設計図（zlib+Base64）から、
 *   乱数励振・スペクトラルフラックス衝撃インパルス・2パス位相整合STFTオーバーラップ加算で再合成する。
 * - ドアチャイム: 実測E231-1000基準周波数（813.0Hz / 606.5Hz）の7次倍音モデル、
 *   鴨居スピーカー帯域制限、車内残響畳み込みで合成する。
 * - 重ね再生: ドア機構音とチャイムを既定オフセット（0.56秒）で重ねて出力する。
 *
 * Node.js（module.exports）、ブラウザ（window.E231DoorSynth）、Blob Web Worker（createDoorSynth.toString()）
 * のすべてで同一の数値演算を実行できる。
 */
(function (root) {
  "use strict";

  function createDoorSynth() {
    var TWO_PI = Math.PI * 2;

    var CHIME_PRESETS = {
      measured: { fHi: 813.0, fLo: 606.5 },
      nominal: { fHi: 783.99, fLo: 587.33 }
    };

    var DEFAULT_BLUEPRINTS = {
      open: {
        sr: 44100,
        n_samples: 220500,
        n_bands: 32,
        n_frames: 432,
        f_min: 20.0,
        f_max: 12000.0,
        n_fft: 2048,
        hop: 512,
        env_b64:
          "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"
      },
      close: {
        sr: 44100,
        n_samples: 187425,
        n_bands: 32,
        n_frames: 368,
        f_min: 20.0,
        f_max: 12000.0,
        n_fft: 2048,
        hop: 512,
        env_b64:
          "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"
      }
    };

    /* ---------- 汎用ユーティリティ ---------- */

    function clamp(x, lo, hi) {
      return x < lo ? lo : (x > hi ? hi : x);
    }

    /** 決定論的 PRNG (mulberry32) + Box-Muller ガウス乱数 */
    function makeRng(seed) {
      var s = (seed >>> 0) || 231;
      var spare = null;
      function nextU32() {
        s = (s + 0x6D2B79F5) >>> 0;
        var t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return (t ^ (t >>> 14)) >>> 0;
      }
      function uniform() {
        return nextU32() / 4294967296;
      }
      function randInt(lo, hi) {
        return lo + Math.floor(uniform() * (hi - lo));
      }
      function randn() {
        if (spare !== null) {
          var v = spare;
          spare = null;
          return v;
        }
        var u1 = 0;
        while (u1 <= 1e-12) u1 = uniform();
        var u2 = uniform();
        var r = Math.sqrt(-2.0 * Math.log(u1));
        var th = TWO_PI * u2;
        spare = r * Math.sin(th);
        return r * Math.cos(th);
      }
      return { uniform: uniform, randInt: randInt, randn: randn };
    }

    /* ---------- 純JS Base64 + zlib(DEFLATE) 展開 ---------- */

    var B64_LOOKUP = null;
    function decodeBase64(b64) {
      if (!B64_LOOKUP) {
        B64_LOOKUP = new Int16Array(128);
        B64_LOOKUP.fill(-1);
        var chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        for (var i = 0; i < chars.length; i++) B64_LOOKUP[chars.charCodeAt(i)] = i;
      }
      var clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
      var len = clean.length;
      var pad = (clean.charCodeAt(len - 1) === 61 ? 1 : 0) + (clean.charCodeAt(len - 2) === 61 ? 1 : 0);
      var outLen = ((len * 3) >> 2) - pad;
      var out = new Uint8Array(outLen);
      var oi = 0;
      for (var j = 0; j < len; j += 4) {
        var c0 = B64_LOOKUP[clean.charCodeAt(j)];
        var c1 = B64_LOOKUP[clean.charCodeAt(j + 1)];
        var c2 = clean.charCodeAt(j + 2) === 61 ? 0 : B64_LOOKUP[clean.charCodeAt(j + 2)];
        var c3 = clean.charCodeAt(j + 3) === 61 ? 0 : B64_LOOKUP[clean.charCodeAt(j + 3)];
        var trip = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
        if (oi < outLen) out[oi++] = (trip >>> 16) & 0xff;
        if (oi < outLen) out[oi++] = (trip >>> 8) & 0xff;
        if (oi < outLen) out[oi++] = trip & 0xff;
      }
      return out;
    }

    var LEN_BASE = [
      3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
      35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258
    ];
    var LEN_EXTRA = [
      0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
      3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0
    ];
    var DIST_BASE = [
      1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
      257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
      8193, 12289, 16385, 24577
    ];
    var DIST_EXTRA = [
      0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
      7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13
    ];
    var CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

    function buildHuffmanTable(lengths, count) {
      var maxBits = 0;
      for (var i = 0; i < count; i++) {
        if (lengths[i] > maxBits) maxBits = lengths[i];
      }
      if (maxBits === 0) {
        return { maxBits: 1, sym: new Int16Array([0]), bits: new Uint8Array([1]) };
      }
      var blCount = new Int32Array(maxBits + 1);
      for (var j = 0; j < count; j++) {
        if (lengths[j] > 0) blCount[lengths[j]]++;
      }
      var nextCode = new Int32Array(maxBits + 1);
      var code = 0;
      for (var bits = 1; bits <= maxBits; bits++) {
        code = (code + blCount[bits - 1]) << 1;
        nextCode[bits] = code;
      }
      var tableSize = 1 << maxBits;
      var sym = new Int16Array(tableSize);
      var bitArr = new Uint8Array(tableSize);
      sym.fill(-1);
      for (var n = 0; n < count; n++) {
        var len = lengths[n];
        if (len === 0) continue;
        var c = nextCode[len]++;
        var rev = 0;
        for (var b = 0; b < len; b++) {
          rev = (rev << 1) | ((c >>> b) & 1);
        }
        var step = 1 << len;
        for (var idx = rev; idx < tableSize; idx += step) {
          sym[idx] = n;
          bitArr[idx] = len;
        }
      }
      return { maxBits: maxBits, mask: tableSize - 1, sym: sym, bits: bitArr };
    }

    var FIXED_LIT_TABLE = null;
    var FIXED_DIST_TABLE = null;
    function ensureFixedTables() {
      if (FIXED_LIT_TABLE) return;
      var litLen = new Uint8Array(288);
      for (var i = 0; i <= 143; i++) litLen[i] = 8;
      for (var j = 144; j <= 255; j++) litLen[j] = 9;
      for (var k = 256; k <= 279; k++) litLen[k] = 7;
      for (var m = 280; m <= 287; m++) litLen[m] = 8;
      FIXED_LIT_TABLE = buildHuffmanTable(litLen, 288);
      var distLen = new Uint8Array(32);
      distLen.fill(5);
      FIXED_DIST_TABLE = buildHuffmanTable(distLen, 32);
    }

    /** RFC 1950 + RFC 1951 同期 zlib 展開 */
    function inflateZlib(src, expectedSize) {
      if (src.length < 6) throw new Error("Invalid zlib stream");
      var cmf = src[0];
      var flg = src[1];
      if ((cmf & 0x0f) !== 8) throw new Error("Unsupported zlib method");
      var pos = (flg & 0x20) ? 6 : 2;
      var bitBuf = 0;
      var bitCnt = 0;

      function ensureBits(n) {
        while (bitCnt < n) {
          bitBuf |= (pos < src.length ? src[pos++] : 0) << bitCnt;
          bitCnt += 8;
        }
      }
      function readBits(n) {
        if (n === 0) return 0;
        ensureBits(n);
        var v = bitBuf & ((1 << n) - 1);
        bitBuf >>>= n;
        bitCnt -= n;
        return v;
      }
      function readSym(tbl) {
        ensureBits(tbl.maxBits);
        var idx = bitBuf & tbl.mask;
        var s = tbl.sym[idx];
        var b = tbl.bits[idx];
        if (s < 0 || b === 0) throw new Error("Invalid Huffman code");
        bitBuf >>>= b;
        bitCnt -= b;
        return s;
      }

      var cap = Math.max(expectedSize || 16384, 1024);
      var out = new Uint8Array(cap);
      var outLen = 0;
      function grow(extra) {
        if (outLen + extra <= out.length) return;
        var nextCap = out.length;
        while (nextCap < outLen + extra) nextCap *= 2;
        var next = new Uint8Array(nextCap);
        next.set(out.subarray(0, outLen));
        out = next;
      }

      var bfinal = 0;
      while (!bfinal) {
        bfinal = readBits(1);
        var btype = readBits(2);
        if (btype === 0) {
          bitBuf = 0;
          bitCnt = 0;
          var len = src[pos] | (src[pos + 1] << 8);
          pos += 4;
          grow(len);
          out.set(src.subarray(pos, pos + len), outLen);
          pos += len;
          outLen += len;
        } else if (btype === 1 || btype === 2) {
          var litTbl, distTbl;
          if (btype === 1) {
            ensureFixedTables();
            litTbl = FIXED_LIT_TABLE;
            distTbl = FIXED_DIST_TABLE;
          } else {
            var hlit = readBits(5) + 257;
            var hdist = readBits(5) + 1;
            var hclen = readBits(4) + 4;
            var clLengths = new Uint8Array(19);
            for (var ci = 0; ci < hclen; ci++) {
              clLengths[CL_ORDER[ci]] = readBits(3);
            }
            var clTbl = buildHuffmanTable(clLengths, 19);
            var totalCodes = hlit + hdist;
            var codeLengths = new Uint8Array(totalCodes);
            var idx = 0;
            while (idx < totalCodes) {
              var sym = readSym(clTbl);
              if (sym < 16) {
                codeLengths[idx++] = sym;
              } else if (sym === 16) {
                var rep16 = readBits(2) + 3;
                var prev = idx > 0 ? codeLengths[idx - 1] : 0;
                for (var r16 = 0; r16 < rep16; r16++) codeLengths[idx++] = prev;
              } else if (sym === 17) {
                var rep17 = readBits(3) + 3;
                for (var r17 = 0; r17 < rep17; r17++) codeLengths[idx++] = 0;
              } else if (sym === 18) {
                var rep18 = readBits(7) + 11;
                for (var r18 = 0; r18 < rep18; r18++) codeLengths[idx++] = 0;
              }
            }
            litTbl = buildHuffmanTable(codeLengths.subarray(0, hlit), hlit);
            distTbl = buildHuffmanTable(codeLengths.subarray(hlit, totalCodes), hdist);
          }

          for (;;) {
            var s = readSym(litTbl);
            if (s < 256) {
              grow(1);
              out[outLen++] = s;
            } else if (s === 256) {
              break;
            } else {
              var lenIdx = s - 257;
              var copyLen = LEN_BASE[lenIdx] + readBits(LEN_EXTRA[lenIdx]);
              var distSym = readSym(distTbl);
              var dist = DIST_BASE[distSym] + readBits(DIST_EXTRA[distSym]);
              grow(copyLen);
              for (var k = 0; k < copyLen; k++) {
                out[outLen] = out[outLen - dist];
                outLen++;
              }
            }
          }
        } else {
          throw new Error("Invalid DEFLATE block type");
        }
      }
      return out.subarray(0, outLen);
    }

    /* ---------- Radix-2 FFT / IFFT & Overlap-Add 畳み込み ---------- */

    var fftPlanCache = {};
    function getFftPlan(N) {
      if (fftPlanCache[N]) return fftPlanCache[N];
      var bits = Math.round(Math.log(N) / Math.LN2);
      var bitRev = new Uint32Array(N);
      for (var i = 0; i < N; i++) {
        var x = i;
        var r = 0;
        for (var b = 0; b < bits; b++) {
          r = (r << 1) | (x & 1);
          x >>>= 1;
        }
        bitRev[i] = r;
      }
      var half = N >> 1;
      var cosFwd = new Float64Array(half);
      var sinFwd = new Float64Array(half);
      for (var k = 0; k < half; k++) {
        var ang = -TWO_PI * k / N;
        cosFwd[k] = Math.cos(ang);
        sinFwd[k] = Math.sin(ang);
      }
      var plan = { N: N, bitRev: bitRev, cosFwd: cosFwd, sinFwd: sinFwd };
      fftPlanCache[N] = plan;
      return plan;
    }

    function fftInPlace(re, im, inverse) {
      var N = re.length;
      var plan = getFftPlan(N);
      var bitRev = plan.bitRev;
      for (var i = 0; i < N; i++) {
        var j = bitRev[i];
        if (j > i) {
          var tr = re[i]; re[i] = re[j]; re[j] = tr;
          var ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
      }
      var cosTbl = plan.cosFwd;
      var sinTbl = plan.sinFwd;
      var sinSign = inverse ? -1 : 1;
      for (var size = 2; size <= N; size <<= 1) {
        var halfSize = size >> 1;
        var step = N / size;
        for (var start = 0; start < N; start += size) {
          for (var k = 0; k < halfSize; k++) {
            var twIdx = k * step;
            var wr = cosTbl[twIdx];
            var wi = sinSign * sinTbl[twIdx];
            var i1 = start + k;
            var i2 = i1 + halfSize;
            var ar = re[i1], ai = im[i1];
            var br = re[i2], bi = im[i2];
            var xr = br * wr - bi * wi;
            var xi = br * wi + bi * wr;
            re[i1] = ar + xr;
            im[i1] = ai + xi;
            re[i2] = ar - xr;
            im[i2] = ai - xi;
          }
        }
      }
      if (inverse) {
        var invN = 1 / N;
        for (var m = 0; m < N; m++) {
          re[m] *= invN;
          im[m] *= invN;
        }
      }
    }

    /** FFT Overlap-Add 高速畳み込み（x と ir を同じ長さ len(x) で返す） */
    function fftConvolveSameLength(x, ir) {
      var xLen = x.length;
      var irLen = ir.length;
      var fftSize = 1;
      while (fftSize < irLen * 2) fftSize <<= 1;
      if (fftSize < 4096) fftSize = 4096;
      var blockLen = fftSize - irLen + 1;

      var hRe = new Float64Array(fftSize);
      var hIm = new Float64Array(fftSize);
      for (var i = 0; i < irLen; i++) hRe[i] = ir[i];
      fftInPlace(hRe, hIm, false);

      var y = new Float64Array(xLen);
      var bRe = new Float64Array(fftSize);
      var bIm = new Float64Array(fftSize);

      for (var pos = 0; pos < xLen; pos += blockLen) {
        bRe.fill(0);
        bIm.fill(0);
        var copyLen = Math.min(blockLen, xLen - pos);
        for (var j = 0; j < copyLen; j++) bRe[j] = x[pos + j];
        fftInPlace(bRe, bIm, false);
        for (var k = 0; k < fftSize; k++) {
          var ar = bRe[k], ai = bIm[k];
          var hr = hRe[k], hi = hIm[k];
          bRe[k] = ar * hr - ai * hi;
          bIm[k] = ar * hi + ai * hr;
        }
        fftInPlace(bRe, bIm, true);
        var outEnd = Math.min(xLen, pos + fftSize);
        for (var n = pos; n < outEnd; n++) {
          y[n] += bRe[n - pos];
        }
      }
      return y;
    }

    /* ---------- STFT / ISTFT (scipy.signal.stft 準拠 Hann 窓) ---------- */

    var hannCache = {};
    function getHannWindow(nFft) {
      if (hannCache[nFft]) return hannCache[nFft];
      var w = new Float64Array(nFft);
      for (var n = 0; n < nFft; n++) {
        w[n] = 0.5 * (1.0 - Math.cos(TWO_PI * n / nFft));
      }
      hannCache[nFft] = w;
      return w;
    }

    function stft(x, nFft, hop) {
      var win = getHannWindow(nFft);
      var half = nFft >> 1;
      var nBins = half + 1;
      var paddedBase = x.length + 2 * half;
      var rem = (paddedBase - nFft) % hop;
      var extraPad = rem === 0 ? 0 : (hop - rem);
      var totalLen = paddedBase + extraPad;
      var nFrames = Math.floor((totalLen - nFft) / hop) + 1;

      var reOut = new Float64Array(nBins * nFrames);
      var imOut = new Float64Array(nBins * nFrames);
      var bufRe = new Float64Array(nFft);
      var bufIm = new Float64Array(nFft);
      var xLen = x.length;

      for (var fr = 0; fr < nFrames; fr++) {
        var offset = fr * hop - half;
        bufIm.fill(0);
        for (var n = 0; n < nFft; n++) {
          var xi = offset + n;
          bufRe[n] = (xi >= 0 && xi < xLen) ? x[xi] * win[n] : 0.0;
        }
        fftInPlace(bufRe, bufIm, false);
        for (var b = 0; b < nBins; b++) {
          var idx = b * nFrames + fr;
          reOut[idx] = bufRe[b];
          imOut[idx] = bufIm[b];
        }
      }
      return { re: reOut, im: imOut, nBins: nBins, nFrames: nFrames };
    }

    function istft(reSpec, imSpec, nBins, nFrames, nFft, hop, outLen) {
      var win = getHannWindow(nFft);
      var half = nFft >> 1;
      var totalLen = (nFrames - 1) * hop + nFft;
      var acc = new Float64Array(totalLen);
      var norm = new Float64Array(totalLen);
      var bufRe = new Float64Array(nFft);
      var bufIm = new Float64Array(nFft);

      for (var fr = 0; fr < nFrames; fr++) {
        for (var b = 0; b < nBins; b++) {
          var idx = b * nFrames + fr;
          bufRe[b] = reSpec[idx];
          bufIm[b] = imSpec[idx];
        }
        for (var k = 1; k < half; k++) {
          bufRe[nFft - k] = bufRe[k];
          bufIm[nFft - k] = -bufIm[k];
        }
        fftInPlace(bufRe, bufIm, true);
        var start = fr * hop;
        for (var n = 0; n < nFft; n++) {
          var wn = win[n];
          acc[start + n] += bufRe[n] * wn;
          norm[start + n] += wn * wn;
        }
      }

      var y = new Float64Array(outLen);
      for (var i = 0; i < outLen; i++) {
        var sIdx = i + half;
        if (sIdx < totalLen) {
          var d = norm[sIdx];
          y[i] = d > 1e-10 ? (acc[sIdx] / d) : acc[sIdx];
        }
      }
      return y;
    }

    /* ---------- Butterworth IIR フィルタ（チャイム・残響用） ---------- */

    function applyBiquad(x, b0, b1, b2, a1, a2) {
      var y = new Float64Array(x.length);
      var z1 = 0, z2 = 0;
      for (var i = 0; i < x.length; i++) {
        var xi = x[i];
        var yi = b0 * xi + z1;
        z1 = b1 * xi - a1 * yi + z2;
        z2 = b2 * xi - a2 * yi;
        y[i] = yi;
      }
      return y;
    }

    function applyOnePoleHighpass(x, cutoff, sr) {
      var k = Math.tan(Math.PI * clamp(cutoff / sr, 1e-4, 0.495));
      var a0 = 1 + k;
      var b0 = 1 / a0;
      var b1 = -1 / a0;
      var a1 = (k - 1) / a0;
      return applyBiquad(x, b0, b1, 0, a1, 0);
    }

    function applyBiquadHighpass(x, cutoff, sr, q) {
      var w0 = TWO_PI * clamp(cutoff, 5, sr * 0.49) / sr;
      var c = Math.cos(w0);
      var s = Math.sin(w0);
      var alpha = s / (2 * q);
      var a0 = 1 + alpha;
      return applyBiquad(
        x,
        ((1 + c) * 0.5) / a0,
        -(1 + c) / a0,
        ((1 + c) * 0.5) / a0,
        (-2 * c) / a0,
        (1 - alpha) / a0
      );
    }

    function applyBiquadLowpass(x, cutoff, sr, q) {
      var w0 = TWO_PI * clamp(cutoff, 10, sr * 0.49) / sr;
      var c = Math.cos(w0);
      var s = Math.sin(w0);
      var alpha = s / (2 * q);
      var a0 = 1 + alpha;
      return applyBiquad(
        x,
        ((1 - c) * 0.5) / a0,
        (1 - c) / a0,
        ((1 - c) * 0.5) / a0,
        (-2 * c) / a0,
        (1 - alpha) / a0
      );
    }

    /** 3次バタワースHPF = 1次HPF + 2次HPF(Q=1.0) */
    function highpassButter3(x, cutoff, sr) {
      var y1 = applyOnePoleHighpass(x, cutoff, sr);
      return applyBiquadHighpass(y1, cutoff, sr, 1.0);
    }

    /** 2次バタワースLPF */
    function lowpassButter2(x, cutoff, sr) {
      return applyBiquadLowpass(x, cutoff, sr, Math.SQRT1_2);
    }

    /** 2次相当の帯域制限（車内残響テール用 220Hz〜3600Hz） */
    function bandpassTail(x, lo, hi, sr) {
      var y1 = applyBiquadHighpass(x, lo, sr, Math.SQRT1_2);
      return applyBiquadLowpass(y1, hi, sr, Math.SQRT1_2);
    }

    function placeAdd(buf, seg, startS, sr, gain) {
      var idx = Math.round(startS * sr);
      if (idx >= buf.length || idx + seg.length <= 0) return;
      var srcStart = Math.max(0, -idx);
      var dstStart = Math.max(0, idx);
      var len = Math.min(seg.length - srcStart, buf.length - dstStart);
      for (var i = 0; i < len; i++) {
        buf[dstStart + i] += gain * seg[srcStart + i];
      }
    }

    function normalizeArray(x, targetPeak) {
      var pk = 0;
      for (var i = 0; i < x.length; i++) {
        var a = Math.abs(x[i]);
        if (a > pk) pk = a;
      }
      var out = new Float32Array(x.length);
      var scale = pk > 1e-9 ? (targetPeak / pk) : 1.0;
      for (var j = 0; j < x.length; j++) {
        out[j] = x[j] * scale;
      }
      return out;
    }

    /* ---------- 1. ドアチャイム合成（JR東日本 E231系 3点チャイム） ---------- */

    var cabinIrCache = {};
    function getCabinReverbIr(sr) {
      if (cabinIrCache[sr]) return cabinIrCache[sr];
      var irLen = Math.floor(0.26 * sr);
      var ir = new Float64Array(irLen);
      ir[0] = 1.0;
      var taps = [
        [0.0082, 0.30], [0.0148, -0.24], [0.0235, 0.19],
        [0.0360, -0.15], [0.0510, 0.10], [0.0720, -0.07], [0.1020, 0.05]
      ];
      for (var t = 0; t < taps.length; t++) {
        var idx = Math.floor(taps[t][0] * sr);
        if (idx < irLen) ir[idx] += taps[t][1];
      }
      var rng = makeRng(1000);
      var rawTail = new Float64Array(irLen);
      for (var i = 0; i < irLen; i++) {
        rawTail[i] = rng.randn() * Math.exp(-(i / sr) / 0.048) * 0.04;
      }
      var filtTail = bandpassTail(rawTail, 220.0, 3600.0, sr);
      for (var j = 0; j < irLen; j++) {
        ir[j] += filtTail[j];
      }
      cabinIrCache[sr] = ir;
      return ir;
    }

    function applyCabinReverb(x, sr, wet) {
      if (wet <= 0) return x;
      var ir = getCabinReverbIr(sr);
      var y = fftConvolveSameLength(x, ir);
      var out = new Float64Array(x.length);
      var dry = 1.0 - wet;
      for (var i = 0; i < x.length; i++) {
        out[i] = dry * x[i] + wet * y[i];
      }
      return out;
    }

    function synthesizeChimeNote(f0, durS, tauS, attackS, harmonics, sr) {
      var n = Math.round(durS * sr);
      var sig = new Float64Array(n);
      var relLen = Math.min(Math.floor(0.05 * sr), Math.floor(n / 3));
      var invAtk = 1.0 / Math.max(attackS, 1e-4);

      for (var i = 0; i < n; i++) {
        var t = i / sr;
        var atk = 1.0 - Math.exp(-t * invAtk);
        var rel = 1.0;
        if (relLen > 1 && i >= n - relLen) {
          var pos = (i - (n - relLen)) / (relLen - 1);
          rel = 0.5 * (1.0 + Math.cos(Math.PI * pos));
        }
        var acc = 0.0;
        for (var h = 0; h < harmonics.length; h++) {
          var fh = f0 * harmonics[h][0];
          if (fh >= sr * 0.48) continue;
          var amp = harmonics[h][1];
          var tauMul = harmonics[h][2];
          acc += amp * Math.exp(-t / (tauS * tauMul)) * Math.sin(TWO_PI * fh * t);
        }
        sig[i] = Math.tanh(acc * atk * rel * 1.08) / 1.08;
      }
      return sig;
    }

    function synthesizeChime(opts) {
      var o = opts || {};
      var preset = CHIME_PRESETS[o.preset || "measured"] || CHIME_PRESETS.measured;
      var ratio = Math.pow(2.0, (o.pitchCents || 0) / 1200.0);
      var fHi = (o.fHi != null ? o.fHi : preset.fHi) * ratio;
      var fLo = (o.fLo != null ? o.fLo : preset.fLo) * ratio;
      var cycles = o.cycles != null ? o.cycles : 3;
      var cyclePeriodS = o.cyclePeriodS != null ? o.cyclePeriodS : 1.005;
      var hiToLoS = o.hiToLoS != null ? o.hiToLoS : 0.250;
      var hiTauS = o.hiTauS != null ? o.hiTauS : 0.175;
      var loTauS = o.loTauS != null ? o.loTauS : 0.405;
      var attackS = o.attackS != null ? o.attackS : 0.012;
      var reverbWet = o.reverbWet != null ? o.reverbWet : 0.24;
      var sr = o.sr || 44100;

      var hiHarmonics = [
        [1, 1.000, 1.00], [2, 0.085, 0.85], [3, 0.430, 0.94],
        [4, 0.022, 0.72], [5, 0.026, 0.70], [6, 0.008, 0.60], [7, 0.009, 0.58]
      ];
      var loHarmonics = [
        [1, 1.000, 1.00], [2, 0.032, 0.88], [3, 0.165, 0.95],
        [4, 0.060, 0.84], [5, 0.105, 0.88], [6, 0.008, 0.70], [7, 0.016, 0.70]
      ];

      var totalDur = cycles * cyclePeriodS + 0.80;
      var buf = new Float64Array(Math.round(totalDur * sr));
      var hiNote = synthesizeChimeNote(fHi, 0.90, hiTauS, attackS, hiHarmonics, sr);
      var loNote = synthesizeChimeNote(fLo, 1.15, loTauS, attackS, loHarmonics, sr);

      for (var c = 0; c < cycles; c++) {
        var tHi = c * cyclePeriodS;
        var tLo = tHi + hiToLoS;
        placeAdd(buf, hiNote, tHi, sr, 0.80);
        placeAdd(buf, loNote, tLo, sr, 1.00);
      }

      var filtered = lowpassButter2(highpassButter3(buf, 320.0, sr), 3400.0, sr);
      var rev = applyCabinReverb(filtered, sr, reverbWet);
      return {
        sampleRate: sr,
        samples: normalizeArray(rev, 0.85),
        durationSec: rev.length / sr
      };
    }

    /* ---------- 2. 32帯域設計図からのドア機構音再合成 ---------- */

    var unpackedBpCache = {};
    function unpackBlueprintEnv(bp) {
      var key = bp.env_b64.slice(0, 32) + ":" + bp.n_bands + "x" + bp.n_frames;
      if (unpackedBpCache[key]) return unpackedBpCache[key];
      var compressed = decodeBase64(bp.env_b64);
      var q = inflateZlib(compressed, bp.n_bands * bp.n_frames);
      unpackedBpCache[key] = q;
      return q;
    }

    function synthesizeMechFromBlueprint(bp, opts) {
      var o = opts || {};
      var sr = bp.sr | 0;
      var nBands = bp.n_bands | 0;
      var origFrames = bp.n_frames | 0;
      var nFft = bp.n_fft | 0;
      var hop = bp.hop | 0;
      var fMin = Number(bp.f_min);
      var fMax = Number(bp.f_max);
      var seed = o.seed != null ? (o.seed | 0) : 231;
      var subBassDb = o.subBassDb || 0.0;
      var highTiltDb = o.highTiltDb || 0.0;
      var timeScale = o.timeScale != null ? o.timeScale : 1.0;
      var phaseIters = o.phaseIters != null ? o.phaseIters : 2;

      var q = unpackBlueprintEnv(bp);
      var nFrames = origFrames;
      var nSamples = bp.n_samples | 0;
      var envDb;

      if (Math.abs(timeScale - 1.0) > 1e-3) {
        nFrames = Math.max(4, Math.round(origFrames * timeScale));
        nSamples = Math.round((bp.n_samples | 0) * timeScale);
        envDb = new Float64Array(nBands * nFrames);
        for (var b0 = 0; b0 < nBands; b0++) {
          var rowOff = b0 * origFrames;
          var dstOff = b0 * nFrames;
          for (var f0 = 0; f0 < nFrames; f0++) {
            var pos = (origFrames - 1) * (f0 / Math.max(1, nFrames - 1));
            var i0 = Math.floor(pos);
            var i1 = Math.min(origFrames - 1, i0 + 1);
            var frac = pos - i0;
            var v0 = (q[rowOff + i0] / 2.0) - 100.0;
            var v1 = (q[rowOff + i1] / 2.0) - 100.0;
            envDb[dstOff + f0] = v0 + (v1 - v0) * frac;
          }
        }
      } else {
        envDb = new Float64Array(nBands * nFrames);
        for (var qi = 0; qi < nBands * nFrames; qi++) {
          envDb[qi] = (q[qi] / 2.0) - 100.0;
        }
      }

      /* 対数等間隔の帯域境界・中心周波数 */
      var edges = new Float64Array(nBands + 1);
      var logMin = Math.log(fMin);
      var logSpan = Math.log(fMax) - logMin;
      for (var ei = 0; ei <= nBands; ei++) {
        edges[ei] = Math.exp(logMin + logSpan * (ei / nBands));
      }
      var centers = new Float64Array(nBands);
      var logCenters = new Float64Array(nBands);
      for (var ci = 0; ci < nBands; ci++) {
        centers[ci] = Math.sqrt(edges[ci] * edges[ci + 1]);
        logCenters[ci] = Math.log(centers[ci]);
      }

      /* 帯域EQ補正（低域ブースト / 高域チルト） */
      if (subBassDb !== 0.0 || highTiltDb !== 0.0) {
        for (var b1 = 0; b1 < nBands; b1++) {
          var addDb = 0.0;
          if (subBassDb !== 0.0) {
            addDb += subBassDb * clamp((160.0 - centers[b1]) / 140.0, 0.0, 1.0);
          }
          if (highTiltDb !== 0.0) {
            addDb += highTiltDb * clamp((Math.log(Math.max(centers[b1], 1.0) / 1000.0) / Math.LN2) / 3.5, 0.0, 1.0);
          }
          if (addDb !== 0.0) {
            var base1 = b1 * nFrames;
            for (var fr1 = 0; fr1 < nFrames; fr1++) envDb[base1 + fr1] += addDb;
          }
        }
      }

      var envLin = new Float64Array(nBands * nFrames);
      for (var li = 0; li < envLin.length; li++) {
        envLin[li] = Math.pow(10.0, envDb[li] / 20.0);
      }

      /* 正のスペクトラルフラックスから衝撃・ラッチ立ち上がりフレームを検出 */
      var frameFlux = new Float64Array(nFrames);
      var fluxBands = Math.min(22, nBands) - 4;
      if (fluxBands > 0) {
        for (var fr2 = 1; fr2 < nFrames; fr2++) {
          var sumF = 0.0;
          for (var b2 = 4; b2 < 4 + fluxBands; b2++) {
            var diff = envDb[b2 * nFrames + fr2] - envDb[b2 * nFrames + fr2 - 1];
            if (diff > 0) sumF += diff;
          }
          frameFlux[fr2] = sumF / fluxBands;
        }
      }

      /* 乱数励振信号 + 衝撃インパルス */
      var rng = makeRng(seed);
      var exc = new Float64Array(nSamples);
      for (var s = 0; s < nSamples; s++) exc[s] = rng.randn();
      for (var fr3 = 0; fr3 < nFrames; fr3++) {
        if (frameFlux[fr3] > 3.5) {
          var pos3 = Math.min(nSamples - 1, fr3 * hop + rng.randInt(0, hop));
          var sign = rng.uniform() < 0.5 ? -1.0 : 1.0;
          exc[pos3] += sign * (1.2 + 0.25 * frameFlux[fr3]);
        }
      }

      var zExc = stft(exc, nFft, hop);
      var nBins = zExc.nBins;
      var tUse = Math.min(zExc.nFrames, nFrames);
      var df = sr / nFft;

      /* 各周波数ビンの対数補間インデックスを事前計算 */
      var binIdx0 = new Int32Array(nBins);
      var binFrac = new Float64Array(nBins);
      var binValid = new Uint8Array(nBins);
      var binBand = new Int32Array(nBins);
      binBand.fill(-1);

      for (var bin = 0; bin < nBins; bin++) {
        var freq = bin * df;
        if (freq >= 18.0 && freq <= fMax) {
          binValid[bin] = 1;
          var lf = Math.log(clamp(Math.max(freq, fMin), centers[0], centers[nBands - 1]));
          var loIdx = 0;
          while (loIdx < nBands - 2 && logCenters[loIdx + 1] < lf) loIdx++;
          binIdx0[bin] = loIdx;
          var span = logCenters[loIdx + 1] - logCenters[loIdx];
          binFrac[bin] = span > 1e-12 ? clamp((lf - logCenters[loIdx]) / span, 0, 1) : 0;
        }
        for (var b3 = 0; b3 < nBands; b3++) {
          if (freq >= edges[b3] && freq < edges[b3 + 1]) {
            binBand[bin] = b3;
            break;
          }
        }
      }

      /* 帯域ごとのビン一覧 */
      var bandBins = [];
      for (var b4 = 0; b4 < nBands; b4++) bandBins.push([]);
      for (var bin2 = 0; bin2 < nBins; bin2++) {
        if (binBand[bin2] >= 0) bandBins[binBand[bin2]].push(bin2);
      }

      var outRe = new Float64Array(nBins * tUse);
      var outIm = new Float64Array(nBins * tUse);
      var outMag = new Float64Array(nBins * tUse);
      var zExcFrames = zExc.nFrames;

      /* 帯域RMS正規化 + 目標スペクトル包絡の転写 */
      for (var b5 = 0; b5 < nBands; b5++) {
        var bins = bandBins[b5];
        var cnt = bins.length;
        if (cnt === 0) continue;
        for (var fr4 = 0; fr4 < tUse; fr4++) {
          var sqSum = 0.0;
          for (var k = 0; k < cnt; k++) {
            var bn = bins[k];
            var eIdx = bn * zExcFrames + fr4;
            var er = zExc.re[eIdx];
            var ei2 = zExc.im[eIdx];
            sqSum += er * er + ei2 * ei2;
          }
          var bandRms = Math.sqrt(sqSum / cnt) + 1e-9;
          var invRms = 1.0 / bandRms;
          for (var k2 = 0; k2 < cnt; k2++) {
            var bn2 = bins[k2];
            if (!binValid[bn2]) continue;
            var c0 = binIdx0[bn2];
            var frac2 = binFrac[bn2];
            var m0 = envLin[c0 * nFrames + fr4];
            var m1 = envLin[(c0 + 1) * nFrames + fr4];
            var tMag = m0 + (m1 - m0) * frac2;
            var eIdx2 = bn2 * zExcFrames + fr4;
            var oIdx = bn2 * tUse + fr4;
            var rr = zExc.re[eIdx2] * invRms * tMag;
            var ri = zExc.im[eIdx2] * invRms * tMag;
            outRe[oIdx] = rr;
            outIm[oIdx] = ri;
            outMag[oIdx] = Math.hypot(rr, ri);
          }
        }
      }

      /* ISTFT + 2パス位相整合（Griffin-Lim） */
      var y = istft(outRe, outIm, nBins, tUse, nFft, hop, nSamples);
      var iters = Math.max(0, phaseIters | 0);
      var cohRe = iters > 0 ? new Float64Array(nBins * tUse) : null;
      var cohIm = iters > 0 ? new Float64Array(nBins * tUse) : null;

      for (var it = 0; it < iters; it++) {
        var zTmp = stft(y, nFft, hop);
        var tc = Math.min(zTmp.nFrames, tUse);
        cohRe.fill(0);
        cohIm.fill(0);
        for (var bn3 = 0; bn3 < nBins; bn3++) {
          var rowOut = bn3 * tUse;
          var rowTmp = bn3 * zTmp.nFrames;
          for (var fr5 = 0; fr5 < tc; fr5++) {
            var targetM = outMag[rowOut + fr5];
            if (targetM <= 0) continue;
            var tr = zTmp.re[rowTmp + fr5];
            var ti = zTmp.im[rowTmp + fr5];
            var tm = Math.hypot(tr, ti);
            if (tm > 1e-12) {
              var sc = targetM / tm;
              cohRe[rowOut + fr5] = tr * sc;
              cohIm[rowOut + fr5] = ti * sc;
            } else {
              cohRe[rowOut + fr5] = targetM;
              cohIm[rowOut + fr5] = 0;
            }
          }
        }
        y = istft(cohRe, cohIm, nBins, tUse, nFft, hop, nSamples);
      }

      return {
        sampleRate: sr,
        samples: normalizeArray(y, 0.90),
        durationSec: nSamples / sr
      };
    }

    /* ---------- 3. チャイム + ドア機構音の重ね合わせ ---------- */

    function mixChimeAndMech(chimeSamples, mechSamples, sr, opts) {
      var o = opts || {};
      var chimeOffsetS = o.chimeOffsetS != null ? o.chimeOffsetS : 0.56;
      var mechOffsetS = o.mechOffsetS != null ? o.mechOffsetS : 0.0;
      var chimeGain = o.chimeGain != null ? o.chimeGain : 0.34;
      var mechGain = o.mechGain != null ? o.mechGain : 0.95;
      var targetPeak = o.targetPeak != null ? o.targetPeak : 0.92;

      var totalS = Math.max(
        chimeOffsetS + chimeSamples.length / sr,
        mechOffsetS + mechSamples.length / sr
      ) + 0.10;
      var buf = new Float64Array(Math.round(totalS * sr));
      placeAdd(buf, mechSamples, mechOffsetS, sr, mechGain);
      placeAdd(buf, chimeSamples, chimeOffsetS, sr, chimeGain);
      return {
        sampleRate: sr,
        samples: normalizeArray(buf, targetPeak),
        durationSec: buf.length / sr
      };
    }

    /* チャイム波形キャッシュ（パラメータ同一なら再合成を省略） */
    var chimeCacheKey = "";
    var chimeCacheResult = null;

    function getOrSynthesizeChime(opts) {
      var o = opts || {};
      var key = [
        o.preset || "measured",
        o.pitchCents || 0,
        o.cycles != null ? o.cycles : 3,
        o.sr || 44100
      ].join("|");
      if (chimeCacheKey === key && chimeCacheResult) return chimeCacheResult;
      chimeCacheResult = synthesizeChime(o);
      chimeCacheKey = key;
      return chimeCacheResult;
    }

    /**
     * 開扉("open")または閉扉("close")のドア機構音と3点チャイムを重ねて合成する。
     */
    function synthesizeDoorFull(kind, opts) {
      var o = opts || {};
      var bp = o.blueprint || DEFAULT_BLUEPRINTS[kind === "open" ? "open" : "close"];
      var mech = synthesizeMechFromBlueprint(bp, {
        seed: o.seed != null ? o.seed : (kind === "open" ? 231 : 332),
        subBassDb: o.subBassDb != null ? o.subBassDb : 0.0,
        highTiltDb: o.highTiltDb != null ? o.highTiltDb : 0.0,
        timeScale: o.timeScale != null ? o.timeScale : 1.0,
        phaseIters: o.phaseIters != null ? o.phaseIters : 2
      });
      var chime = getOrSynthesizeChime({
        preset: o.preset || "measured",
        pitchCents: o.pitchCents || 0,
        cycles: o.cycles != null ? o.cycles : 3,
        sr: mech.sampleRate
      });
      var mixed = mixChimeAndMech(chime.samples, mech.samples, mech.sampleRate, {
        chimeOffsetS: o.chimeOffsetS != null ? o.chimeOffsetS : 0.56,
        mechOffsetS: o.mechOffsetS != null ? o.mechOffsetS : 0.0,
        chimeGain: o.chimeGain != null ? o.chimeGain : 0.34,
        mechGain: o.mechGain != null ? o.mechGain : 0.95,
        targetPeak: o.targetPeak != null ? o.targetPeak : 0.92
      });
      return {
        kind: kind === "open" ? "open" : "close",
        sampleRate: mixed.sampleRate,
        samples: mixed.samples,
        durationSec: mixed.durationSec
      };
    }

    return {
      CHIME_PRESETS: CHIME_PRESETS,
      DEFAULT_BLUEPRINTS: DEFAULT_BLUEPRINTS,
      decodeBase64: decodeBase64,
      inflateZlib: inflateZlib,
      synthesizeChime: synthesizeChime,
      synthesizeMechFromBlueprint: synthesizeMechFromBlueprint,
      mixChimeAndMech: mixChimeAndMech,
      synthesizeDoorFull: synthesizeDoorFull
    };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = createDoorSynth();
    module.exports.createDoorSynth = createDoorSynth;
  } else {
    root.createDoorSynth = createDoorSynth;
    root.E231DoorSynth = createDoorSynth();
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
