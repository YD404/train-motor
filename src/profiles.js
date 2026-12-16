/**
 * JR東日本 E231系1000番台初期車 (小山車両センター / SC59A / MT73) 物理プロファイル
 *
 * 実車諸元・運転曲線:
 * - 主制御装置: SC59A (日立製2レベルIGBT 3.3kV/1200A、ベクトル制御、非同期→広域3パルス→1パルス)
 * - 主電動機: MT73 (95kW 4極かご形三相誘導電動機)、歯車比 7.07 (14:99)、動輪径 860mm
 * - 近郊形加速特性: 起動加速度 2.3 km/h/s、定トルク域(0〜45km/h)→定出力域(45〜75km/h)→特性域(75〜120km/h)
 * - 走行抵抗: 10両(4M6T)標準 国鉄・鉄道総研2次式(Davis式)
 * - マスコン: 力行5段(P1〜P5)・切(N)・常用ブレーキ8段(B1〜B8、常用最大4.2 km/h/s)
 */
(function (root) {
  "use strict";

  var E231_1000_PROFILE = {
    meta: {
      id: "e231_1000_sc59a",
      name: "E231系1000番台初期車 (SC59A / MT73 / 日立2レベルIGBT)",
      shortName: "E231-1000"
    },
    mechanics: {
      wheel_diameter_mm: 860,
      gear_ratio: 7.07,
      pinion_teeth: 14,
      pole_pairs: 2,
      rotor_slots: 28,
      fan_blades: 12,
      rated_slip_hz: 1.45,
      max_speed_kmh: 120,
      accel_kmh_s: 2.3,
      /* 3領域引張力特性の境界速度 */
      base_speed_kmh: 45,
      char_speed_kmh: 75,
      /* 常用最大減速度(B8)と回生ブレーキ失効区間 */
      max_service_decel_kmh_s: 4.2,
      regen_max_equiv_kmh_s: 2.8,
      regen_fade_hi_kmh: 6.0,
      regen_fade_lo_kmh: 1.5,
      /* 10両(4M6T) 走行抵抗 r(v) = a + b*v + c*v^2 [kgf/t], 換算質量係数 30.9 kgf/t per (km/h/s) */
      resistance: {
        a_kgf_t: 1.45,
        b_kgf_t_per_kmh: 0.0197,
        c_kgf_t_per_kmh2: 0.00031,
        kgf_t_per_kmhs: 30.9
      },
      /* E231系 力行ノッチ(P1〜P5)のトルク比と均衡目標速度 */
      power_notches: [
        { id: "P1", label: "力行1", torque_ratio: 0.36, balance_kmh: 18 },
        { id: "P2", label: "力行2", torque_ratio: 0.56, balance_kmh: 48 },
        { id: "P3", label: "力行3", torque_ratio: 0.76, balance_kmh: 85 },
        { id: "P4", label: "力行4", torque_ratio: 0.90, balance_kmh: 112 },
        { id: "P5", label: "力行5", torque_ratio: 1.00, balance_kmh: null }
      ]
    },
    inverter: {
      jerk_tau_ms: 80,
      boost_mod: 0.055,
      async_carrier_hz: 1050,
      random_width_hz: 5,
      sync_start_f1_hz: 62,
      one_pulse_f1_hz: 105,
      crash: {
        start_f1_hz: 27,
        bottom_f1_hz: 52,
        bottom_fc_hz: 730,
        peak_fc_hz: 1260
      }
    },
    defaults: {
      masterGain: 0.72,
      carrierBaseHz: 1050,
      crashBottomHz: 730,
      modulationScheme: "svpwm",
      listeningMode: "raw",
      r0Gain: 1.70,
      r4Gain: 1.22,
      saturation: 1.05,
      slotDepth: 0.042,
      gearGain: 0.52,
      fanGain: 0.78,
      railGain: 0.65,
      coastMotorGain: 0.42,
      sivGain: 0.05,
      randomCarrierHz: 5
    },
    siv: {
      out_freq_hz: 50,
      carrier_hz: 7500,
      mod_index: 0.85,
      jitter_hz: 15,
      lpf_cutoff_hz: 1140,
      hum_level: 0.45,
      pwm_level: 0.35,
      noise_level: 0.02
    },
    modal: {
      breathing_r0: [
        { freq_hz: 720, q: 5.5, gain: 0.70 },
        { freq_hz: 1180, q: 6.5, gain: 0.65 },
        { freq_hz: 2120, q: 7.5, gain: 0.95 },
        { freq_hz: 3250, q: 8.0, gain: 0.45 },
        { freq_hz: 4300, q: 7.0, gain: 0.28 }
      ],
      elliptic_r4: [
        { freq_hz: 310, q: 4.5, gain: 0.85 },
        { freq_hz: 640, q: 5.5, gain: 0.90 },
        { freq_hz: 1360, q: 6.0, gain: 0.55 },
        { freq_hz: 2450, q: 6.5, gain: 0.40 }
      ],
      gearbox: [
        { freq_hz: 520, q: 4.0, gain: 0.75 },
        { freq_hz: 1180, q: 5.0, gain: 0.65 },
        { freq_hz: 2450, q: 6.0, gain: 0.42 }
      ]
    }
  };

  var VEHICLE_PROFILES = {
    e231_1000_sc59a: E231_1000_PROFILE
  };

  function cloneProfile() {
    return JSON.parse(JSON.stringify(E231_1000_PROFILE));
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      E231_1000_PROFILE: E231_1000_PROFILE,
      VEHICLE_PROFILES: VEHICLE_PROFILES,
      cloneProfile: cloneProfile
    };
  } else {
    root.E231_1000_PROFILE = E231_1000_PROFILE;
    root.VEHICLE_PROFILES = VEHICLE_PROFILES;
    root.cloneProfile = cloneProfile;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
