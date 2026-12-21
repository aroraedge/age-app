// Service worker: offline app shell + push notifications.
const CACHE = "icr-v13";
const SHELL = ["./", "index.html", "styles.css", "app.js", "lib.js", "api.js", "job.js", "screens.js", "calendar.js", "gantt.js", "offline.js", "lineitems.js", "eti.js", "items.js", "estimates.js", "chat.js", "config.js", "manifest.webmanifest", "icons/icon-192.png", "icons/logo-light.png", "icons/logo-dark.png", "vendor/htm-preact.js", "vendor/supabase-2.120.0.js"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && !k.endsWith("-cdn")).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Network first for our own files (so updates show up), cache as fallback when offline.
// Fonts (the only outside files the app uses): use the saved copy right away, refresh it in the
// background, so the app looks right with no signal.
const CDN = /^(fonts\.googleapis\.com|fonts\.gstatic\.com)$/;
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (CDN.test(url.hostname)) {
    e.respondWith(caches.open(CACHE + "-cdn").then(async (c) => {
      const hit = await c.match(e.request);
      const net = fetch(e.request).then((res) => { if (res.ok || res.type === "opaque") c.put(e.request, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }
  if (url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("index.html")))
  );
});

self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (_) { data = { title: "ICR", body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(data.title || "ICR", {
    body: data.body || "",
    icon: "icons/icon-192.png",
    badge: "icons/badge-96.png",
    data: { url: data.url || "./" },
    tag: data.tag,
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || "./", self.registration.scope).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) {
      if (c.url.startsWith(self.registration.scope)) { await c.focus(); return c.navigate(target); }
    }
    return self.clients.openWindow(target);
  })());
});
