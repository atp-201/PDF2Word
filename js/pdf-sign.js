/**
 * pdf-sign.js
 * Interactive browser-based Sign PDF Studio:
 * - Draw signature with mouse/touch (blue/black/red ink + thickness) OR upload transparent PNG/JPG stamp
 * - Drag & resize multiple signatures across multiple PDF pages
 * - Embeds crisp PNG signatures into exact PDF coordinates (supporting 0/90/180/270 page rotations) via pdf-lib
 */

(function () {
  "use strict";

  function showAlert(el, type, msg) {
    el.className = `alert-box ${type}`;
    el.textContent = msg;
    el.classList.remove("hidden");
  }

  function hideAlert(el) {
    el.classList.add("hidden");
    el.textContent = "";
  }

  function downloadPdfBytes(bytes, filename) {
    const blob = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  /**
   * Trim transparent whitespace around drawn signature strokes so the overlay hugs the ink tightly
   */
  function trimTransparentCanvas(canvas, pad = 10) {
    const W = canvas.width;
    const H = canvas.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const data = ctx.getImageData(0, 0, W, H).data;

    let minX = W;
    let minY = H;
    let maxX = -1;
    let maxY = -1;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const alpha = data[(y * W + x) * 4 + 3];
        if (alpha > 10) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX < minX || maxY < minY) return null;

    const tw = maxX - minX + 1;
    const th = maxY - minY + 1;
    const out = document.createElement("canvas");
    out.width = tw + pad * 2;
    out.height = th + pad * 2;
    const octx = out.getContext("2d");
    octx.drawImage(canvas, minX, minY, tw, th, pad, pad, tw, th);
    return out;
  }

  async function canvasToPngData(canvas) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    const pngBytes = new Uint8Array(await blob.arrayBuffer());
    const dataUrl = canvas.toDataURL("image/png");
    return { pngBytes, dataUrl, width: canvas.width, height: canvas.height };
  }

  async function imageFileToPngData(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error("Không thể đọc file ảnh chữ ký."));
        im.src = url;
      });

      const maxEdge = 900;
      const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return await canvasToPngData(canvas);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function initSignTool() {
    const dropZone = document.getElementById("signDropZone");
    const fileInput = document.getElementById("signFileInput");
    const workspace = document.getElementById("signWorkspace");
    const fileNameEl = document.getElementById("signFileName");
    const changeBtn = document.getElementById("signChangeBtn");

    const inkDots = document.querySelectorAll(".ink-dot");
    const strokeRange = document.getElementById("signStrokeRange");
    const clearPadBtn = document.getElementById("signClearPadBtn");
    const padCanvas = document.getElementById("signPadCanvas");
    const placeDrawBtn = document.getElementById("signPlaceDrawBtn");
    const imgInput = document.getElementById("signImgInput");
    const uploadImgBtn = document.getElementById("signUploadImgBtn");

    const placedCountEl = document.getElementById("signPlacedCount");
    const placedListEl = document.getElementById("signPlacedList");
    const saveBtn = document.getElementById("signSaveBtn");
    const alertEl = document.getElementById("signAlert");

    const prevPageBtn = document.getElementById("signPrevPageBtn");
    const nextPageBtn = document.getElementById("signNextPageBtn");
    const pageIndicator = document.getElementById("signPageIndicator");
    const pdfCanvas = document.getElementById("signPdfCanvas");
    const overlayLayer = document.getElementById("signOverlayLayer");

    const state = {
      name: "",
      bytes: null,
      pdfJsDoc: null,
      numPages: 0,
      currentPage: 1, // 1-based
      inkColor: "#1d4ed8",
      strokeWidth: 2.8,
      hasDrawn: false,
      placements: [], // [{ id, pageIndex (0-based), dataUrl, pngBytes, xRatio, yRatio, wRatio, hRatio, aspect, label }]
      nextId: 1,
    };

    /* -------------------- Drawing Pad -------------------- */
    const padCtx = padCanvas.getContext("2d", { willReadFrequently: true });
    let isDrawing = false;

    function getPadPoint(e) {
      const rect = padCanvas.getBoundingClientRect();
      return {
        x: ((e.clientX - rect.left) / rect.width) * padCanvas.width,
        y: ((e.clientY - rect.top) / rect.height) * padCanvas.height,
      };
    }

    padCanvas.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      padCanvas.setPointerCapture(e.pointerId);
      isDrawing = true;
      state.hasDrawn = true;
      const pt = getPadPoint(e);
      padCtx.beginPath();
      padCtx.moveTo(pt.x, pt.y);
      padCtx.strokeStyle = state.inkColor;
      padCtx.lineWidth = state.strokeWidth;
      padCtx.lineCap = "round";
      padCtx.lineJoin = "round";
    });

    padCanvas.addEventListener("pointermove", (e) => {
      if (!isDrawing) return;
      const pt = getPadPoint(e);
      padCtx.lineTo(pt.x, pt.y);
      padCtx.stroke();
    });

    const stopDraw = () => {
      isDrawing = false;
    };
    padCanvas.addEventListener("pointerup", stopDraw);
    padCanvas.addEventListener("pointercancel", stopDraw);

    inkDots.forEach((dot) => {
      dot.addEventListener("click", () => {
        inkDots.forEach((d) => d.classList.remove("active"));
        dot.classList.add("active");
        state.inkColor = dot.dataset.color || "#1d4ed8";
      });
    });

    strokeRange.addEventListener("input", () => {
      state.strokeWidth = Number(strokeRange.value) || 2.8;
    });

    clearPadBtn.addEventListener("click", () => {
      padCtx.clearRect(0, 0, padCanvas.width, padCanvas.height);
      state.hasDrawn = false;
    });

    /* -------------------- Render PDF Page & Overlays -------------------- */
    async function renderCurrentPage() {
      if (!state.pdfJsDoc) return;
      const page = await state.pdfJsDoc.getPage(state.currentPage);
      const baseVp = page.getViewport({ scale: 1.0 });
      const scale = Math.min(1.5, 720 / baseVp.width);
      const vp = page.getViewport({ scale });

      pdfCanvas.width = Math.max(1, Math.floor(vp.width));
      pdfCanvas.height = Math.max(1, Math.floor(vp.height));
      const ctx = pdfCanvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, pdfCanvas.width, pdfCanvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;

      pageIndicator.textContent = `Trang ${state.currentPage} / ${state.numPages}`;
      prevPageBtn.disabled = state.currentPage <= 1;
      nextPageBtn.disabled = state.currentPage >= state.numPages;

      renderOverlays();
    }

    function renderPlacedSidebar() {
      placedCountEl.textContent = String(state.placements.length);
      saveBtn.disabled = state.placements.length === 0;

      if (state.placements.length === 0) {
        placedListEl.innerHTML = '<div class="muted-empty">Chưa đặt chữ ký nào lên trang.</div>';
        return;
      }

      placedListEl.innerHTML = "";
      state.placements.forEach((pl, idx) => {
        const row = document.createElement("div");
        row.className = "sign-placed-item";

        const jumpBtn = document.createElement("button");
        jumpBtn.type = "button";
        jumpBtn.textContent = `#${idx + 1} • Trang ${pl.pageIndex + 1} (${pl.label})`;
        jumpBtn.addEventListener("click", () => {
          if (state.currentPage !== pl.pageIndex + 1) {
            state.currentPage = pl.pageIndex + 1;
            renderCurrentPage();
          }
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "mini-btn danger";
        delBtn.style.height = "24px";
        delBtn.style.minWidth = "24px";
        delBtn.textContent = "×";
        delBtn.addEventListener("click", () => {
          state.placements = state.placements.filter((x) => x.id !== pl.id);
          renderOverlays();
          renderPlacedSidebar();
        });

        row.append(jumpBtn, delBtn);
        placedListEl.appendChild(row);
      });
    }

    function renderOverlays() {
      overlayLayer.innerHTML = "";
      const pageIdx = state.currentPage - 1;
      const items = state.placements.filter((p) => p.pageIndex === pageIdx);

      items.forEach((pl) => {
        const box = document.createElement("div");
        box.className = "sig-box";
        box.style.left = `${pl.xRatio * 100}%`;
        box.style.top = `${pl.yRatio * 100}%`;
        box.style.width = `${pl.wRatio * 100}%`;
        box.style.height = `${pl.hRatio * 100}%`;

        const img = document.createElement("img");
        img.src = pl.dataUrl;
        img.alt = pl.label;

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "sig-remove";
        rmBtn.textContent = "×";
        rmBtn.title = "Xóa chữ ký này";
        rmBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
        rmBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          state.placements = state.placements.filter((x) => x.id !== pl.id);
          renderOverlays();
          renderPlacedSidebar();
        });

        const handle = document.createElement("div");
        handle.className = "sig-resize";
        handle.title = "Kéo để chỉnh kích thước";

        // Drag to move
        box.addEventListener("pointerdown", (e) => {
          if (e.target === handle || e.target === rmBtn) return;
          e.preventDefault();
          box.setPointerCapture(e.pointerId);
          const layerRect = overlayLayer.getBoundingClientRect();
          const startX = e.clientX;
          const startY = e.clientY;
          const origX = pl.xRatio;
          const origY = pl.yRatio;

          const onMove = (ev) => {
            const dx = (ev.clientX - startX) / Math.max(1, layerRect.width);
            const dy = (ev.clientY - startY) / Math.max(1, layerRect.height);
            pl.xRatio = Math.min(1 - pl.wRatio, Math.max(0, origX + dx));
            pl.yRatio = Math.min(1 - pl.hRatio, Math.max(0, origY + dy));
            box.style.left = `${pl.xRatio * 100}%`;
            box.style.top = `${pl.yRatio * 100}%`;
          };

          const onUp = () => {
            box.removeEventListener("pointermove", onMove);
            box.removeEventListener("pointerup", onUp);
            box.removeEventListener("pointercancel", onUp);
          };

          box.addEventListener("pointermove", onMove);
          box.addEventListener("pointerup", onUp);
          box.addEventListener("pointercancel", onUp);
        });

        // Drag corner handle to resize proportionally
        handle.addEventListener("pointerdown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          handle.setPointerCapture(e.pointerId);
          const layerRect = overlayLayer.getBoundingClientRect();
          const startX = e.clientX;
          const origWRatio = pl.wRatio;
          const pageAspect = layerRect.width / Math.max(1, layerRect.height);

          const onMove = (ev) => {
            const dx = (ev.clientX - startX) / Math.max(1, layerRect.width);
            let newW = Math.max(0.06, Math.min(1 - pl.xRatio, origWRatio + dx));
            let newH = (newW * pageAspect) / pl.aspect;
            if (pl.yRatio + newH > 1) {
              newH = 1 - pl.yRatio;
              newW = (newH * pl.aspect) / pageAspect;
            }
            pl.wRatio = newW;
            pl.hRatio = newH;
            box.style.width = `${pl.wRatio * 100}%`;
            box.style.height = `${pl.hRatio * 100}%`;
          };

          const onUp = () => {
            handle.removeEventListener("pointermove", onMove);
            handle.removeEventListener("pointerup", onUp);
            handle.removeEventListener("pointercancel", onUp);
          };

          handle.addEventListener("pointermove", onMove);
          handle.addEventListener("pointerup", onUp);
          handle.addEventListener("pointercancel", onUp);
        });

        box.append(img, rmBtn, handle);
        overlayLayer.appendChild(box);
      });
    }

    function addPlacement(pngData, label) {
      const layerRect = overlayLayer.getBoundingClientRect();
      const pageAspect = (layerRect.width || pdfCanvas.width || 595) / Math.max(1, layerRect.height || pdfCanvas.height || 842);
      const sigAspect = pngData.width / Math.max(1, pngData.height);

      const wRatio = Math.min(0.32, Math.max(0.16, 0.24));
      const hRatio = Math.min(0.3, (wRatio * pageAspect) / sigAspect);

      // Default bottom-right signature position (classic Vietnamese official doc spot!)
      state.placements.push({
        id: state.nextId++,
        pageIndex: state.currentPage - 1,
        dataUrl: pngData.dataUrl,
        pngBytes: pngData.pngBytes,
        xRatio: Math.max(0.05, 0.62 - wRatio / 2),
        yRatio: Math.max(0.05, 0.72 - hRatio / 2),
        wRatio,
        hRatio,
        aspect: sigAspect,
        label,
      });

      renderOverlays();
      renderPlacedSidebar();
    }

    placeDrawBtn.addEventListener("click", async () => {
      hideAlert(alertEl);
      if (!state.pdfJsDoc) return;
      const trimmed = trimTransparentCanvas(padCanvas, 10);
      if (!trimmed) {
        showAlert(alertEl, "warning", "Vui lòng vẽ chữ ký vào khung trắng phía trên trước khi đặt lên trang.");
        return;
      }
      const pngData = await canvasToPngData(trimmed);
      addPlacement(pngData, "Chữ ký vẽ tay");
    });

    uploadImgBtn.addEventListener("click", () => imgInput.click());
    imgInput.addEventListener("change", async (e) => {
      hideAlert(alertEl);
      const f = e.target.files?.[0];
      imgInput.value = "";
      if (!f || !state.pdfJsDoc) return;
      try {
        const pngData = await imageFileToPngData(f);
        addPlacement(pngData, f.name.length > 18 ? f.name.slice(0, 18) + "…" : f.name);
      } catch (err) {
        showAlert(alertEl, "error", err.message);
      }
    });

    prevPageBtn.addEventListener("click", () => {
      if (state.currentPage > 1) {
        state.currentPage--;
        renderCurrentPage();
      }
    });

    nextPageBtn.addEventListener("click", () => {
      if (state.currentPage < state.numPages) {
        state.currentPage++;
        renderCurrentPage();
      }
    });

    /* -------------------- Load PDF -------------------- */
    async function loadPdfFile(files) {
      hideAlert(alertEl);
      const file = files.find((f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"));
      if (!file) {
        showAlert(alertEl, "error", "Vui lòng chọn đúng định dạng tệp PDF (.pdf).");
        return;
      }

      try {
        const bytes = await file.arrayBuffer();
        const pdfJsDoc = await window.PdfConverter.loadPdfDocument(bytes);

        state.name = file.name;
        state.bytes = bytes;
        state.pdfJsDoc = pdfJsDoc;
        state.numPages = pdfJsDoc.numPages;
        state.currentPage = 1;
        state.placements = [];

        fileNameEl.textContent = file.name;
        fileNameEl.title = file.name;
        dropZone.classList.add("hidden");
        workspace.classList.remove("hidden");

        renderPlacedSidebar();
        await renderCurrentPage();
      } catch (err) {
        showAlert(alertEl, "error", err.message || "Không thể đọc file PDF.");
      }
    }

    dropZone.addEventListener("click", () => fileInput.click());
    dropZone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener("change", (e) => {
      if (e.target.files?.length) {
        loadPdfFile(Array.from(e.target.files));
        fileInput.value = "";
      }
    });
    ["dragenter", "dragover"].forEach((evt) => {
      dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.classList.add("drag-over");
      });
    });
    ["dragleave", "drop"].forEach((evt) => {
      dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.classList.remove("drag-over");
      });
    });
    dropZone.addEventListener("drop", (e) => {
      if (e.dataTransfer?.files?.length) loadPdfFile(Array.from(e.dataTransfer.files));
    });

    changeBtn.addEventListener("click", () => {
      state.bytes = null;
      state.pdfJsDoc = null;
      state.placements = [];
      workspace.classList.add("hidden");
      dropZone.classList.remove("hidden");
      hideAlert(alertEl);
    });

    /* -------------------- Save Signed PDF -------------------- */
    saveBtn.addEventListener("click", async () => {
      if (!state.bytes || state.placements.length === 0) return;
      hideAlert(alertEl);
      saveBtn.disabled = true;
      const oldText = saveBtn.textContent;
      saveBtn.textContent = "Đang chèn chữ ký...";

      try {
        const { PDFDocument, degrees } = window.PDFLib;
        const pdfDoc = await PDFDocument.load(state.bytes.slice(0), { ignoreEncryption: true });
        const pages = pdfDoc.getPages();

        for (const pl of state.placements) {
          const pdfPage = pages[pl.pageIndex];
          if (!pdfPage) continue;

          const embeddedImg = await pdfDoc.embedPng(pl.pngBytes);
          const { width: pageW, height: pageH } = pdfPage.getSize();
          const rot = (((pdfPage.getRotation().angle || 0) % 360) + 360) % 360;

          if (rot === 90) {
            const drawW = pl.wRatio * pageH;
            const drawH = pl.hRatio * pageW;
            const x = (pl.yRatio + pl.hRatio) * pageW;
            const y = pl.xRatio * pageH;
            pdfPage.drawImage(embeddedImg, { x, y, width: drawW, height: drawH, rotate: degrees(90) });
          } else if (rot === 180) {
            const drawW = pl.wRatio * pageW;
            const drawH = pl.hRatio * pageH;
            const x = (1 - pl.xRatio) * pageW;
            const y = (pl.yRatio + pl.hRatio) * pageH;
            pdfPage.drawImage(embeddedImg, { x, y, width: drawW, height: drawH, rotate: degrees(180) });
          } else if (rot === 270) {
            const drawW = pl.wRatio * pageH;
            const drawH = pl.hRatio * pageW;
            const x = (1 - pl.yRatio - pl.hRatio) * pageW;
            const y = (1 - pl.xRatio) * pageH;
            pdfPage.drawImage(embeddedImg, { x, y, width: drawW, height: drawH, rotate: degrees(270) });
          } else {
            const drawW = pl.wRatio * pageW;
            const drawH = pl.hRatio * pageH;
            const x = pl.xRatio * pageW;
            const y = pageH - (pl.yRatio + pl.hRatio) * pageH;
            pdfPage.drawImage(embeddedImg, { x, y, width: drawW, height: drawH });
          }
        }

        const outBytes = await pdfDoc.save();
        const baseName = state.name.replace(/\.pdf$/i, "");
        window.PdfPreviewModal.openSingle({
          bytes: outBytes,
          filename: `${baseName}_da-ky.pdf`,
          title: `Xem trước PDF đã chèn ${state.placements.length} chữ ký`,
        });
        showAlert(alertEl, "success", `Đã chèn ${state.placements.length} chữ ký — kiểm tra vị trí thật trong khung xem trước rồi bấm Tải xuống.`);
      } catch (err) {
        showAlert(alertEl, "error", `Lỗi khi ký PDF: ${err.message}`);
      } finally {
        saveBtn.disabled = state.placements.length === 0;
        saveBtn.textContent = oldText;
      }
    });
  }

  document.addEventListener("DOMContentLoaded", initSignTool);
})();
