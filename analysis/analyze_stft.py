"""
高解像度STFT・次数追跡(Order Tracking)解析ツール

従来の0.4秒窓FFTでは加速中の周波数掃引でピークがぼやけるため、
窓長40ms・ホップ10msのSTFTと帯域エネルギー推移、包絡AM深度、
および物理モデル出力の対数スペクトログラム比較用JSONレポートを生成する。

使い方:
  python analysis/analyze_stft.py <input.wav> [--out report.json] [--win-ms 40] [--hop-ms 10]
"""

import argparse
import json
import math
import os
import wave
import numpy as np


def load_wav_mono(path):
    with wave.open(path, "rb") as w:
        sr = w.getframerate()
        nch = w.getnchannels()
        sw = w.getsampwidth()
        nframes = w.getnframes()
        raw = w.readframes(nframes)
    if sw == 2:
        data = np.frombuffer(raw, dtype=np.int16).astype(np.float64) / 32768.0
    elif sw == 4:
        data = np.frombuffer(raw, dtype=np.int32).astype(np.float64) / 2147483648.0
    else:
        raise ValueError(f"Unsupported sample width: {sw} bytes")
    if nch > 1:
        data = data.reshape(-1, nch).mean(axis=1)
    return data, sr


def compute_stft(x, sr, win_ms=40.0, hop_ms=10.0, nfft=8192):
    win_len = max(64, int(round(sr * win_ms / 1000.0)))
    hop_len = max(16, int(round(sr * hop_ms / 1000.0)))
    if nfft < win_len:
        nfft = 1 << int(math.ceil(math.log2(win_len)))
    window = np.hanning(win_len)
    win_norm = window.sum() / 2.0

    n_frames = max(1, (len(x) - win_len) // hop_len + 1)
    freqs = np.fft.rfftfreq(nfft, 1.0 / sr)
    mag = np.zeros((n_frames, len(freqs)), dtype=np.float64)
    times = np.zeros(n_frames, dtype=np.float64)

    for i in range(n_frames):
        s = i * hop_len
        seg = x[s : s + win_len]
        if len(seg) < win_len:
            seg = np.pad(seg, (0, win_len - len(seg)))
        spec = np.abs(np.fft.rfft(seg * window, n=nfft)) / (win_norm + 1e-12)
        mag[i] = spec
        times[i] = (s + win_len * 0.5) / sr

    return times, freqs, mag


def pick_peaks(freqs, mag_row, f_lo=60.0, f_hi=7000.0, min_sep_hz=35.0, max_peaks=6):
    mask = (freqs >= f_lo) & (freqs <= f_hi)
    s = np.where(mask, mag_row, 0.0)
    mx = float(s.max()) + 1e-12
    idx = np.argsort(s)[-300:][::-1]
    out = []
    for k in idx:
        if s[k] <= mx * 0.02:
            break
        fk = float(freqs[k])
        if all(abs(fk - p["freq_hz"]) >= min_sep_hz for p in out):
            out.append({
                "freq_hz": round(fk, 1),
                "rel_db": round(20.0 * math.log10(float(s[k]) / mx + 1e-12), 1),
                "abs_db": round(20.0 * math.log10(float(s[k]) + 1e-12), 1),
            })
        if len(out) >= max_peaks:
            break
    return sorted(out, key=lambda p: p["freq_hz"])


def band_energy_ratio(freqs, mag_block):
    power = (mag_block ** 2).mean(axis=0)
    bands = [
        ("60-300Hz", 60, 300),
        ("300-800Hz", 300, 800),
        ("800-1600Hz", 800, 1600),
        ("1.6-3.2kHz", 1600, 3200),
        ("3.2-6.4kHz", 3200, 6400),
    ]
    total = sum(float(power[(freqs >= lo) & (freqs < hi)].sum()) for _, lo, hi in bands) + 1e-18
    return {name: round(100.0 * float(power[(freqs >= lo) & (freqs < hi)].sum()) / total, 1) for name, lo, hi in bands}


def envelope_am_depth(x, sr):
    if len(x) < sr // 2:
        return {"peak_hz": 0.0, "depth": 0.0}
    win = max(16, int(sr * 0.01))
    env = np.convolve(np.abs(x), np.ones(win) / win, mode="same")
    trim = min(len(env) // 6, sr // 4)
    env = env[trim:-trim] if len(env) > 2 * trim else env
    env0 = env - env.mean()
    s = np.abs(np.fft.rfft(env0 * np.hanning(len(env0))))
    f = np.fft.rfftfreq(len(env0), 1.0 / sr)
    m = (f >= 1.0) & (f <= 80.0)
    if not np.any(m):
        return {"peak_hz": 0.0, "depth": 0.0}
    i = int(np.argmax(np.where(m, s, 0.0)))
    depth = float(2.0 * s[i] / len(env0) / (np.abs(x).mean() + 1e-9))
    return {"peak_hz": round(float(f[i]), 1), "depth": round(depth, 3)}


def analyze_file(path, win_ms=40.0, hop_ms=10.0, summary_step_s=0.5):
    x, sr = load_wav_mono(path)
    dur = len(x) / sr
    times, freqs, mag = compute_stft(x, sr, win_ms=win_ms, hop_ms=hop_ms)

    timeline = []
    t_cur = 0.0
    while t_cur < dur:
        idx = int(np.argmin(np.abs(times - t_cur)))
        rms = float(np.sqrt((x[int(t_cur * sr) : int(min(dur, t_cur + summary_step_s) * sr)] ** 2).mean() + 1e-18))
        timeline.append({
            "t_s": round(float(times[idx]), 2),
            "rms_dbfs": round(20.0 * math.log10(rms + 1e-12), 1),
            "peaks": pick_peaks(freqs, mag[idx]),
        })
        t_cur += summary_step_s

    n_seg = 3
    seg_len = max(1, len(times) // n_seg)
    band_shifts = []
    for k in range(n_seg):
        a = k * seg_len
        b = len(times) if k == n_seg - 1 else (k + 1) * seg_len
        band_shifts.append({
            "range_s": [round(float(times[a]), 2), round(float(times[b - 1]), 2)],
            "bands_pct": band_energy_ratio(freqs, mag[a:b]),
        })

    report = {
        "file": os.path.basename(path),
        "sample_rate": sr,
        "duration_s": round(dur, 2),
        "peak_dbfs": round(20.0 * math.log10(float(np.abs(x).max()) + 1e-12), 1),
        "stft": {"win_ms": win_ms, "hop_ms": hop_ms},
        "envelope_am": envelope_am_depth(x, sr),
        "band_energy_progression": band_shifts,
        "timeline": timeline,
    }
    return report


def main():
    ap = argparse.ArgumentParser(description="High-resolution STFT analyzer for traction motor audio")
    ap.add_argument("wav", help="Input WAV path")
    ap.add_argument("--out", help="Output JSON report path")
    ap.add_argument("--win-ms", type=float, default=40.0)
    ap.add_argument("--hop-ms", type=float, default=10.0)
    ap.add_argument("--step-s", type=float, default=0.5)
    args = ap.parse_args()

    report = analyze_file(args.wav, win_ms=args.win_ms, hop_ms=args.hop_ms, summary_step_s=args.step_s)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
    print(f"File: {report['file']} ({report['duration_s']}s, {report['sample_rate']}Hz, peak {report['peak_dbfs']} dBFS)")
    print(f"Envelope AM: depth={report['envelope_am']['depth']} @ {report['envelope_am']['peak_hz']} Hz")
    for seg in report["band_energy_progression"]:
        print(f"  Bands {seg['range_s'][0]:.1f}-{seg['range_s'][1]:.1f}s: {seg['bands_pct']}")
    for row in report["timeline"][::2]:
        pk_str = ", ".join(f"{p['freq_hz']:.0f}Hz({p['rel_db']:+.0f}dB)" for p in row["peaks"][:5])
        print(f"  t={row['t_s']:5.1f}s rms={row['rms_dbfs']:5.1f}dB | {pk_str}")


if __name__ == "__main__":
    main()
