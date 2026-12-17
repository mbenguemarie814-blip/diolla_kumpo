// Service worker de Kumpo Sentinel.
// - Met en cache l'interface (pour l'installation et un démarrage rapide).
// - Ne met JAMAIS en cache les appels /api/ : l'état du robot et les commandes passent
//   toujours par le réseau.
// Changer VERSION à chaque mise à jour de l'interface pour forcer le rafraîchissement.

const VERSION = "kumpo-v1.8.0";
const FICHIERS = [
  "/",
  "/index.html",
  "/css/app.css",
  "/js/app.js",
  "/manifest.json",
  "/icons/kumpo.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(FICHIERS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((cles) => Promise.all(cles.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) {
    return; // réseau direct
  }
  // Interface : réseau d'abord (pour avoir la dernière version), cache si hors ligne.
  event.respondWith(
    fetch(event.request)
      .then((r) => {
        if (r.ok) {
          const copie = r.clone();
          caches.open(VERSION).then((c) => c.put(event.request, copie));
        }
        return r;
      })
      .catch(() => caches.match(event.request).then((r) => r || caches.match("/index.html")))
  );
});
