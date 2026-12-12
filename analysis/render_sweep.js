/**
 * 物理モデリングDSPカーネルから加速〜惰行〜回生停止の検証用WAVを生成するCLI。
 * analyze_stft.py へ渡すことで、実車録音と同一条件のSTFT比較ができる。
 *
 * 使い方:
 *   node analysis/render_sweep.js [profileId] [output.wav] [listeningMode]
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { MotorPhysicsEngine } = require("../src/dsp/physics-kernel.js");
const { cloneProfile } = require("../src/profiles.js");

function writeWav16(filePath, samples, sampleRate) {
  const numSamples = samples.length;
  const buf = Buffer.alloc(44 + numSamples * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + numSamples * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(numSamples * 2, 40);
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  fs.writeFileSync(filePath, buf);
}

function main() {
  const profileId = process.argv[2] || "e231_1000_sc59a";
  const outPath = process.argv[3] || path.join(__dirname, "sweep_verify.wav");
  const listeningMode = process.argv[4] || "cabin";

  const sr = 48000;
  const profile = cloneProfile(profileId);
  const eng = new MotorPhysicsEngine(sr, profile);
  eng.updateOverrides({ listeningMode: listeningMode });

  /* 0→100km/h加速(20秒, 約2倍速相当) → 惰行(3秒) → 回生停止(15秒) = 計38秒 */
  const totalSec = 38;
  const totalSamples = sr * totalSec;
  const out = new Float32Array(totalSamples);
  const blk = new Float32Array(128);

  let v = 0;
  let torque = 0;
  const dtBlk = 128 / sr;

  for (let i = 0; i < totalSamples; i += 128) {
    const t = i / sr;
    let targetAcc = 0;
    let targetTq = 0;
    if (t < 20) {
      targetAcc = 5.0 * (v > 65 ? 65 / v : 1.0);
      targetTq = 0.92;
    } else if (t < 23) {
      targetAcc = -0.35;
      targetTq = 0.0;
    } else {
      targetAcc = v > 0.2 ? -6.5 : 0;
      targetTq = v > 1.5 ? -0.9 : (v > 0.2 ? -0.9 * (v / 1.5) : 0);
    }
    torque += (targetTq - torque) * (1 - Math.exp(-dtBlk / 0.08));
    v = Math.max(0, Math.min(profile.mechanics.max_speed_kmh, v + targetAcc * dtBlk));
    eng.setControl(v, torque, targetAcc);

    const len = Math.min(128, totalSamples - i);
    const sub = len === 128 ? blk : new Float32Array(len);
    eng.renderBlock(sub);
    out.set(sub, i);
  }

  writeWav16(outPath, out, sr);
  console.log(`Rendered ${totalSec}s sweep (${profileId}, ${listeningMode}) -> ${outPath}`);
}

main();
