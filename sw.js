const CACHE_NAME = "train-motor-v12";

const CORE_ASSETS = [
  "./",
  "./index.html",
  "./common/theme.css",
  "./common/ui.js",
  "./motor/",
  "./motor/index.html",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
  "./src/dsp/physics-kernel.js",
  "./src/dsp/door-synth.js",
  "./src/dsp/vis-chime-synth.js",
  "./src/profiles.js",
  "./src/ui/gps-speedometer.js",
  "./src/ui/workbench.js",
  "./ride/",
  "./ride/index.html",
  "./ride/stations.js",
  "./ride/trajectory.js",
  "./ride/datasource.js",
  "./ride/audio.js",
  "./ride/led-spec.js",
  "./ride/led-fonts.js",
  "./ride/vis-feed.js",
  "./ride/data/lines.json",
  "./ride/data/vis-lines.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          CORE_ASSETS.map((asset) => cache.add(asset).catch(() => {}))
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: true }).then((cached) => {
          if (cached) return cached;
          if (req.mode === "navigate") {
            if (url.pathname.indexOf("/ride") !== -1) {
              return caches.match("./ride/index.html");
            }
            if (url.pathname.indexOf("/motor") !== -1) {
              return caches.match("./motor/index.html");
            }
            return caches.match("./index.html");
          }
          return new Response("Offline", { status: 503, statusText: "Offline" });
        })
      )
  );
});
