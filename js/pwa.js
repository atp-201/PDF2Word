/**
 * pwa.js
 * Registers the Service Worker, handles native PWA installation ("Cài App") on
 * Windows/Mac/Android/iOS, and provides 1-click offline OCR pack caching ("Tải dùng Offline").
 */

(function () {
  "use strict";

  const OFFLINE_READY_KEY = "pdf2word-offline-ocr-ready-v1";
  let deferredInstallPrompt = null;

  function isStandaloneMode() {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true
    );
  }

  function isIosSafari() {
    const ua = window.navigator.userAgent || "";
    const isIos = /iphone|ipad|ipod/i.test(ua);
    const isSafari = /safari/i.test(ua) && !/crios|fxios|edgios/i.test(ua);
    return isIos && isSafari;
  }

  function showInstallGuideModal() {
    const existing = document.getElementById("pwaInstallGuideModal");
    if (existing) existing.remove();

    const modal = document.createElement("div");
    modal.id = "pwaInstallGuideModal";
    modal.className = "pdf-modal-backdrop";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");

    const ios = isIosSafari();
    const stepsHtml = ios
      ? `
        <ol class="pwa-guide-steps">
          <li>Nhấn vào biểu tượng <strong>Chia sẻ (Share ↑)</strong> ở thanh công cụ phía dưới trình duyệt Safari.</li>
          <li>Cuộn xuống và chọn <strong>Thêm vào Màn hình chính (Add to Home Screen)</strong>.</li>
          <li>Nhấn <strong>Thêm (Add)</strong> — biểu tượng <strong>PDF2Word</strong> sẽ xuất hiện như một ứng dụng độc lập và chạy được khi tắt mạng.</li>
        </ol>
      `
      : `
        <ol class="pwa-guide-steps">
          <li>Trên <strong>PC (Chrome / Edge)</strong>: Nhấn vào biểu tượng <strong>Cài đặt ứng dụng</strong> ở góc phải thanh địa chỉ (hoặc menu <code>⋮</code> → <em>Lưu và chia sẻ → Cài đặt trang dưới dạng ứng dụng</em>).</li>
          <li>Trên <strong>Android (Chrome)</strong>: Nhấn menu <code>⋮</code> ở góc trên phải → chọn <strong>Cài đặt ứng dụng</strong> hoặc <strong>Thêm vào màn hình chính</strong>.</li>
          <li>Để chạy <strong>OCR Tiếng Việt không cần mạng</strong>, nhớ bấm nút <strong>Tải dùng Offline</strong> 1 lần trước khi tắt Wi-Fi / 4G.</li>
        </ol>
      `;

    modal.innerHTML = `
      <div class="pwa-guide-card">
        <div class="pwa-guide-head">
          <h3>Cài đặt PDF2Word làm App Offline</h3>
          <button type="button" class="mini-btn" id="closePwaGuideBtn" aria-label="Đóng">×</button>
        </div>
        ${stepsHtml}
        <div class="pwa-guide-foot">
          <button type="button" class="btn-primary btn-sm-h" id="okPwaGuideBtn">Đã hiểu</button>
        </div>
      </div>
    `;

    const close = () => modal.remove();
    modal.addEventListener("click", (e) => {
      if (e.target === modal) close();
    });
    modal.querySelector("#closePwaGuideBtn").addEventListener("click", close);
    modal.querySelector("#okPwaGuideBtn").addEventListener("click", close);
    document.body.appendChild(modal);
  }

  async function initPwa() {
    const installBtn = document.getElementById("installAppBtn");
    const offlineBtn = document.getElementById("offlinePrepBtn");
    const privacyPill = document.getElementById("privacyPill");

    // 1. Register Service Worker
    if ("serviceWorker" in navigator) {
      try {
        const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
        if (reg.waiting) {
          reg.waiting.postMessage({ type: "SKIP_WAITING" });
        }
      } catch (err) {
        console.warn("Service Worker registration skipped:", err);
      }
    }

    // 2. Online / Offline status indicator
    const syncNetworkBadge = () => {
      if (!privacyPill) return;
      if (!navigator.onLine) {
        privacyPill.classList.add("is-offline");
        privacyPill.innerHTML = "⚡ Đang chạy Offline";
      } else {
        privacyPill.classList.remove("is-offline");
        privacyPill.innerHTML = `
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
            <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
          </svg>
          100% xử lý trên trình duyệt
        `;
      }
    };

    syncNetworkBadge();
    window.addEventListener("online", syncNetworkBadge);
    window.addEventListener("offline", syncNetworkBadge);

    // 3. Install App Button (Windows/Mac/Android native prompt + iOS Safari guide)
    if (installBtn) {
      if (isStandaloneMode()) {
        installBtn.classList.add("hidden");
      } else {
        // Show install button so users on iOS or desktop always have an obvious install path
        installBtn.classList.remove("hidden");
      }

      window.addEventListener("beforeinstallprompt", (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
        if (!isStandaloneMode()) {
          installBtn.classList.remove("hidden");
        }
      });

      window.addEventListener("appinstalled", () => {
        deferredInstallPrompt = null;
        installBtn.classList.add("hidden");
      });

      installBtn.addEventListener("click", async () => {
        if (deferredInstallPrompt) {
          deferredInstallPrompt.prompt();
          const { outcome } = await deferredInstallPrompt.userChoice;
          if (outcome === "accepted") {
            deferredInstallPrompt = null;
            installBtn.classList.add("hidden");
          }
        } else {
          showInstallGuideModal();
        }
      });
    }

    // 4. 1-Click Offline OCR Pack Preparation ("Tải dùng Offline")
    if (offlineBtn) {
      const markReady = () => {
        offlineBtn.classList.add("offline-ready");
        offlineBtn.textContent = "✓ Sẵn sàng Offline";
        offlineBtn.title = "Toàn bộ 7 công cụ và gói OCR Tiếng Việt đã được lưu sẵn — bạn có thể tắt mạng và dùng bình thường!";
      };

      if (localStorage.getItem(OFFLINE_READY_KEY) === "1") {
        markReady();
      }

      offlineBtn.addEventListener("click", async () => {
        if (!navigator.onLine) {
          if (localStorage.getItem(OFFLINE_READY_KEY) === "1") {
            markReady();
          } else {
            offlineBtn.textContent = "Cần mạng để tải gói OCR";
          }
          return;
        }

        offlineBtn.disabled = true;
        offlineBtn.textContent = "Đang lưu gói Offline...";

        try {
          // Ensure SW is active and caches the PDF.js worker script
          if (window.PdfConverter && typeof window.PdfConverter.prefetchOfflineAssets === "function") {
            await window.PdfConverter.prefetchOfflineAssets((pct) => {
              offlineBtn.textContent = `Đang tải OCR (${pct}%)...`;
            });
          } else if (window.Tesseract && window.Tesseract.createWorker) {
            const w = await window.Tesseract.createWorker("vie", 1, {
              logger: (m) => {
                if (m && typeof m.progress === "number") {
                  offlineBtn.textContent = `Đang tải OCR (${Math.round(m.progress * 100)}%)...`;
                }
              },
            });
            await w.terminate();
          }

          localStorage.setItem(OFFLINE_READY_KEY, "1");
          markReady();
        } catch (err) {
          console.error("Offline preload error:", err);
          offlineBtn.textContent = "Thử tải Offline lại";
        } finally {
          offlineBtn.disabled = false;
        }
      });
    }
  }

  document.addEventListener("DOMContentLoaded", initPwa);
})();
