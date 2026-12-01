/**
 * pdf-preview.js
 * Shared Result PDF Preview Modal powered by PDF.js.
 * Renders the actual generated pdf-lib output bytes (single PDF or multi-file Split bundle)
 * so users can visually inspect every page, zoom in/out, switch split parts, and download
 * or return to edit.
 */

(function (global) {
  "use strict";

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  let modalRoot = null;
  let activeRenderToken = 0;

  function ensureModalDom() {
    if (modalRoot) return modalRoot;

    const root = document.createElement("div");
    root.id = "pdfPreviewModal";
    root.className = "pdf-modal-backdrop hidden";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Xem trước file PDF kết quả");

    root.innerHTML = `
      <div class="pdf-modal-dialog">
        <div class="pdf-modal-head">
          <div class="pdf-modal-title-wrap">
            <h2 id="pdfPreviewTitle" class="pdf-modal-title">Xem trước PDF kết quả</h2>
            <div id="pdfPreviewMeta" class="pdf-modal-meta">Đang tải...</div>
          </div>
          <div class="pdf-modal-actions">
            <div class="pdf-zoom-group" aria-label="Phóng to / thu nhỏ">
              <button id="pdfZoomOutBtn" class="mini-btn" type="button" title="Thu nhỏ">−</button>
              <span id="pdfZoomLabel" class="pdf-zoom-label">100%</span>
              <button id="pdfZoomInBtn" class="mini-btn" type="button" title="Phóng to">+</button>
            </div>
            <button id="pdfDownloadSingleBtn" class="btn-secondary-sm hidden" type="button">Tải phần này (.pdf)</button>
            <button id="pdfDownloadPrimaryBtn" class="btn-success-sm" type="button">Tải xuống PDF</button>
            <button id="pdfCloseModalBtn" class="btn-ghost-sm" type="button">Đóng để sửa tiếp</button>
          </div>
        </div>
        <div id="pdfPreviewPartsBar" class="pdf-modal-parts hidden"></div>
        <div id="pdfPreviewBody" class="pdf-modal-body"></div>
      </div>
    `;

    root.addEventListener("click", (e) => {
      if (e.target === root) close();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && modalRoot && !modalRoot.classList.contains("hidden")) {
        close();
      }
    });

    document.body.appendChild(root);
    modalRoot = root;
    return root;
  }

  const state = {
    files: [], // [{ name, bytes }]
    activeIdx: 0,
    zipBlob: null,
    zipFilename: "",
    zoom: 1.0,
  };

  function close() {
    if (!modalRoot) return;
    activeRenderToken++;
    modalRoot.classList.add("hidden");
    document.body.style.overflow = "";
  }

  async function renderActivePdf() {
    const token = ++activeRenderToken;
    const body = modalRoot.querySelector("#pdfPreviewBody");
    const metaEl = modalRoot.querySelector("#pdfPreviewMeta");
    const zoomLabel = modalRoot.querySelector("#pdfZoomLabel");

    const activeFile = state.files[state.activeIdx];
    if (!activeFile) return;

    zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
    body.innerHTML = '<div class="pdf-modal-loading">Đang kết xuất bản xem trước PDF...</div>';

    try {
      const pdfDoc = await global.PdfConverter.loadPdfDocument(activeFile.bytes);
      if (token !== activeRenderToken) return;

      const numPages = pdfDoc.numPages;
      metaEl.textContent = `${activeFile.name} • ${numPages} trang • ${formatBytes(activeFile.bytes.byteLength)}`;

      body.innerHTML = "";
      const list = document.createElement("div");
      list.className = "pdf-preview-pages";
      body.appendChild(list);

      // Render pages progressively so the first page appears almost instantly
      for (let pNum = 1; pNum <= numPages; pNum++) {
        if (token !== activeRenderToken) return;

        const page = await pdfDoc.getPage(pNum);
        if (token !== activeRenderToken) return;

        const baseVp = page.getViewport({ scale: 1.0 });
        const targetBaseWidth = Math.min(760, Math.max(320, body.clientWidth - 64));
        const scale = (targetBaseWidth / Math.max(1, baseVp.width)) * state.zoom;
        const vp = page.getViewport({ scale });

        const pageWrap = document.createElement("div");
        pageWrap.className = "pdf-preview-page-wrap";

        const label = document.createElement("div");
        label.className = "pdf-preview-page-label";
        label.textContent = `Trang ${pNum} / ${numPages}`;

        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(vp.width));
        canvas.height = Math.max(1, Math.floor(vp.height));
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        if (token !== activeRenderToken) return;

        pageWrap.append(label, canvas);
        list.appendChild(pageWrap);
      }
    } catch (err) {
      if (token !== activeRenderToken) return;
      body.innerHTML = `<div class="alert-box error" style="margin:20px;">Không thể hiển thị xem trước PDF: ${err?.message || "Lỗi không xác định"}</div>`;
    }
  }

  function renderPartsBar() {
    const partsBar = modalRoot.querySelector("#pdfPreviewPartsBar");
    if (state.files.length <= 1) {
      partsBar.classList.add("hidden");
      partsBar.innerHTML = "";
      return;
    }

    partsBar.classList.remove("hidden");
    partsBar.innerHTML = "";

    state.files.forEach((f, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `pdf-part-tab${idx === state.activeIdx ? " active" : ""}`;
      btn.textContent = `Phần ${idx + 1}: ${f.name}`;
      btn.addEventListener("click", () => {
        if (state.activeIdx === idx) return;
        state.activeIdx = idx;
        renderPartsBar();
        renderActivePdf();
      });
      partsBar.appendChild(btn);
    });
  }

  function bindControlsOnce() {
    if (modalRoot.dataset.bound === "1") return;
    modalRoot.dataset.bound = "1";

    modalRoot.querySelector("#pdfCloseModalBtn").addEventListener("click", close);

    modalRoot.querySelector("#pdfZoomOutBtn").addEventListener("click", () => {
      state.zoom = Math.max(0.6, Math.round((state.zoom - 0.15) * 100) / 100);
      renderActivePdf();
    });

    modalRoot.querySelector("#pdfZoomInBtn").addEventListener("click", () => {
      state.zoom = Math.min(1.8, Math.round((state.zoom + 0.15) * 100) / 100);
      renderActivePdf();
    });

    modalRoot.querySelector("#pdfDownloadSingleBtn").addEventListener("click", () => {
      const activeFile = state.files[state.activeIdx];
      if (!activeFile) return;
      triggerDownload(new Blob([activeFile.bytes], { type: "application/pdf" }), activeFile.name);
    });

    modalRoot.querySelector("#pdfDownloadPrimaryBtn").addEventListener("click", () => {
      if (state.zipBlob && state.zipFilename) {
        triggerDownload(state.zipBlob, state.zipFilename);
      } else {
        const activeFile = state.files[state.activeIdx];
        if (!activeFile) return;
        triggerDownload(new Blob([activeFile.bytes], { type: "application/pdf" }), activeFile.name);
      }
    });
  }

  function openSingle({ bytes, filename, title }) {
    ensureModalDom();
    bindControlsOnce();

    const safeBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    state.files = [{ name: filename || "output.pdf", bytes: safeBytes }];
    state.activeIdx = 0;
    state.zipBlob = null;
    state.zipFilename = "";
    state.zoom = 1.0;

    modalRoot.querySelector("#pdfPreviewTitle").textContent = title || "Xem trước file PDF kết quả";
    modalRoot.querySelector("#pdfDownloadSingleBtn").classList.add("hidden");
    modalRoot.querySelector("#pdfDownloadPrimaryBtn").textContent = "Tải xuống PDF";

    renderPartsBar();
    modalRoot.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    renderActivePdf();
  }

  function openMultiple({ files, zipBlob, zipFilename, title }) {
    ensureModalDom();
    bindControlsOnce();

    state.files = files.map((f) => ({
      name: f.name,
      bytes: f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes),
    }));
    state.activeIdx = 0;
    state.zipBlob = zipBlob;
    state.zipFilename = zipFilename || "tach-pdf.zip";
    state.zoom = 1.0;

    modalRoot.querySelector("#pdfPreviewTitle").textContent = title || `Xem trước ${files.length} file PDF đã tách`;
    modalRoot.querySelector("#pdfDownloadSingleBtn").classList.remove("hidden");
    modalRoot.querySelector("#pdfDownloadPrimaryBtn").textContent = `Tải tất cả (${files.length} file .zip)`;

    renderPartsBar();
    modalRoot.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    renderActivePdf();
  }

  global.PdfPreviewModal = {
    openSingle,
    openMultiple,
    close,
  };
})(window);
