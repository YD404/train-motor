/**
 * Geolocation API 速度計測と Screen Wake Lock API 管理モジュール
 * - watchPosition の coords.speed (m/s -> km/h) を優先使用
 * - coords.speed が null の場合は前回座標・時刻の差分から Haversine 距離 / 時間でフォールバック算出
 * - 通信途絶・GPS途絶時は直前に計測した速度を維持する
 * - 計測中は Screen Wake Lock を取得し、visibilitychange 復帰時に再取得する
 */
(function (root) {
  "use strict";

  var EARTH_RADIUS_M = 6371000;

  function toRad(deg) {
    return (deg * Math.PI) / 180;
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    var dLat = toRad(lat2 - lat1);
    var dLon = toRad(lon2 - lon1);
    var a =
      Math.sin(dLat * 0.5) * Math.sin(dLat * 0.5) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
      Math.sin(dLon * 0.5) * Math.sin(dLon * 0.5);
    return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  }

  function createGpsSpeedometer(callbacks) {
    var cb = callbacks || {};
    var watchId = null;
    var active = false;
    var wakeLock = null;
    var wakeLockHeld = false;
    var watchdogId = null;

    var prevFix = null;
    var smoothedKmh = null;
    var lastValidKmh = 0;
    var lastAccuracy = null;
    var lastSource = "none";
    var status = "idle";

    function emitState() {
      if (typeof cb.onStateChange === "function") {
        cb.onStateChange({
          active: active,
          status: status,
          speedKmh: lastValidKmh,
          accuracyM: lastAccuracy,
          source: lastSource,
          wakeLock: wakeLockHeld
        });
      }
    }

    function clearWatchdog() {
      if (watchdogId !== null) {
        clearTimeout(watchdogId);
        watchdogId = null;
      }
    }

    function armWatchdog() {
      clearWatchdog();
      if (!active) return;
      watchdogId = setTimeout(function () {
        if (!active) return;
        status = "lost";
        emitState();
      }, 6500);
    }

    async function requestWakeLock() {
      if (!active) return;
      if (typeof navigator === "undefined" || !("wakeLock" in navigator)) {
        wakeLockHeld = false;
        emitState();
        return;
      }
      try {
        var lock = await navigator.wakeLock.request("screen");
        if (!active) {
          try { await lock.release(); } catch (_) {}
          return;
        }
        wakeLock = lock;
        wakeLockHeld = true;
        lock.addEventListener("release", function () {
          if (wakeLock === lock) {
            wakeLockHeld = false;
            emitState();
          }
        });
        emitState();
      } catch (_) {
        wakeLockHeld = false;
        emitState();
      }
    }

    async function releaseWakeLock() {
      var lock = wakeLock;
      wakeLock = null;
      wakeLockHeld = false;
      if (lock) {
        try { await lock.release(); } catch (_) {}
      }
      emitState();
    }

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", function () {
        if (active && document.visibilityState === "visible") {
          requestWakeLock();
        }
      });
    }

    function handlePosition(position) {
      if (!active || !position || !position.coords) return;
      var c = position.coords;
      var ts = typeof position.timestamp === "number" ? position.timestamp : Date.now();
      var acc = typeof c.accuracy === "number" && isFinite(c.accuracy) ? c.accuracy : null;
      lastAccuracy = acc;

      var rawKmh = null;
      var src = "none";

      if (c.speed !== null && typeof c.speed === "number" && isFinite(c.speed) && c.speed >= 0) {
        rawKmh = c.speed * 3.6;
        src = "sensor";
        /* 静止時の微小ドリフト除去 */
        if (rawKmh < 1.0 && (acc === null || acc > 20)) {
          rawKmh = 0;
        }
      } else if (prevFix !== null) {
        var dtSec = (ts - prevFix.ts) / 1000;
        if (dtSec >= 0.4 && dtSec <= 15 && (acc === null || acc <= 80)) {
          var distM = haversineMeters(prevFix.lat, prevFix.lon, c.latitude, c.longitude);
          var noiseFloorM = Math.max(2.0, (acc || 10) * 0.25);
          if (distM < noiseFloorM) {
            rawKmh = 0;
            src = "fallback";
          } else {
            var calcKmh = (distM / dtSec) * 3.6;
            if (calcKmh <= 350) {
              rawKmh = calcKmh;
              src = "fallback";
            }
          }
        }
      }

      if (acc === null || acc <= 80) {
        prevFix = { lat: c.latitude, lon: c.longitude, ts: ts };
      }

      armWatchdog();

      if (rawKmh !== null) {
        if (rawKmh < 0.6) {
          smoothedKmh = 0;
        } else if (smoothedKmh === null) {
          smoothedKmh = rawKmh;
        } else {
          smoothedKmh = smoothedKmh * 0.35 + rawKmh * 0.65;
        }
        lastValidKmh = smoothedKmh;
        lastSource = src;
        status = "tracking";
        if (typeof cb.onSpeed === "function") {
          cb.onSpeed(lastValidKmh, {
            accuracyM: acc,
            source: src,
            timestamp: ts
          });
        }
      } else if (status === "acquiring") {
        status = "acquiring";
      }

      emitState();
    }

    function handleError(err) {
      if (!active) return;
      var code = err && typeof err.code === "number" ? err.code : 0;
      if (code === 1) {
        /* PERMISSION_DENIED のみ監視終了 */
        stop("denied");
        return;
      }
      /* POSITION_UNAVAILABLE / TIMEOUT は直前速度を維持したまま再受信を待つ */
      prevFix = null;
      status = "lost";
      emitState();
    }

    function start() {
      if (active) return true;
      if (typeof navigator === "undefined" || !navigator.geolocation) {
        status = "unsupported";
        emitState();
        return false;
      }
      if (typeof window !== "undefined" && window.isSecureContext === false) {
        status = "insecure";
        emitState();
        return false;
      }

      active = true;
      prevFix = null;
      smoothedKmh = null;
      lastAccuracy = null;
      lastSource = "none";
      status = "acquiring";

      try {
        watchId = navigator.geolocation.watchPosition(handlePosition, handleError, {
          enableHighAccuracy: true,
          maximumAge: 0,
          timeout: 5000
        });
      } catch (_) {
        active = false;
        status = "unsupported";
        emitState();
        return false;
      }

      armWatchdog();
      requestWakeLock();
      emitState();
      return true;
    }

    function stop(nextStatus) {
      clearWatchdog();
      if (watchId !== null && typeof navigator !== "undefined" && navigator.geolocation) {
        try { navigator.geolocation.clearWatch(watchId); } catch (_) {}
      }
      watchId = null;
      active = false;
      prevFix = null;
      smoothedKmh = null;
      status = nextStatus || "idle";
      releaseWakeLock();
      emitState();
    }

    return {
      start: start,
      stop: stop,
      isActive: function () { return active; },
      getStatus: function () { return status; },
      getLastSpeedKmh: function () { return lastValidKmh; }
    };
  }

  root.createGpsSpeedometer = createGpsSpeedometer;
})(typeof globalThis !== "undefined" ? globalThis : this);
