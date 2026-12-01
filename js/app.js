/**
 * app.js
 * UI controller for PDF2Word OCR static web application,
 * including live editable text & native Word table previews.
 */

(function () {
  "use strict";

  const state = {
    file: null,
    pdfDoc: null,
    pages: [],
    isProcessing: false,
    abortController: null,
    startTime: 0,
  };

  const el = {
    themeToggle: document.getElementById("themeToggle"),
    dropZone: document.getElementById("dropZone"),
    fileInput: document.getElementById("fileInput"),
    fileCard: document.getElementById("fileCard"),
    fileName: document.getElementById("fileName"),
    fileDetails: document.getElementById("fileDetails"),
    removeFileBtn: document.getElementById("removeFileBtn"),

    modeRadios: document.querySelectorAll('input[name="mode"]'),
    ocrSettingsBlock: document.getElementById("ocrSettingsBlock"),
    langGrid: document.getElementById("langGrid"),
    selectedLangCount: document.getElementById("selectedLangCount"),
    pageRangeInput: document.getElementById("pageRangeInput"),
    dpiSelect: document.getElementById("dpiSelect"),
    fontSelect: document.getElementById("fontSelect"),
    fontSizeSelect: document.getElementById("fontSizeSelect"),
    detectTablesToggle: document.getElementById("detectTablesToggle"),
    removeRedStampToggle: document.getElementById("removeRedStampToggle"),
    viSpellFixToggle: document.getElementById("viSpellFixToggle"),
    preprocessToggle: document.getElementById("preprocessToggle"),
    pageBreakToggle: document.getElementById("pageBreakToggle"),
    includeImageToggle: document.getElementById("includeImageToggle"),
    useGeminiToggle: document.getElementById("useGeminiToggle"),
    geminiKeyPanel: document.getElementById("geminiKeyPanel"),
    geminiApiKeyInput: document.getElementById("geminiApiKeyInput"),

    convertBtn: document.getElementById("convertBtn"),
    cancelBtn: document.getElementById("cancelBtn"),
    progressBox: document.getElementById("progressBox"),
    progressStatus: document.getElementById("progressStatus"),
    progressPercent: document.getElementById("progressPercent"),
    progressBar: document.getElementById("progressBar"),
    progressSub: document.getElementById("progressSub"),
    alertBox: document.getElementById("alertBox"),

    previewSubtitle: document.getElementById("previewSubtitle"),
    exportActions: document.getElementById("exportActions"),
    copyAllBtn: document.getElementById("copyAllBtn"),
    downloadDocxBtn: document.getElementById("downloadDocxBtn"),
    statsStrip: document.getElementById("statsStrip"),
    statPages: document.getElementById("statPages"),
    statOcrPages: document.getElementById("statOcrPages"),
    statConfidence: document.getElementById("statConfidence"),
    statWords: document.getElementById("statWords"),
    statElapsed: document.getElementById("statElapsed"),
    emptyPreview: document.getElementById("emptyPreview"),
    pagesContainer: document.getElementById("pagesContainer"),
  };

  /* -------------------- Theme -------------------- */
  function initTheme() {
    const saved = localStorage.getItem("pdf2word-theme");
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const theme = saved || (prefersDark ? "dark" : "light");
    document.documentElement.setAttribute("data-theme", theme);
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") || "light";
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("pdf2word-theme", next);
  }

  /* -------------------- Helpers -------------------- */
  function formatFileSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function countWords(text) {
    const cleaned = (text || "").trim();
    if (!cleaned) return 0;
    return cleaned.split(/\s+/).length;
  }

  function getPagePlainText(page) {
    if (page.table && Array.isArray(page.table.rows)) {
      const parts = [];
      const headerTxt =
        typeof page.editedHeaderText === "string"
          ? page.editedHeaderText
          : (page.headerParagraphs || []).map((p) => p.text).join("\n");
      if (headerTxt.trim()) parts.push(headerTxt.trim());

      parts.push(
        page.table.rows
          .map((row) => row.map((c) => String(c || "").replace(/\n/g, " ")).join("\t"))
          .join("\n")
      );

      const footerTxt =
        typeof page.editedFooterText === "string"
          ? page.editedFooterText
          : (page.footerParagraphs || []).map((p) => p.text).join("\n");
      if (footerTxt.trim()) parts.push(footerTxt.trim());
      return parts.join("\n\n");
    }

    return page.isEdited ? page.editedText : page.rawText;
  }

  function getSelectedMode() {
    for (const radio of el.modeRadios) {
      if (radio.checked) return radio.value;
    }
    return "auto";
  }

  function getSelectedLanguages() {
    const checked = el.langGrid.querySelectorAll('input[type="checkbox"]:checked');
    return Array.from(checked).map((cb) => cb.value);
  }

  function updateLanguageCounter() {
    const langs = getSelectedLanguages();
    el.selectedLangCount.textContent = `${langs.length} ngôn ngữ đã chọn`;
  }

  function syncModeVisibility() {
    const mode = getSelectedMode();
    const isTextOnly = mode === "text";
    el.ocrSettingsBlock.style.opacity = isTextOnly ? "0.45" : "1";
    el.ocrSettingsBlock.style.pointerEvents = isTextOnly ? "none" : "auto";
    el.dpiSelect.disabled = isTextOnly;
    el.preprocessToggle.disabled = isTextOnly;
    el.removeRedStampToggle.disabled = isTextOnly;
    el.detectTablesToggle.disabled = isTextOnly;
    el.viSpellFixToggle.disabled = isTextOnly;
    el.useGeminiToggle.disabled = isTextOnly;
  }

  function syncGeminiVisibility() {
    const enabled = el.useGeminiToggle.checked;
    el.geminiKeyPanel.classList.toggle("hidden", !enabled);
  }

  function showAlert(type, message) {
    el.alertBox.className = `alert-box ${type}`;
    el.alertBox.textContent = message;
    el.alertBox.classList.remove("hidden");
  }

  function hideAlert() {
    el.alertBox.classList.add("hidden");
    el.alertBox.textContent = "";
  }

  function setProgress(percent, status, sub) {
    el.progressBox.classList.remove("hidden");
    el.progressPercent.textContent = `${percent}%`;
    el.progressBar.style.width = `${percent}%`;
    el.progressStatus.textContent = status;
    el.progressSub.textContent = sub || "";
  }

  function resetPreview() {
    state.pages = [];
    el.pagesContainer.innerHTML = "";
    el.pagesContainer.classList.add("hidden");
    el.exportActions.classList.add("hidden");
    el.statsStrip.classList.add("hidden");
    el.emptyPreview.classList.remove("hidden");
    el.previewSubtitle.textContent = "Kết quả trích xuất / OCR sẽ hiển thị trực tiếp tại đây";
  }

  function updateStats(elapsedSec) {
    const total = state.pages.length;
    const ocrPages = state.pages.filter((p) => p.method === "ocr");
    const confValues = ocrPages.map((p) => p.confidence).filter((v) => typeof v === "number");
    const avgConf = confValues.length
      ? `${Math.round(confValues.reduce((a, b) => a + b, 0) / confValues.length)}%`
      : "—";

    const totalWords = state.pages.reduce((sum, p) => sum + countWords(getPagePlainText(p)), 0);

    el.statPages.textContent = String(total);
    el.statOcrPages.textContent = String(ocrPages.length);
    el.statConfidence.textContent = avgConf;
    el.statWords.textContent = totalWords.toLocaleString("vi-VN");
    if (typeof elapsedSec === "number") {
      el.statElapsed.textContent = `${elapsedSec.toFixed(1)}s`;
    }
    el.statsStrip.classList.remove("hidden");
  }

  /* -------------------- File Handling -------------------- */
  async function handleFileSelection(file) {
    if (!file) return;
    hideAlert();

    const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    if (!isPdf) {
      showAlert("error", "Vui lòng chọn đúng định dạng tệp PDF (.pdf).");
      return;
    }

    if (file.size > 60 * 1024 * 1024) {
      showAlert(
        "warning",
        `File có dung lượng khá lớn (${formatFileSize(file.size)}). Bạn nên nhập phạm vi trang (VD: 1-10) để trình duyệt xử lý mượt hơn.`
      );
    }

    state.file = file;
    state.pdfDoc = null;
    resetPreview();

    el.dropZone.classList.add("hidden");
    el.fileCard.classList.remove("hidden");
    el.fileName.textContent = file.name;
    el.fileName.title = file.name;
    el.fileDetails.textContent = `${formatFileSize(file.size)} • Đang phân tích số trang...`;
    el.convertBtn.disabled = true;

    try {
      const arrayBuffer = await file.arrayBuffer();
      const pdfDoc = await window.PdfConverter.loadPdfDocument(arrayBuffer);
      state.pdfDoc = pdfDoc;
      el.fileDetails.textContent = `${formatFileSize(file.size)} • ${pdfDoc.numPages} trang`;
      el.pageRangeInput.placeholder = `Tất cả 1–${pdfDoc.numPages} (VD: 1-3, 5)`;
      el.convertBtn.disabled = false;
    } catch (err) {
      el.fileDetails.textContent = `${formatFileSize(file.size)} • Không thể đọc file`;
      showAlert("error", err.message || "Không thể đọc tệp PDF này.");
      el.convertBtn.disabled = true;
    }
  }

  function clearSelectedFile() {
    if (state.isProcessing) return;
    state.file = null;
    state.pdfDoc = null;
    el.fileInput.value = "";
    el.fileCard.classList.add("hidden");
    el.dropZone.classList.remove("hidden");
    el.convertBtn.disabled = true;
    el.progressBox.classList.add("hidden");
    hideAlert();
    resetPreview();
  }

  /* -------------------- Lightbox -------------------- */
  function openLightbox(src, alt) {
    const overlay = document.createElement("div");
    overlay.className = "lightbox";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", alt || "Xem ảnh trang PDF");

    const img = document.createElement("img");
    img.src = src;
    img.alt = alt || "";

    overlay.appendChild(img);
    overlay.addEventListener("click", () => overlay.remove());

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        overlay.remove();
        document.removeEventListener("keydown", onKeyDown);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.body.appendChild(overlay);
  }

  /* -------------------- Page Preview Card -------------------- */
  function appendPageCard(page) {
    el.emptyPreview.classList.add("hidden");
    el.pagesContainer.classList.remove("hidden");

    const card = document.createElement("article");
    card.className = "page-card";

    const head = document.createElement("div");
    head.className = "page-card-head";

    const titleWrap = document.createElement("div");
    titleWrap.className = "page-card-title";

    const pageTitle = document.createElement("span");
    pageTitle.textContent = `Trang ${page.pageNumber}`;
    titleWrap.appendChild(pageTitle);

    const badge = document.createElement("span");
    badge.className = `method-badge ${page.method}`;
    badge.textContent = page.method === "ocr" ? "OCR Scan" : "Văn bản gốc";
    titleWrap.appendChild(badge);

    if (page.methodNote) {
      const noteBadge = document.createElement("span");
      noteBadge.className = "info-badge";
      noteBadge.textContent = page.methodNote;
      titleWrap.appendChild(noteBadge);
    }

    if (page.orientation === "landscape") {
      const orientBadge = document.createElement("span");
      orientBadge.className = "orient-badge";
      orientBadge.textContent = "Khổ ngang";
      titleWrap.appendChild(orientBadge);
    }

    if (page.method === "ocr" && typeof page.confidence === "number") {
      const conf = document.createElement("span");
      conf.className = "confidence-tag";
      conf.textContent = `Tin cậy ${page.confidence}%`;
      titleWrap.appendChild(conf);
    }

    const editedTag = document.createElement("span");
    editedTag.className = "edited-indicator hidden";
    editedTag.textContent = "Đã chỉnh sửa";

    head.appendChild(titleWrap);
    head.appendChild(editedTag);

    const body = document.createElement("div");
    body.className = "page-card-body";

    const thumbWrap = document.createElement("div");
    thumbWrap.className = "page-thumb-wrap";
    thumbWrap.title = "Nhấn để phóng to trang PDF gốc";

    const thumbImg = document.createElement("img");
    thumbImg.src = page.previewDataUrl;
    thumbImg.alt = `Trang ${page.pageNumber}`;
    thumbWrap.appendChild(thumbImg);
    thumbWrap.addEventListener("click", () => openLightbox(page.previewDataUrl, `Trang ${page.pageNumber}`));

    const contentCol = document.createElement("div");
    contentCol.className = "page-card-content";

    if (page.table && Array.isArray(page.table.rows) && page.table.rows.length > 0) {
      // Optional header text above table
      const headerInitial = (page.headerParagraphs || []).map((p) => p.text).join("\n");
      if (headerInitial) {
        const headerEditor = document.createElement("textarea");
        headerEditor.className = "page-editor page-editor-compact";
        headerEditor.value = headerInitial;
        headerEditor.setAttribute("aria-label", `Tiêu đề phía trên bảng trang ${page.pageNumber}`);
        headerEditor.addEventListener("input", () => {
          page.editedHeaderText = headerEditor.value;
          page.isEdited = true;
          editedTag.classList.remove("hidden");
          updateStats();
        });
        contentCol.appendChild(headerEditor);
      }

      // Live editable HTML table
      const tableWrap = document.createElement("div");
      tableWrap.className = "table-preview-wrap";

      const tbl = document.createElement("table");
      tbl.className = "preview-table";
      const tbody = document.createElement("tbody");

      page.table.rows.forEach((rowCells, rIdx) => {
        const tr = document.createElement("tr");
        rowCells.forEach((cellVal, cIdx) => {
          const td = document.createElement("td");
          td.contentEditable = "true";
          td.spellcheck = false;
          td.textContent = cellVal || "";
          td.addEventListener("input", () => {
            page.table.rows[rIdx][cIdx] = td.innerText.replace(/\r\n/g, "\n").trim();
            page.isEdited = true;
            editedTag.classList.remove("hidden");
            updateStats();
          });
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });

      tbl.appendChild(tbody);
      tableWrap.appendChild(tbl);
      contentCol.appendChild(tableWrap);

      // Optional footer text below table
      const footerInitial = (page.footerParagraphs || []).map((p) => p.text).join("\n");
      if (footerInitial) {
        const footerEditor = document.createElement("textarea");
        footerEditor.className = "page-editor page-editor-compact";
        footerEditor.value = footerInitial;
        footerEditor.setAttribute("aria-label", `Chú thích dưới bảng trang ${page.pageNumber}`);
        footerEditor.addEventListener("input", () => {
          page.editedFooterText = footerEditor.value;
          page.isEdited = true;
          editedTag.classList.remove("hidden");
          updateStats();
        });
        contentCol.appendChild(footerEditor);
      }
    } else {
      const editor = document.createElement("textarea");
      editor.className = "page-editor";
      editor.value = page.rawText;
      editor.placeholder =
        "(Không tìm thấy văn bản trên trang này — bạn có thể nhập nội dung trực tiếp hoặc thử chế độ Bắt buộc OCR)";
      editor.setAttribute("aria-label", `Nội dung trang ${page.pageNumber}`);

      editor.addEventListener("input", () => {
        page.editedText = editor.value;
        page.isEdited = editor.value !== page.rawText;
        editedTag.classList.toggle("hidden", !page.isEdited);
        updateStats();
      });

      contentCol.appendChild(editor);
    }

    body.appendChild(thumbWrap);
    body.appendChild(contentCol);

    card.appendChild(head);
    card.appendChild(body);
    el.pagesContainer.appendChild(card);
  }

  /* -------------------- Conversion Flow -------------------- */
  async function startConversion() {
    if (!state.pdfDoc || state.isProcessing) return;
    hideAlert();

    const mode = getSelectedMode();
    const languages = getSelectedLanguages();
    const useGemini = el.useGeminiToggle.checked;
    const geminiApiKey = (el.geminiApiKeyInput.value || "").trim();

    if (mode !== "text" && languages.length === 0) {
      showAlert("error", "Vui lòng chọn ít nhất 1 ngôn ngữ OCR trước khi chuyển đổi.");
      return;
    }

    if (mode !== "text" && useGemini && !geminiApiKey) {
      showAlert("error", "Bạn đã bật AI OCR Gemini nhưng chưa dán API Key. Vui lòng dán API Key hoặc tắt tùy chọn AI OCR để dùng Tesseract miễn phí.");
      el.geminiApiKeyInput.focus();
      return;
    }

    try {
      window.PdfConverter.parsePageRange(el.pageRangeInput.value, state.pdfDoc.numPages);
    } catch (err) {
      showAlert("error", err.message);
      return;
    }

    state.isProcessing = true;
    state.abortController = new AbortController();
    state.startTime = performance.now();

    resetPreview();
    el.convertBtn.disabled = true;
    el.removeFileBtn.disabled = true;
    el.cancelBtn.classList.remove("hidden");
    el.previewSubtitle.textContent = "Đang xử lý tài liệu... kết quả từng trang sẽ xuất hiện ngay bên dưới";

    setProgress(2, "Đang khởi chạy quá trình chuyển đổi...", "");

    try {
      const convertedPages = await window.PdfConverter.convertPdfPages(
        state.pdfDoc,
        {
          mode,
          languages,
          pageRange: el.pageRangeInput.value,
          ocrScale: Number(el.dpiSelect.value) || 2.8,
          preprocess: el.preprocessToggle.checked,
          removeRedStamp: el.removeRedStampToggle.checked,
          detectTables: el.detectTablesToggle.checked,
          viSpellFix: el.viSpellFixToggle.checked,
          useGemini,
          geminiApiKey,
          includeImage: el.includeImageToggle.checked,
          signal: state.abortController.signal,
        },
        {
          onProgress: (pct, status, sub) => setProgress(pct, status, sub),
          onPageComplete: (page) => {
            state.pages.push(page);
            appendPageCard(page);
            const elapsed = (performance.now() - state.startTime) / 1000;
            updateStats(elapsed);
          },
        }
      );

      state.pages = convertedPages;
      const elapsedSec = (performance.now() - state.startTime) / 1000;
      updateStats(elapsedSec);

      setProgress(
        100,
        "Chuyển đổi hoàn tất!",
        `Đã xử lý ${convertedPages.length} trang trong ${elapsedSec.toFixed(1)} giây`
      );
      el.previewSubtitle.textContent =
        "Bạn có thể sửa trực tiếp văn bản hoặc từng ô bảng bên dưới trước khi tải file Word (.docx)";
      el.exportActions.classList.remove("hidden");
      showAlert(
        "success",
        `Hoàn tất! Đã chuyển đổi ${convertedPages.length} trang. Nhấn "Tải Word (.docx)" để lưu file.`
      );
    } catch (err) {
      if (err && err.message === "CANCELLED") {
        await window.PdfConverter.terminateOcrWorker();
        setProgress(0, "Đã hủy quá trình chuyển đổi.", "");
        showAlert("warning", "Quá trình chuyển đổi đã được hủy theo yêu cầu.");
        if (state.pages.length > 0) {
          el.exportActions.classList.remove("hidden");
        }
      } else {
        console.error("Conversion error:", err);
        showAlert("error", err?.message || "Đã xảy ra lỗi trong quá trình chuyển đổi.");
      }
    } finally {
      state.isProcessing = false;
      state.abortController = null;
      el.convertBtn.disabled = !state.pdfDoc;
      el.removeFileBtn.disabled = false;
      el.cancelBtn.classList.add("hidden");
    }
  }

  function cancelConversion() {
    if (state.abortController) {
      state.abortController.abort();
      el.cancelBtn.disabled = true;
      el.cancelBtn.textContent = "Đang hủy...";
      setTimeout(() => {
        el.cancelBtn.disabled = false;
        el.cancelBtn.textContent = "Hủy xử lý";
      }, 800);
    }
  }

  /* -------------------- Export Actions -------------------- */
  async function downloadWordFile() {
    if (!state.pages.length) return;
    hideAlert();

    const originalLabel = el.downloadDocxBtn.innerHTML;
    el.downloadDocxBtn.disabled = true;
    el.downloadDocxBtn.textContent = "Đang tạo .docx...";

    try {
      const baseName = (state.file?.name || "document").replace(/\.pdf$/i, "");
      const blob = await window.DocxBuilder.generateDocxBlob(state.pages, {
        title: baseName,
        fontFamily: el.fontSelect.value,
        fontSizePt: Number(el.fontSizeSelect.value) || 12,
        pageBreak: el.pageBreakToggle.checked,
        includeImage: el.includeImageToggle.checked,
      });

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${baseName}.docx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      console.error("DOCX build error:", err);
      showAlert("error", err?.message || "Không thể tạo file Word (.docx).");
    } finally {
      el.downloadDocxBtn.disabled = false;
      el.downloadDocxBtn.innerHTML = originalLabel;
    }
  }

  async function copyAllText() {
    if (!state.pages.length) return;
    const text = state.pages.map((p) => getPagePlainText(p)).join("\n\n---\n\n");

    try {
      await navigator.clipboard.writeText(text);
      const oldHtml = el.copyAllBtn.innerHTML;
      el.copyAllBtn.textContent = "Đã sao chép!";
      setTimeout(() => {
        el.copyAllBtn.innerHTML = oldHtml;
      }, 1800);
    } catch (_) {
      showAlert(
        "warning",
        "Trình duyệt không cho phép sao chép tự động. Bạn có thể chọn văn bản trong khung xem trước để sao chép."
      );
    }
  }

  /* -------------------- Event Binding -------------------- */
  function bindEvents() {
    el.themeToggle.addEventListener("click", toggleTheme);

    el.dropZone.addEventListener("click", () => el.fileInput.click());
    el.dropZone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        el.fileInput.click();
      }
    });

    el.fileInput.addEventListener("change", (e) => {
      if (e.target.files && e.target.files[0]) {
        handleFileSelection(e.target.files[0]);
      }
    });

    ["dragenter", "dragover"].forEach((evt) => {
      el.dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.dropZone.classList.add("drag-over");
      });
    });

    ["dragleave", "drop"].forEach((evt) => {
      el.dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.dropZone.classList.remove("drag-over");
      });
    });

    el.dropZone.addEventListener("drop", (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFileSelection(file);
    });

    el.removeFileBtn.addEventListener("click", clearSelectedFile);

    el.modeRadios.forEach((r) => r.addEventListener("change", syncModeVisibility));
    el.langGrid.addEventListener("change", updateLanguageCounter);

    el.useGeminiToggle.addEventListener("change", () => {
      syncGeminiVisibility();
      localStorage.setItem("pdf2word-use-gemini", el.useGeminiToggle.checked ? "1" : "0");
    });

    el.geminiApiKeyInput.addEventListener("input", () => {
      localStorage.setItem("pdf2word-gemini-key", el.geminiApiKeyInput.value.trim());
    });

    el.convertBtn.addEventListener("click", startConversion);
    el.cancelBtn.addEventListener("click", cancelConversion);
    el.downloadDocxBtn.addEventListener("click", downloadWordFile);
    el.copyAllBtn.addEventListener("click", copyAllText);
  }

  document.addEventListener("DOMContentLoaded", () => {
    initTheme();
    const savedKey = localStorage.getItem("pdf2word-gemini-key");
    if (savedKey) el.geminiApiKeyInput.value = savedKey;
    if (localStorage.getItem("pdf2word-use-gemini") === "1" && savedKey) {
      el.useGeminiToggle.checked = true;
    }
    syncModeVisibility();
    syncGeminiVisibility();
    updateLanguageCounter();
    bindEvents();
  });
})();
