/**
 * sw.js — Service Worker for PDF2Word Suite (100% Offline PWA)
 * Works seamlessly both at root (localhost) and subpath (/PDF2Word/ on GitHub Pages).
 */

const APP_CACHE = "pdf2word-app-v10";
const CDN_CACHE = "pdf2word-cdn-v3";

const APP_SHELL_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon.svg",
  "./assets/santa-sleigh.webp",
  "./assets/tet-lion-dance.webp",
  "./js/docx-preview-alias.js",
  "./js/vi-postprocess.js",
  "./js/docx-builder.js",
  "./js/converter.js",
  "./js/pdf-preview.js",
  "./js/pdf-tools.js",
  "./js/pdf-sign.js",
  "./js/pwa.js",
  "./js/seasonal-effects.js",
  "./js/app.js",
];

const CORE_CDN_ASSETS = [
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js",
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js",
  "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js",
  "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js",
  "https://cdn.jsdelivr.net/npm/docx-preview@0.3.3/dist/docx-preview.min.js",
  "https://cdn.jsdelivr.net/npm/modern-screenshot@4.6.8/dist/index.min.js",
  "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js",
  "https://cdn.jsdelivr.net/npm/docx@9/dist/index.iife.js",
  "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js",
];

const CACHEABLE_CDN_HOSTS = new Set([
  "cdn.jsdelivr.net",
  "unpkg.com",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const appCache = await caches.open(APP_CACHE);
      await appCache.addAll(APP_SHELL_ASSETS);

      const cdnCache = await caches.open(CDN_CACHE);
      await Promise.allSettled(
        CORE_CDN_ASSETS.map(async (url) => {
          const existing = await cdnCache.match(url);
          if (existing) return;
          const resp = await fetch(url, { mode: "cors" });
          if (resp && resp.ok) {
            await cdnCache.put(url, resp.clone());
          }
        })
      );

      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([APP_CACHE, CDN_CACHE]);
      const names = await caches.keys();
      await Promise.all(names.filter((n) => !keep.has(n)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  // 1. Same-origin App Shell: Network-First with Cache Fallback (always fresh online, instant offline)
  if (url.origin === self.location.origin) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_CACHE);
        try {
          const netResp = await fetch(req);
          if (netResp && netResp.ok) {
            cache.put(req, netResp.clone());
          }
          return netResp;
        } catch (_) {
          const cached = await cache.match(req, { ignoreSearch: true });
          if (cached) return cached;
          if (req.mode === "navigate") {
            const fallback = await cache.match("./index.html");
            if (fallback) return fallback;
          }
          throw new Error("Offline and resource not cached");
        }
      })()
    );
    return;
  }

  // 2. Versioned CDN libs, OCR WASM, traineddata, PDF.js cmaps & fonts: Cache-First + Runtime Cache
  if (CACHEABLE_CDN_HOSTS.has(url.hostname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CDN_CACHE);
        const cached = await cache.match(req);
        if (cached) return cached;

        const netResp = await fetch(req);
        if (netResp && (netResp.ok || netResp.type === "opaque")) {
          cache.put(req, netResp.clone());
        }
        return netResp;
      })()
    );
  }
});
