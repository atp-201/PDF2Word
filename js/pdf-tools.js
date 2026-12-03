/**
 * pdf-tools.js
 * 100% browser-based PDF manipulation toolkit powered by pdf-lib, PDF.js, and JSZip:
 * - Gộp PDF (Merge)
 * - Tách PDF (Split)
 * - Xóa trang (Delete pages)
 * - Xoay trang (Rotate pages)
 * - Sắp xếp trang (Reorder pages)
 */

(function () {
  "use strict";

  /* -------------------- Shared Helpers -------------------- */
  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function isPdf(file) {
    return file && (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"));
  }

  function isDocx(file) {
    return (
      file &&
      (file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
        file.name.toLowerCase().endsWith(".docx"))
    );
  }

  function stripPdfExt(name) {
    return (name || "document").replace(/\.pdf$/i, "");
  }

  function stripDocExt(name) {
    return (name || "document").replace(/\.(pdf|docx)$/i, "");
  }

  function showAlert(el, type, msg) {
    el.className = `alert-box ${type}`;
    el.textContent = msg;
    el.classList.remove("hidden");
  }

  function hideAlert(el) {
    el.classList.add("hidden");
    el.textContent = "";
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function downloadPdfBytes(bytes, filename) {
    downloadBlob(new Blob([bytes], { type: "application/pdf" }), filename);
  }

  function bindDropZone(zone, input, onFiles) {
    zone.addEventListener("click", () => input.click());
    zone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        input.click();
      }
    });

    input.addEventListener("change", (e) => {
      if (e.target.files && e.target.files.length > 0) {
        onFiles(Array.from(e.target.files));
        input.value = "";
      }
    });

    ["dragenter", "dragover"].forEach((evt) => {
      zone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        zone.classList.add("drag-over");
      });
    });

    ["dragleave", "drop"].forEach((evt) => {
      zone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        zone.classList.remove("drag-over");
      });
    });

    zone.addEventListener("drop", (e) => {
      if (e.dataTransfer?.files?.length) {
        onFiles(Array.from(e.dataTransfer.files));
      }
    });
  }

  async function renderAllPageThumbnails(arrayBuffer, maxScale = 0.42) {
    const pdfDoc = await window.PdfConverter.loadPdfDocument(arrayBuffer);
    const thumbs = [];
    for (let i = 1; i <= pdfDoc.numPages; i++) {
      const page = await pdfDoc.getPage(i);
      const baseVp = page.getViewport({ scale: 1.0 });
      const scale = Math.min(maxScale, 240 / Math.max(baseVp.width, baseVp.height));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      thumbs.push(canvas.toDataURL("image/jpeg", 0.72));
    }
    return { numPages: pdfDoc.numPages, thumbs };
  }

  function ensurePdfLib() {
    if (!window.PDFLib || !window.PDFLib.PDFDocument) {
      throw new Error("Thư viện xử lý PDF (pdf-lib) chưa tải xong. Vui lòng kiểm tra mạng và tải lại trang.");
    }
    return window.PDFLib;
  }

  function canvasToJpegBytes(canvas, quality = 0.92) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error("Không thể xuất trang Word thành hình ảnh."));
            return;
          }
          blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), reject);
        },
        "image/jpeg",
        quality
      );
    });
  }

  /**
   * Finds the whitest horizontal row near idealY so continuous multi-page Word sections
   * do not slice right through the middle of a line of text.
   */
  function findSmartRowCut(canvas, idealY, minY) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return idealY;
    const w = canvas.width;
    const h = canvas.height;
    const startY = Math.max(minY, idealY - 120);
    const endY = Math.min(h - 1, idealY + 16);
    if (endY <= startY) return idealY;

    const bandH = endY - startY + 1;
    const data = ctx.getImageData(0, startY, w, bandH).data;
    const stepX = Math.max(1, Math.floor(w / 320));

    let bestY = idealY;
    let bestInk = Infinity;
    for (let row = 0; row < bandH; row++) {
      let darkPixels = 0;
      const rowOffset = row * w * 4;
      for (let x = 0; x < w; x += stepX) {
        const i = rowOffset + x * 4;
        if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) {
          darkPixels++;
        }
      }
      const actualY = startY + row;
      // Prefer completely blank row closest to idealY
      const score = darkPixels * 1000 + Math.abs(idealY - actualY) * 0.25;
      if (score < bestInk) {
        bestInk = score;
        bestY = actualY;
      }
    }
    return bestY;
  }

  function isSliceMostlyBlank(canvas) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return false;
    const { width: w, height: h } = canvas;
    if (w === 0 || h === 0) return true;
    const data = ctx.getImageData(0, 0, w, h).data;
    const stepX = Math.max(1, Math.floor(w / 120));
    const stepY = Math.max(1, Math.floor(h / 120));
    let nonWhite = 0;
    for (let y = 0; y < h; y += stepY) {
      for (let x = 0; x < w; x += stepX) {
        const i = (y * w + x) * 4;
        if (data[i] < 242 || data[i + 1] < 242 || data[i + 2] < 242) {
          nonWhite++;
          if (nonWhite > 12) return false;
        }
      }
    }
    return true;
  }

  async function appendDocxPagesToPdf(mergedPdfDoc, arrayBuffer) {
    if (!window.DocxPreview || typeof window.DocxPreview.renderAsync !== "function") {
      throw new Error("Thư viện đọc file Word (docx-preview) chưa tải xong. Vui lòng kiểm tra mạng và tải lại trang.");
    }
    if (typeof window.html2canvas !== "function") {
      throw new Error("Thư viện chuyển trang Word sang PDF (html2canvas) chưa tải xong. Vui lòng kiểm tra mạng và tải lại trang.");
    }

    const host = document.createElement("div");
    host.className = "docx-pdf-offscreen-host";
    host.style.cssText =
      "position:fixed;left:-14000px;top:0;width:max-content;background:#ffffff;color:#000000;opacity:1;pointer-events:none;z-index:-1;";

    const cleanStyle = document.createElement("style");
    cleanStyle.textContent = `
      .docx-pdf-offscreen-host .docx-wrapper {
        background: #ffffff !important;
        padding: 0 !important;
        margin: 0 !important;
      }
      .docx-pdf-offscreen-host section.docx {
        box-shadow: none !important;
        margin: 0 !important;
        background: #ffffff !important;
      }
    `;
    host.appendChild(cleanStyle);

    const renderTarget = document.createElement("div");
    host.appendChild(renderTarget);
    document.body.appendChild(host);

    let pagesAdded = 0;
    try {
      await window.DocxPreview.renderAsync(arrayBuffer.slice(0), renderTarget, null, {
        className: "docx",
        inWrapper: true,
        ignoreWidth: false,
        ignoreHeight: false,
        ignoreFonts: false,
        breakPages: true,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        renderEndnotes: true,
      });

      // Wait for fonts & embedded images inside the rendered Word document
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready.catch(() => {});
      }
      const imgs = Array.from(renderTarget.querySelectorAll("img"));
      await Promise.all(
        imgs.map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise((res) => {
                img.onload = res;
                img.onerror = res;
                setTimeout(res, 2000);
              })
        )
      );
      await new Promise((res) => setTimeout(res, 60));

      let sections = Array.from(renderTarget.querySelectorAll("section.docx"));
      if (sections.length === 0) {
        sections = [renderTarget];
      }

      for (const sec of sections) {
        const rect = sec.getBoundingClientRect();
        if (rect.width < 10 || rect.height < 10) continue;

        // A4 Portrait at 96dpi is ~794px wide; A4 Landscape is ~1123px wide
        const isLandscape = rect.width > 950 || (rect.width > rect.height * 1.08 && rect.height > 420);
        const pageW = isLandscape ? 841.89 : 595.28;
        const pageH = isLandscape ? 595.28 : 841.89;

        const canvas = await window.html2canvas(sec, {
          scale: 2,
          backgroundColor: "#ffffff",
          useCORS: true,
          allowTaint: false,
          logging: false,
          scrollX: 0,
          scrollY: 0,
        });

        if (canvas.width < 10 || canvas.height < 10) continue;

        const idealSliceH = Math.round(canvas.width * (pageH / pageW));

        if (canvas.height <= idealSliceH * 1.05) {
          // Fits cleanly on a single A4 page
          const jpgBytes = await canvasToJpegBytes(canvas, 0.92);
          const jpgImg = await mergedPdfDoc.embedJpg(jpgBytes);
          const pdfPage = mergedPdfDoc.addPage([pageW, pageH]);
          const scale = Math.min(pageW / canvas.width, pageH / canvas.height);
          const drawW = canvas.width * scale;
          const drawH = canvas.height * scale;
          const x = (pageW - drawW) / 2;
          const y = pageH - drawH;
          pdfPage.drawImage(jpgImg, { x, y, width: drawW, height: drawH });
          pagesAdded++;
        } else {
          // Continuous tall section — slice into multiple A4 pages at clean whitespace lines
          let curY = 0;
          let sliceIndex = 0;
          while (curY < canvas.height - 8) {
            const remaining = canvas.height - curY;
            let nextY;
            if (remaining <= idealSliceH * 1.04) {
              nextY = canvas.height;
            } else {
              const targetY = curY + idealSliceH;
              nextY = findSmartRowCut(canvas, targetY, curY + Math.round(idealSliceH * 0.65));
            }
            const chunkH = Math.max(1, nextY - curY);

            const sliceCanvas = document.createElement("canvas");
            sliceCanvas.width = canvas.width;
            sliceCanvas.height = idealSliceH;
            const sCtx = sliceCanvas.getContext("2d");
            sCtx.fillStyle = "#ffffff";
            sCtx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);
            const drawChunkH = Math.min(chunkH, idealSliceH);
            sCtx.drawImage(canvas, 0, curY, canvas.width, drawChunkH, 0, 0, canvas.width, drawChunkH);

            // Skip trailing almost-empty overflow sliver
            if (sliceIndex > 0 && remaining < idealSliceH * 0.25 && isSliceMostlyBlank(sliceCanvas)) {
              break;
            }

            const jpgBytes = await canvasToJpegBytes(sliceCanvas, 0.92);
            const jpgImg = await mergedPdfDoc.embedJpg(jpgBytes);
            const pdfPage = mergedPdfDoc.addPage([pageW, pageH]);
            pdfPage.drawImage(jpgImg, { x: 0, y: 0, width: pageW, height: pageH });
            pagesAdded++;
            curY = nextY;
            sliceIndex++;
          }
        }
      }
    } finally {
      host.remove();
    }

    if (pagesAdded === 0) {
      throw new Error("Không tìm thấy nội dung trang nào trong file Word (.docx).");
    }
    return pagesAdded;
  }

  /* ============================================================
     1. MERGE PDF & DOCX (Gộp file PDF & Word thành 1 PDF)
     ============================================================ */
  function initMergeTool() {
    const dropZone = document.getElementById("mergeDropZone");
    const dropMoreZone = document.getElementById("mergeDropMoreZone");
    const fileInput = document.getElementById("mergeFileInput");
    const workspace = document.getElementById("mergeWorkspace");
    const summary = document.getElementById("mergeSummary");
    const listEl = document.getElementById("mergeList");
    const addMoreBtn = document.getElementById("mergeAddMoreBtn");
    const clearBtn = document.getElementById("mergeClearBtn");
    const runBtn = document.getElementById("mergeRunBtn");
    const alertEl = document.getElementById("mergeAlert");

    let items = []; // [{ id, type: 'pdf'|'docx', name, size, bytes, pageCount }]
    let nextId = 1;
    let dragSrcIdx = null;
    let externalDragDepth = 0;

    function isExternalFileDrag(e) {
      if (dragSrcIdx !== null) return false;
      const types = e.dataTransfer && e.dataTransfer.types ? Array.from(e.dataTransfer.types) : [];
      return types.includes("Files");
    }

    function setExternalDragHighlight(active) {
      workspace.classList.toggle("drag-over", active);
      if (dropMoreZone) dropMoreZone.classList.toggle("drag-over", active);
    }

    function canRunMerge() {
      return items.length >= 2 || (items.length === 1 && items[0].type === "docx");
    }

    function render() {
      if (items.length === 0) {
        workspace.classList.add("hidden");
        dropZone.classList.remove("hidden");
        return;
      }

      dropZone.classList.add("hidden");
      workspace.classList.remove("hidden");

      const pdfItems = items.filter((it) => it.type === "pdf");
      const docxItems = items.filter((it) => it.type === "docx");
      if (docxItems.length === 0) {
        const totalPages = pdfItems.reduce((s, it) => s + it.pageCount, 0);
        summary.textContent = `${items.length} file PDF • Tổng ${totalPages} trang`;
      } else if (pdfItems.length === 0) {
        summary.textContent = `${docxItems.length} file Word (.docx) • Tự động đổi sang PDF khi gộp`;
      } else {
        const pdfPages = pdfItems.reduce((s, it) => s + it.pageCount, 0);
        summary.textContent = `${items.length} file (${pdfItems.length} PDF • ${pdfPages} trang, ${docxItems.length} Word)`;
      }

      runBtn.disabled = !canRunMerge();
      runBtn.textContent =
        items.length === 1 && items[0].type === "docx" ? "Đổi sang PDF & Xem trước" : "Gộp & Xem trước";

      listEl.innerHTML = "";
      items.forEach((item, idx) => {
        const row = document.createElement("div");
        row.className = "merge-item";
        row.draggable = true;

        row.addEventListener("dragstart", () => {
          dragSrcIdx = idx;
          row.classList.add("dragging");
        });
        row.addEventListener("dragend", () => {
          dragSrcIdx = null;
          row.classList.remove("dragging");
          listEl.querySelectorAll(".drag-target").forEach((n) => n.classList.remove("drag-target"));
        });
        row.addEventListener("dragover", (e) => {
          if (dragSrcIdx === null) return;
          e.preventDefault();
          if (dragSrcIdx !== idx) row.classList.add("drag-target");
        });
        row.addEventListener("dragleave", () => row.classList.remove("drag-target"));
        row.addEventListener("drop", (e) => {
          if (dragSrcIdx === null) return;
          e.preventDefault();
          e.stopPropagation();
          row.classList.remove("drag-target");
          if (dragSrcIdx !== idx) {
            const [moved] = items.splice(dragSrcIdx, 1);
            items.splice(idx, 0, moved);
            render();
          }
        });

        const isWord = item.type === "docx";
        const detailText = isWord
          ? `${formatBytes(item.size)} • Word (.docx → PDF)`
          : `${formatBytes(item.size)} • ${item.pageCount} trang`;

        const left = document.createElement("div");
        left.className = "merge-item-left";
        left.innerHTML = `
          <span class="merge-order-num">${idx + 1}</span>
          <span class="merge-type-pill ${isWord ? "docx" : "pdf"}">${isWord ? "DOCX" : "PDF"}</span>
          <div class="file-meta">
            <div class="file-name" title="${item.name.replace(/"/g, "&quot;")}"></div>
            <div class="file-details">${detailText}</div>
          </div>
        `;
        left.querySelector(".file-name").textContent = item.name;

        const actions = document.createElement("div");
        actions.className = "merge-item-actions";

        const upBtn = document.createElement("button");
        upBtn.type = "button";
        upBtn.className = "mini-btn";
        upBtn.textContent = "↑";
        upBtn.title = "Đưa lên trên";
        upBtn.disabled = idx === 0;
        upBtn.addEventListener("click", () => {
          [items[idx - 1], items[idx]] = [items[idx], items[idx - 1]];
          render();
        });

        const downBtn = document.createElement("button");
        downBtn.type = "button";
        downBtn.className = "mini-btn";
        downBtn.textContent = "↓";
        downBtn.title = "Đưa xuống dưới";
        downBtn.disabled = idx === items.length - 1;
        downBtn.addEventListener("click", () => {
          [items[idx + 1], items[idx]] = [items[idx], items[idx + 1]];
          render();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "mini-btn danger";
        delBtn.textContent = "×";
        delBtn.title = "Xóa khỏi danh sách";
        delBtn.addEventListener("click", () => {
          items.splice(idx, 1);
          render();
        });

        actions.append(upBtn, downBtn, delBtn);
        row.append(left, actions);
        listEl.appendChild(row);
      });
    }

    async function addFiles(files) {
      hideAlert(alertEl);
      const validFiles = files.filter((f) => isPdf(f) || isDocx(f));
      const hasLegacyDoc = files.some((f) => f.name.toLowerCase().endsWith(".doc"));

      if (!validFiles.length) {
        if (hasLegacyDoc) {
          showAlert(alertEl, "warning", "Định dạng Word cũ (.doc) chưa được hỗ trợ. Vui lòng lưu lại thành .docx hoặc PDF.");
        } else {
          showAlert(alertEl, "error", "Vui lòng chỉ chọn các tệp định dạng PDF (.pdf) hoặc Word (.docx).");
        }
        return;
      }

      try {
        const { PDFDocument } = ensurePdfLib();
        for (const f of validFiles) {
          const buf = await f.arrayBuffer();
          if (isDocx(f)) {
            items.push({
              id: nextId++,
              type: "docx",
              name: f.name,
              size: f.size,
              bytes: buf,
              pageCount: null,
            });
          } else {
            const doc = await PDFDocument.load(buf.slice(0), { ignoreEncryption: true });
            items.push({
              id: nextId++,
              type: "pdf",
              name: f.name,
              size: f.size,
              bytes: buf,
              pageCount: doc.getPageCount(),
            });
          }
        }
        if (hasLegacyDoc) {
          showAlert(alertEl, "warning", "Đã bỏ qua tệp .doc cũ — chỉ hỗ trợ .docx và .pdf.");
        }
        render();
      } catch (err) {
        showAlert(alertEl, "error", `Không thể đọc tệp: ${err.message}`);
      }
    }

    bindDropZone(dropZone, fileInput, addFiles);

    if (dropMoreZone) {
      dropMoreZone.addEventListener("click", () => fileInput.click());
      dropMoreZone.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          fileInput.click();
        }
      });
    }

    // Allow dropping additional files anywhere onto the merge workspace (even over the list)
    workspace.addEventListener("dragenter", (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      externalDragDepth++;
      setExternalDragHighlight(true);
    });
    workspace.addEventListener("dragover", (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      setExternalDragHighlight(true);
    });
    workspace.addEventListener("dragleave", (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      externalDragDepth = Math.max(0, externalDragDepth - 1);
      if (externalDragDepth === 0) {
        setExternalDragHighlight(false);
      }
    });
    workspace.addEventListener("drop", (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      externalDragDepth = 0;
      setExternalDragHighlight(false);
      if (e.dataTransfer?.files?.length) {
        addFiles(Array.from(e.dataTransfer.files));
      }
    });

    addMoreBtn.addEventListener("click", () => fileInput.click());
    clearBtn.addEventListener("click", () => {
      items = [];
      hideAlert(alertEl);
      render();
    });

    runBtn.addEventListener("click", async () => {
      if (!canRunMerge()) {
        showAlert(alertEl, "warning", "Cần ít nhất 2 file để gộp (hoặc 1 file Word .docx để đổi sang PDF).");
        return;
      }
      hideAlert(alertEl);
      runBtn.disabled = true;

      try {
        const { PDFDocument } = ensurePdfLib();
        const merged = await PDFDocument.create();

        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.type === "docx") {
            runBtn.textContent = `Đang chuyển Word (${i + 1}/${items.length})...`;
            await appendDocxPagesToPdf(merged, item.bytes);
          } else {
            runBtn.textContent = `Đang gộp PDF (${i + 1}/${items.length})...`;
            const src = await PDFDocument.load(item.bytes.slice(0), { ignoreEncryption: true });
            const copied = await merged.copyPages(src, src.getPageIndices());
            copied.forEach((p) => merged.addPage(p));
          }
        }

        const outBytes = await merged.save();
        const outName =
          items.length === 1 && items[0].type === "docx"
            ? `${stripDocExt(items[0].name)}.pdf`
            : `${stripDocExt(items[0].name)}_gop-${items.length}-file.pdf`;

        window.PdfPreviewModal.openSingle({
          bytes: outBytes,
          filename: outName,
          title: `Xem trước PDF đã gộp (${merged.getPageCount()} trang)`,
        });
        showAlert(
          alertEl,
          "success",
          items.length === 1 && items[0].type === "docx"
            ? `Đã chuyển file Word sang PDF (${merged.getPageCount()} trang) — kiểm tra trong khung xem trước rồi bấm Tải xuống.`
            : `Đã gộp xong ${items.length} file (${merged.getPageCount()} trang) — kiểm tra trong khung xem trước rồi bấm Tải xuống.`
        );
      } catch (err) {
        showAlert(alertEl, "error", `Lỗi khi gộp file: ${err.message}`);
      } finally {
        render();
      }
    });
  }

  /* ============================================================
     2. SPLIT PDF (Tách file PDF)
     ============================================================ */
  function initSplitTool() {
    const dropZone = document.getElementById("splitDropZone");
    const fileInput = document.getElementById("splitFileInput");
    const workspace = document.getElementById("splitWorkspace");
    const summary = document.getElementById("splitSummary");
    const changeBtn = document.getElementById("splitChangeBtn");
    const runBtn = document.getElementById("splitRunBtn");
    const modeRadios = document.querySelectorAll('input[name="splitMode"]');
    const rangeBox = document.getElementById("splitRangeBox");
    const rangeInput = document.getElementById("splitRangeInput");
    const rangeHint = document.getElementById("splitRangeHint");
    const gridEl = document.getElementById("splitGrid");
    const alertEl = document.getElementById("splitAlert");

    let cur = null; // { name, bytes, numPages, thumbs }

    function getMode() {
      for (const r of modeRadios) if (r.checked) return r.value;
      return "ranges";
    }

    function syncSplitModeUi() {
      const m = getMode();
      if (m === "every") {
        rangeBox.classList.add("hidden");
      } else {
        rangeBox.classList.remove("hidden");
        if (m === "ranges") {
          rangeInput.placeholder = "VD: 1-2; 3-5; 6 (mỗi nhóm cách nhau bởi dấu ; là 1 file PDF riêng)";
          rangeHint.innerHTML =
            "Mỗi nhóm cách nhau bởi dấu <code>;</code> sẽ xuất thành 1 file PDF riêng (nhiều file sẽ tự nén vào 1 file <code>.zip</code>).";
        } else {
          rangeInput.placeholder = "VD: 1-3, 5, 8 (các trang sẽ gộp vào 1 file PDF trích xuất)";
          rangeHint.textContent = "Các trang bạn nhập sẽ được trích xuất vào 1 file PDF duy nhất.";
        }
      }
    }

    modeRadios.forEach((r) => r.addEventListener("change", syncSplitModeUi));

    async function loadFile(files) {
      hideAlert(alertEl);
      const file = files.find(isPdf);
      if (!file) {
        showAlert(alertEl, "error", "Vui lòng chọn đúng định dạng tệp PDF (.pdf).");
        return;
      }

      try {
        const bytes = await file.arrayBuffer();
        const { numPages, thumbs } = await renderAllPageThumbnails(bytes);
        cur = { name: file.name, bytes, numPages, thumbs };

        dropZone.classList.add("hidden");
        workspace.classList.remove("hidden");
        summary.textContent = `${file.name} • ${numPages} trang`;
        if (numPages >= 2) {
          const mid = Math.ceil(numPages / 2);
          rangeInput.value = `1-${mid}; ${mid + 1}-${numPages}`;
        } else {
          rangeInput.value = "1";
        }

        gridEl.innerHTML = "";
        thumbs.forEach((src, i) => {
          const card = document.createElement("div");
          card.className = "thumb-card";
          card.innerHTML = `
            <div class="thumb-img-box"><img src="${src}" alt="Trang ${i + 1}" /></div>
            <div class="thumb-foot"><span class="thumb-label">Trang ${i + 1}</span></div>
          `;
          gridEl.appendChild(card);
        });
      } catch (err) {
        showAlert(alertEl, "error", err.message || "Không thể đọc file PDF.");
      }
    }

    bindDropZone(dropZone, fileInput, loadFile);
    changeBtn.addEventListener("click", () => {
      cur = null;
      workspace.classList.add("hidden");
      dropZone.classList.remove("hidden");
      hideAlert(alertEl);
    });

    runBtn.addEventListener("click", async () => {
      if (!cur) return;
      hideAlert(alertEl);
      runBtn.disabled = true;
      const oldText = runBtn.textContent;
      runBtn.textContent = "Đang tách PDF...";

      try {
        const { PDFDocument } = ensurePdfLib();
        const srcDoc = await PDFDocument.load(cur.bytes.slice(0), { ignoreEncryption: true });
        const base = stripPdfExt(cur.name);
        const mode = getMode();

        if (mode === "extract") {
          const pages = window.PdfConverter.parsePageRange(rangeInput.value, cur.numPages);
          const outDoc = await PDFDocument.create();
          const copied = await outDoc.copyPages(srcDoc, pages.map((p) => p - 1));
          copied.forEach((p) => outDoc.addPage(p));
          const outBytes = await outDoc.save();
          window.PdfPreviewModal.openSingle({
            bytes: outBytes,
            filename: `${base}_trich-xuat.pdf`,
            title: `Xem trước PDF trích xuất (${pages.length} trang)`,
          });
          showAlert(alertEl, "success", `Đã trích xuất ${pages.length} trang — kiểm tra bản xem trước rồi bấm Tải xuống.`);
        } else if (mode === "every") {
          if (!window.JSZip) throw new Error("Thư viện JSZip chưa tải xong.");
          const zip = new window.JSZip();
          const splitFiles = [];
          for (let i = 0; i < cur.numPages; i++) {
            const single = await PDFDocument.create();
            const [p] = await single.copyPages(srcDoc, [i]);
            single.addPage(p);
            const numStr = String(i + 1).padStart(String(cur.numPages).length, "0");
            const fname = `${base}_trang-${numStr}.pdf`;
            const bytes = await single.save();
            zip.file(fname, bytes);
            splitFiles.push({ name: fname, bytes });
          }
          const zipBlob = await zip.generateAsync({ type: "blob" });
          window.PdfPreviewModal.openMultiple({
            files: splitFiles,
            zipBlob,
            zipFilename: `${base}_tach-${cur.numPages}-trang.zip`,
            title: `Xem trước ${cur.numPages} trang PDF đã tách lẻ`,
          });
          showAlert(alertEl, "success", `Đã tách lẻ thành ${cur.numPages} file PDF — bạn có thể xem từng trang và tải tất cả (.zip) trong khung xem trước.`);
        } else {
          const rawGroups = rangeInput.value
            .split(";")
            .map((s) => s.trim())
            .filter(Boolean);
          if (!rawGroups.length) {
            throw new Error("Vui lòng nhập ít nhất 1 khoảng trang (VD: 1-2; 3-5).");
          }

          const parsedGroups = rawGroups.map((g) => window.PdfConverter.parsePageRange(g, cur.numPages));

          if (parsedGroups.length === 1) {
            const outDoc = await PDFDocument.create();
            const copied = await outDoc.copyPages(srcDoc, parsedGroups[0].map((p) => p - 1));
            copied.forEach((p) => outDoc.addPage(p));
            const outBytes = await outDoc.save();
            window.PdfPreviewModal.openSingle({
              bytes: outBytes,
              filename: `${base}_phan-1.pdf`,
              title: `Xem trước PDF đã tách (${parsedGroups[0].length} trang)`,
            });
            showAlert(alertEl, "success", `Đã tách xong (${parsedGroups[0].length} trang) — kiểm tra trong khung xem trước rồi bấm Tải xuống.`);
          } else {
            if (!window.JSZip) throw new Error("Thư viện JSZip chưa tải xong.");
            const zip = new window.JSZip();
            const splitFiles = [];
            for (let gIdx = 0; gIdx < parsedGroups.length; gIdx++) {
              const outDoc = await PDFDocument.create();
              const copied = await outDoc.copyPages(srcDoc, parsedGroups[gIdx].map((p) => p - 1));
              copied.forEach((p) => outDoc.addPage(p));
              const fname = `${base}_phan-${gIdx + 1}.pdf`;
              const bytes = await outDoc.save();
              zip.file(fname, bytes);
              splitFiles.push({ name: fname, bytes });
            }
            const zipBlob = await zip.generateAsync({ type: "blob" });
            window.PdfPreviewModal.openMultiple({
              files: splitFiles,
              zipBlob,
              zipFilename: `${base}_tach-${parsedGroups.length}-file.zip`,
              title: `Xem trước ${parsedGroups.length} file PDF đã tách`,
            });
            showAlert(alertEl, "success", `Đã tách thành ${parsedGroups.length} file PDF — bạn có thể xem từng phần và tải về trong khung xem trước.`);
          }
        }
      } catch (err) {
        showAlert(alertEl, "error", err.message || "Lỗi khi tách file PDF.");
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = oldText;
      }
    });
  }

  /* ============================================================
     3. DELETE PAGES (Xóa trang PDF)
     ============================================================ */
  function initDeleteTool() {
    const dropZone = document.getElementById("deleteDropZone");
    const fileInput = document.getElementById("deleteFileInput");
    const workspace = document.getElementById("deleteWorkspace");
    const summary = document.getElementById("deleteSummary");
    const quickInput = document.getElementById("deleteQuickInput");
    const applyInputBtn = document.getElementById("deleteApplyInputBtn");
    const resetBtn = document.getElementById("deleteResetBtn");
    const changeBtn = document.getElementById("deleteChangeBtn");
    const runBtn = document.getElementById("deleteRunBtn");
    const gridEl = document.getElementById("deleteGrid");
    const alertEl = document.getElementById("deleteAlert");

    let cur = null; // { name, bytes, numPages, thumbs, toDelete: Set<number> }

    function render() {
      if (!cur) return;
      const delCount = cur.toDelete.size;
      const keepCount = cur.numPages - delCount;
      summary.textContent = `${cur.name} • Chọn xóa ${delCount}/${cur.numPages} trang (còn lại ${keepCount} trang)`;
      runBtn.disabled = delCount === 0 || keepCount === 0;

      gridEl.innerHTML = "";
      cur.thumbs.forEach((src, i) => {
        const pageNum = i + 1;
        const marked = cur.toDelete.has(pageNum);
        const card = document.createElement("div");
        card.className = `thumb-card clickable${marked ? " marked-delete" : ""}`;
        card.innerHTML = `
          <div class="thumb-img-box">
            <img src="${src}" alt="Trang ${pageNum}" />
            ${marked ? '<div class="delete-stamp"><span>SẼ XÓA</span></div>' : ""}
          </div>
          <div class="thumb-foot">
            <span class="thumb-label">Trang ${pageNum}</span>
            <span class="thumb-sub" style="color:${marked ? "var(--danger)" : "var(--text-muted)"}">${marked ? "Nhấn để giữ" : "Nhấn để xóa"}</span>
          </div>
        `;
        card.addEventListener("click", () => {
          if (cur.toDelete.has(pageNum)) cur.toDelete.delete(pageNum);
          else cur.toDelete.add(pageNum);
          hideAlert(alertEl);
          render();
        });
        gridEl.appendChild(card);
      });
    }

    async function loadFile(files) {
      hideAlert(alertEl);
      const file = files.find(isPdf);
      if (!file) {
        showAlert(alertEl, "error", "Vui lòng chọn đúng định dạng tệp PDF (.pdf).");
        return;
      }

      try {
        const bytes = await file.arrayBuffer();
        const { numPages, thumbs } = await renderAllPageThumbnails(bytes);
        cur = { name: file.name, bytes, numPages, thumbs, toDelete: new Set() };
        quickInput.value = "";
        dropZone.classList.add("hidden");
        workspace.classList.remove("hidden");
        render();
      } catch (err) {
        showAlert(alertEl, "error", err.message || "Không thể đọc file PDF.");
      }
    }

    bindDropZone(dropZone, fileInput, loadFile);

    applyInputBtn.addEventListener("click", () => {
      if (!cur) return;
      hideAlert(alertEl);
      try {
        const pages = window.PdfConverter.parsePageRange(quickInput.value, cur.numPages);
        pages.forEach((p) => cur.toDelete.add(p));
        render();
      } catch (err) {
        showAlert(alertEl, "error", err.message);
      }
    });

    resetBtn.addEventListener("click", () => {
      if (!cur) return;
      cur.toDelete.clear();
      quickInput.value = "";
      hideAlert(alertEl);
      render();
    });

    changeBtn.addEventListener("click", () => {
      cur = null;
      workspace.classList.add("hidden");
      dropZone.classList.remove("hidden");
      hideAlert(alertEl);
    });

    runBtn.addEventListener("click", async () => {
      if (!cur || cur.toDelete.size === 0) return;
      if (cur.toDelete.size >= cur.numPages) {
        showAlert(alertEl, "error", "Không thể xóa hết tất cả các trang — cần giữ lại ít nhất 1 trang.");
        return;
      }
      hideAlert(alertEl);
      runBtn.disabled = true;
      const oldText = runBtn.textContent;
      runBtn.textContent = "Đang xóa trang...";

      try {
        const { PDFDocument } = ensurePdfLib();
        const srcDoc = await PDFDocument.load(cur.bytes.slice(0), { ignoreEncryption: true });
        const outDoc = await PDFDocument.create();
        const keepIndices = [];
        for (let i = 0; i < cur.numPages; i++) {
          if (!cur.toDelete.has(i + 1)) keepIndices.push(i);
        }
        const copied = await outDoc.copyPages(srcDoc, keepIndices);
        copied.forEach((p) => outDoc.addPage(p));

        const outBytes = await outDoc.save();
        window.PdfPreviewModal.openSingle({
          bytes: outBytes,
          filename: `${stripPdfExt(cur.name)}_da-xoa-trang.pdf`,
          title: `Xem trước PDF sau khi xóa ${cur.toDelete.size} trang (còn ${keepIndices.length} trang)`,
        });
        showAlert(
          alertEl,
          "success",
          `Đã xóa ${cur.toDelete.size} trang (còn ${keepIndices.length} trang) — kiểm tra trong khung xem trước rồi bấm Tải xuống.`
        );
      } catch (err) {
        showAlert(alertEl, "error", `Lỗi khi xóa trang: ${err.message}`);
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = oldText;
      }
    });
  }

  /* ============================================================
     4. ROTATE PAGES (Xoay trang PDF)
     ============================================================ */
  function initRotateTool() {
    const dropZone = document.getElementById("rotateDropZone");
    const fileInput = document.getElementById("rotateFileInput");
    const workspace = document.getElementById("rotateWorkspace");
    const summary = document.getElementById("rotateSummary");
    const allLeftBtn = document.getElementById("rotateAllLeftBtn");
    const allRightBtn = document.getElementById("rotateAllRightBtn");
    const resetBtn = document.getElementById("rotateResetBtn");
    const changeBtn = document.getElementById("rotateChangeBtn");
    const runBtn = document.getElementById("rotateRunBtn");
    const gridEl = document.getElementById("rotateGrid");
    const alertEl = document.getElementById("rotateAlert");

    let cur = null; // { name, bytes, numPages, thumbs, deltas: number[] }

    function normAngle(deg) {
      return ((deg % 360) + 360) % 360;
    }

    function render() {
      if (!cur) return;
      const rotatedCount = cur.deltas.filter((d) => normAngle(d) !== 0).length;
      summary.textContent = `${cur.name} • ${cur.numPages} trang (${rotatedCount} trang đã xoay)`;

      gridEl.innerHTML = "";
      cur.thumbs.forEach((src, i) => {
        const deg = normAngle(cur.deltas[i]);
        const card = document.createElement("div");
        card.className = "thumb-card";

        const imgBox = document.createElement("div");
        imgBox.className = "thumb-img-box";
        const img = document.createElement("img");
        img.src = src;
        img.alt = `Trang ${i + 1}`;
        img.style.transform = `rotate(${deg}deg)`;
        imgBox.appendChild(img);

        const foot = document.createElement("div");
        foot.className = "thumb-foot";
        foot.innerHTML = `<span class="thumb-label">Trang ${i + 1}</span><span class="thumb-sub">${deg ? `${deg}°` : "0°"}</span>`;

        const ctrls = document.createElement("div");
        ctrls.className = "thumb-controls";

        const leftBtn = document.createElement("button");
        leftBtn.type = "button";
        leftBtn.className = "mini-btn";
        leftBtn.textContent = "↺ -90°";
        leftBtn.addEventListener("click", () => {
          cur.deltas[i] = normAngle(cur.deltas[i] - 90);
          render();
        });

        const rightBtn = document.createElement("button");
        rightBtn.type = "button";
        rightBtn.className = "mini-btn";
        rightBtn.textContent = "↻ +90°";
        rightBtn.addEventListener("click", () => {
          cur.deltas[i] = normAngle(cur.deltas[i] + 90);
          render();
        });

        ctrls.append(leftBtn, rightBtn);
        card.append(imgBox, foot, ctrls);
        gridEl.appendChild(card);
      });
    }

    async function loadFile(files) {
      hideAlert(alertEl);
      const file = files.find(isPdf);
      if (!file) {
        showAlert(alertEl, "error", "Vui lòng chọn đúng định dạng tệp PDF (.pdf).");
        return;
      }

      try {
        const bytes = await file.arrayBuffer();
        const { numPages, thumbs } = await renderAllPageThumbnails(bytes);
        cur = { name: file.name, bytes, numPages, thumbs, deltas: Array(numPages).fill(0) };
        dropZone.classList.add("hidden");
        workspace.classList.remove("hidden");
        render();
      } catch (err) {
        showAlert(alertEl, "error", err.message || "Không thể đọc file PDF.");
      }
    }

    bindDropZone(dropZone, fileInput, loadFile);

    allLeftBtn.addEventListener("click", () => {
      if (!cur) return;
      cur.deltas = cur.deltas.map((d) => normAngle(d - 90));
      render();
    });
    allRightBtn.addEventListener("click", () => {
      if (!cur) return;
      cur.deltas = cur.deltas.map((d) => normAngle(d + 90));
      render();
    });
    resetBtn.addEventListener("click", () => {
      if (!cur) return;
      cur.deltas = Array(cur.numPages).fill(0);
      render();
    });
    changeBtn.addEventListener("click", () => {
      cur = null;
      workspace.classList.add("hidden");
      dropZone.classList.remove("hidden");
      hideAlert(alertEl);
    });

    runBtn.addEventListener("click", async () => {
      if (!cur) return;
      hideAlert(alertEl);
      runBtn.disabled = true;
      const oldText = runBtn.textContent;
      runBtn.textContent = "Đang xoay PDF...";

      try {
        const { PDFDocument, degrees } = ensurePdfLib();
        const pdfDoc = await PDFDocument.load(cur.bytes.slice(0), { ignoreEncryption: true });
        const pages = pdfDoc.getPages();

        pages.forEach((p, idx) => {
          const delta = normAngle(cur.deltas[idx]);
          if (delta !== 0) {
            const currentAngle = p.getRotation().angle || 0;
            p.setRotation(degrees(normAngle(currentAngle + delta)));
          }
        });

        const outBytes = await pdfDoc.save();
        window.PdfPreviewModal.openSingle({
          bytes: outBytes,
          filename: `${stripPdfExt(cur.name)}_da-xoay.pdf`,
          title: `Xem trước PDF đã xoay trang (${cur.numPages} trang)`,
        });
        showAlert(alertEl, "success", "Đã xoay trang xong — kiểm tra bản xem trước rồi bấm Tải xuống.");
      } catch (err) {
        showAlert(alertEl, "error", `Lỗi khi xoay trang PDF: ${err.message}`);
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = oldText;
      }
    });
  }

  /* ============================================================
     5. REORDER PAGES (Sắp xếp thứ tự trang PDF)
     ============================================================ */
  function initReorderTool() {
    const dropZone = document.getElementById("reorderDropZone");
    const fileInput = document.getElementById("reorderFileInput");
    const workspace = document.getElementById("reorderWorkspace");
    const summary = document.getElementById("reorderSummary");
    const reverseBtn = document.getElementById("reorderReverseBtn");
    const resetBtn = document.getElementById("reorderResetBtn");
    const changeBtn = document.getElementById("reorderChangeBtn");
    const runBtn = document.getElementById("reorderRunBtn");
    const gridEl = document.getElementById("reorderGrid");
    const alertEl = document.getElementById("reorderAlert");

    let cur = null; // { name, bytes, numPages, thumbs, order: number[] (0-based) }
    let dragSrcPos = null;

    function render() {
      if (!cur) return;
      summary.textContent = `${cur.name} • ${cur.numPages} trang — Kéo thả thẻ hoặc bấm ← / → để đổi vị trí`;

      gridEl.innerHTML = "";
      cur.order.forEach((origIdx, pos) => {
        const card = document.createElement("div");
        card.className = "thumb-card draggable";
        card.draggable = true;

        card.addEventListener("dragstart", () => {
          dragSrcPos = pos;
          card.classList.add("dragging");
        });
        card.addEventListener("dragend", () => {
          dragSrcPos = null;
          card.classList.remove("dragging");
          gridEl.querySelectorAll(".drag-target").forEach((n) => n.classList.remove("drag-target"));
        });
        card.addEventListener("dragover", (e) => {
          e.preventDefault();
          if (dragSrcPos !== null && dragSrcPos !== pos) card.classList.add("drag-target");
        });
        card.addEventListener("dragleave", () => card.classList.remove("drag-target"));
        card.addEventListener("drop", (e) => {
          e.preventDefault();
          card.classList.remove("drag-target");
          if (dragSrcPos !== null && dragSrcPos !== pos) {
            const [moved] = cur.order.splice(dragSrcPos, 1);
            cur.order.splice(pos, 0, moved);
            render();
          }
        });

        const imgBox = document.createElement("div");
        imgBox.className = "thumb-img-box";
        const img = document.createElement("img");
        img.src = cur.thumbs[origIdx];
        img.alt = `Trang gốc ${origIdx + 1}`;
        imgBox.appendChild(img);

        const foot = document.createElement("div");
        foot.className = "thumb-foot";
        foot.innerHTML = `<span class="thumb-label">Vị trí #${pos + 1}</span><span class="thumb-sub">Gốc tr.${origIdx + 1}</span>`;

        const ctrls = document.createElement("div");
        ctrls.className = "thumb-controls";

        const prevBtn = document.createElement("button");
        prevBtn.type = "button";
        prevBtn.className = "mini-btn";
        prevBtn.textContent = "←";
        prevBtn.title = "Di chuyển sang trái";
        prevBtn.disabled = pos === 0;
        prevBtn.addEventListener("click", () => {
          [cur.order[pos - 1], cur.order[pos]] = [cur.order[pos], cur.order[pos - 1]];
          render();
        });

        const nextBtn = document.createElement("button");
        nextBtn.type = "button";
        nextBtn.className = "mini-btn";
        nextBtn.textContent = "→";
        nextBtn.title = "Di chuyển sang phải";
        nextBtn.disabled = pos === cur.order.length - 1;
        nextBtn.addEventListener("click", () => {
          [cur.order[pos + 1], cur.order[pos]] = [cur.order[pos], cur.order[pos + 1]];
          render();
        });

        ctrls.append(prevBtn, nextBtn);
        card.append(imgBox, foot, ctrls);
        gridEl.appendChild(card);
      });
    }

    async function loadFile(files) {
      hideAlert(alertEl);
      const file = files.find(isPdf);
      if (!file) {
        showAlert(alertEl, "error", "Vui lòng chọn đúng định dạng tệp PDF (.pdf).");
        return;
      }

      try {
        const bytes = await file.arrayBuffer();
        const { numPages, thumbs } = await renderAllPageThumbnails(bytes);
        cur = {
          name: file.name,
          bytes,
          numPages,
          thumbs,
          order: Array.from({ length: numPages }, (_, i) => i),
        };
        dropZone.classList.add("hidden");
        workspace.classList.remove("hidden");
        render();
      } catch (err) {
        showAlert(alertEl, "error", err.message || "Không thể đọc file PDF.");
      }
    }

    bindDropZone(dropZone, fileInput, loadFile);

    reverseBtn.addEventListener("click", () => {
      if (!cur) return;
      cur.order.reverse();
      render();
    });

    resetBtn.addEventListener("click", () => {
      if (!cur) return;
      cur.order = Array.from({ length: cur.numPages }, (_, i) => i);
      render();
    });

    changeBtn.addEventListener("click", () => {
      cur = null;
      workspace.classList.add("hidden");
      dropZone.classList.remove("hidden");
      hideAlert(alertEl);
    });

    runBtn.addEventListener("click", async () => {
      if (!cur) return;
      hideAlert(alertEl);
      runBtn.disabled = true;
      const oldText = runBtn.textContent;
      runBtn.textContent = "Đang lưu thứ tự...";

      try {
        const { PDFDocument } = ensurePdfLib();
        const srcDoc = await PDFDocument.load(cur.bytes.slice(0), { ignoreEncryption: true });
        const outDoc = await PDFDocument.create();
        const copied = await outDoc.copyPages(srcDoc, cur.order);
        copied.forEach((p) => outDoc.addPage(p));

        const outBytes = await outDoc.save();
        window.PdfPreviewModal.openSingle({
          bytes: outBytes,
          filename: `${stripPdfExt(cur.name)}_da-sap-xep.pdf`,
          title: `Xem trước PDF đã sắp xếp (${cur.order.length} trang)`,
        });
        showAlert(alertEl, "success", `Đã sắp xếp lại ${cur.order.length} trang — kiểm tra trong khung xem trước rồi bấm Tải xuống.`);
      } catch (err) {
        showAlert(alertEl, "error", `Lỗi khi sắp xếp trang PDF: ${err.message}`);
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = oldText;
      }
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    initMergeTool();
    initSplitTool();
    initDeleteTool();
    initRotateTool();
    initReorderTool();
  });
})();
