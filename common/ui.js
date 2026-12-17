(function (global) {
  "use strict";

  var THEME_STORAGE_KEY = "train-motor-theme";
  var scriptEl = document.currentScript;
  var scriptSrc = scriptEl && scriptEl.src ? scriptEl.src : "";

  function readStoredTheme() {
    try {
      var v = global.localStorage.getItem(THEME_STORAGE_KEY);
      if (v === "light" || v === "dark" || v === "auto") return v;
    } catch (_) {}
    return "auto";
  }

  function applyTheme(choice) {
    var normalized = (choice === "light" || choice === "dark") ? choice : "auto";
    if (normalized === "auto") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", normalized);
    }
    try {
      global.localStorage.setItem(THEME_STORAGE_KEY, normalized);
    } catch (_) {}
    syncThemeButtons(document, normalized);
    return normalized;
  }

  function getTheme() {
    var attr = document.documentElement.getAttribute("data-theme");
    if (attr === "light" || attr === "dark") return attr;
    return "auto";
  }

  function syncThemeButtons(root, active) {
    var target = root || document;
    var current = active || getTheme();
    var btns = target.querySelectorAll("[data-theme-choice]");
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      b.setAttribute("aria-pressed", String(b.getAttribute("data-theme-choice") === current));
    }
  }

  function initThemeControls(root) {
    var target = root || document;
    var current = getTheme();
    syncThemeButtons(target, current);
    var btns = target.querySelectorAll("[data-theme-choice]");
    for (var i = 0; i < btns.length; i++) {
      (function (btn) {
        if (btn._appUiThemeBound) return;
        btn._appUiThemeBound = true;
        btn.addEventListener("click", function () {
          applyTheme(btn.getAttribute("data-theme-choice"));
        });
      })(btns[i]);
    }
  }

  // Snackbar 状態管理
  var snackHost = null;
  var snackEl = null;
  var snackHideTimer = null;
  var snackClearTimer = null;

  function ensureSnackbar() {
    if (snackEl) return snackEl;
    if (!document.body) return null;
    snackHost = document.createElement("div");
    snackHost.className = "md-snackbar-host";
    snackEl = document.createElement("div");
    snackEl.className = "md-snackbar";
    snackEl.setAttribute("role", "status");
    snackEl.setAttribute("aria-live", "polite");
    snackEl.hidden = true;
    snackHost.appendChild(snackEl);
    document.body.appendChild(snackHost);
    return snackEl;
  }

  function showSnackbar(message, options) {
    if (!message) return;
    var opts = options || {};
    var duration = typeof opts.duration === "number" && opts.duration > 0 ? opts.duration : 3500;
    var run = function () {
      var el = ensureSnackbar();
      if (!el) return;
      if (snackHideTimer) {
        clearTimeout(snackHideTimer);
        snackHideTimer = null;
      }
      if (snackClearTimer) {
        clearTimeout(snackClearTimer);
        snackClearTimer = null;
      }
      el.textContent = String(message);
      el.hidden = false;
      // 再トリガ用に強制リフローしてクラス付与
      void el.offsetWidth;
      el.classList.add("is-open");

      snackHideTimer = setTimeout(function () {
        el.classList.remove("is-open");
        snackClearTimer = setTimeout(function () {
          el.hidden = true;
          snackClearTimer = null;
        }, 180);
        snackHideTimer = null;
      }, duration);
    };

    if (document.body) {
      run();
    } else {
      document.addEventListener("DOMContentLoaded", run, { once: true });
    }
  }

  // Service Worker 登録
  var swRegistered = false;

  function resolveDefaultSw() {
    if (scriptSrc) {
      try {
        var swUrl = new URL("../sw.js", scriptSrc);
        var scopeUrl = new URL("../", scriptSrc);
        return { url: swUrl.href, scope: scopeUrl.pathname };
      } catch (_) {}
    }
    return { url: "./sw.js", scope: "./" };
  }

  function registerServiceWorker(swUrl, scope) {
    if (swRegistered || !("serviceWorker" in navigator)) return;
    swRegistered = true;
    var def = resolveDefaultSw();
    var targetUrl = swUrl || def.url;
    var targetScope = scope || def.scope;
    var doRegister = function () {
      navigator.serviceWorker.register(targetUrl, { scope: targetScope }).catch(function () {});
    };
    if (document.readyState === "complete") {
      doRegister();
    } else {
      global.addEventListener("load", doRegister, { once: true });
    }
  }

  // 初期化時に保存済みテーマを即時適用し、Service Worker 登録を予約
  applyTheme(readStoredTheme());
  registerServiceWorker();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      initThemeControls(document);
    });
  } else {
    initThemeControls(document);
  }

  global.AppUI = {
    setTheme: applyTheme,
    getTheme: getTheme,
    initThemeControls: initThemeControls,
    showSnackbar: showSnackbar,
    registerServiceWorker: registerServiceWorker
  };
})(window);
