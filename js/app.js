/**
 * app.js
 * UI controller for PDF2Word OCR static web application,
 * including live editable text/table previews and interactive OCR proofreading highlights.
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
    reviewBanner: document.getElementById("reviewBanner"),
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
    el.reviewBanner.classList.add("hidden");
    el.reviewBanner.textContent = "";
    el.emptyPreview.classList.remove("hidden");
    el.previewSubtitle.textContent = "Kết quả trích xuất / OCR sẽ hiển thị trực tiếp tại đây";
  }

  function updateReviewBanner() {
    if (!state.pages.length) {
      el.reviewBanner.classList.add("hidden");
      return;
    }

    const ocrPages = state.pages.filter((p) => p.method === "ocr");
    if (!ocrPages.length) {
      el.reviewBanner.classList.add("hidden");
      return;
    }

    let unresolvedCount = 0;
    const affectedPages = [];

    for (const p of ocrPages) {
      const rem = (p.reviewWarnings || []).filter((w) => !w.resolved).length;
      if (rem > 0) {
        unresolvedCount += rem;
        affectedPages.push(`Trang ${p.pageNumber} (${rem})`);
      }
    }

    el.reviewBanner.classList.remove("hidden");
    if (unresolvedCount > 0) {
      el.reviewBanner.className = "review-banner warn";
      el.reviewBanner.innerHTML =
        `<span>⚠️</span><div><strong>Cần đọc soát lại ${unresolvedCount} vị trí nghi ngờ sai chính tả / độ tin cậy thấp</strong> (${affectedPages.join(", ")}). Nhấn trực tiếp vào từng thẻ vàng hoặc ô bảng tô vàng bên dưới để nhảy tới sửa trước khi tải file Word.</div>`;
    } else {
      el.reviewBanner.className = "review-banner clean";
      el.reviewBanner.innerHTML =
        `<span>✓</span><div><strong>Rất sạch!</strong> Không còn vị trí nghi ngờ sai chính tả nào chưa soát. Bạn có thể tải file Word (.docx) ngay.</div>`;
    }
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
    updateReviewBanner();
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

  /**
   * Focus and highlight a specific word inside a textarea for 1-click proofreading
   */
  function jumpToWordInTextarea(textarea, word) {
    if (!textarea || !word) return;
    textarea.focus();
    const val = textarea.value;
    const idx = val.toLowerCase().indexOf(word.toLowerCase());
    if (idx !== -1) {
      textarea.setSelectionRange(idx, idx + word.length);
      // Approximate vertical scroll to line
      const linesBefore = val.slice(0, idx).split("\n").length - 1;
      const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 22;
      textarea.scrollTop = Math.max(0, linesBefore * lineHeight - textarea.clientHeight * 0.35);
    }
    textarea.scrollIntoView({ behavior: "smooth", block: "center" });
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

    // Per-page review counter badge
    const reviewStatusBadge = document.createElement("span");
    const warnings = page.reviewWarnings || [];
    const syncPageReviewBadge = () => {
      if (page.method !== "ocr") {
        reviewStatusBadge.classList.add("hidden");
        return;
      }
      const rem = warnings.filter((w) => !w.resolved).length;
      if (rem > 0) {
        reviewStatusBadge.className = "warn-badge";
        reviewStatusBadge.textContent = `⚠ ${rem} cần soát`;
      } else {
        reviewStatusBadge.className = "ok-badge";
        reviewStatusBadge.textContent = "✓ Đã soát";
      }
    };
    syncPageReviewBadge();
    if (page.method === "ocr") titleWrap.appendChild(reviewStatusBadge);

    const editedTag = document.createElement("span");
    editedTag.className = "edited-indicator hidden";
    editedTag.textContent = "Đã chỉnh sửa";

    head.appendChild(titleWrap);
    head.appendChild(editedTag);
    card.appendChild(head);

    // References to editable targets so warning chips can jump directly to them
    let mainTextarea = null;
    let headerTextarea = null;
    let footerTextarea = null;
    const tdMap = new Map();
    const chipRefs = [];

    const refreshWarningChips = () => {
      chipRefs.forEach(({ warn, btn }) => {
        btn.classList.toggle("resolved", Boolean(warn.resolved));
      });
      syncPageReviewBadge();
      updateReviewBanner();
    };

    // Per-page interactive proofreading strip (if OCR flagged suspicious words/cells)
    if (warnings.length > 0) {
      const strip = document.createElement("div");
      strip.className = "review-strip";

      const stripTitle = document.createElement("div");
      stripTitle.className = "review-strip-title";
      stripTitle.textContent = `⚠ Vị trí nghi ngờ cần đọc lại (${warnings.length}) — nhấn vào thẻ để nhảy tới chỗ cần sửa:`;
      strip.appendChild(stripTitle);

      const chipsWrap = document.createElement("div");
      chipsWrap.className = "review-chips";

      const maxChips = 20;
      warnings.slice(0, maxChips).forEach((warn) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "review-chip";
        btn.title = warn.reason;

        const locPrefix =
          warn.type === "cell"
            ? `H${warn.row + 1}•C${warn.col + 1}: `
            : warn.type === "header"
            ? "Tiêu đề: "
            : warn.type === "footer"
            ? "Cuối trang: "
            : "";

        btn.textContent = `${locPrefix}"${warn.word}"`;

        btn.addEventListener("click", () => {
          if (warn.type === "cell") {
            const td = tdMap.get(`${warn.row}:${warn.col}`);
            if (td) {
              td.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
              td.focus();
              td.classList.add("cell-flash");
              setTimeout(() => td.classList.remove("cell-flash"), 1400);
            }
          } else if (warn.type === "header" && headerTextarea) {
            jumpToWordInTextarea(headerTextarea, warn.word);
          } else if (warn.type === "footer" && footerTextarea) {
            jumpToWordInTextarea(footerTextarea, warn.word);
          } else if (mainTextarea) {
            jumpToWordInTextarea(mainTextarea, warn.word);
          }
        });

        chipRefs.push({ warn, btn });
        chipsWrap.appendChild(btn);
      });

      if (warnings.length > maxChips) {
        const more = document.createElement("span");
        more.className = "review-chip";
        more.style.cursor = "default";
        more.textContent = `+${warnings.length - maxChips} vị trí khác`;
        chipsWrap.appendChild(more);
      }

      strip.appendChild(chipsWrap);
      card.appendChild(strip);
    }

    const body = document.createElement("div");
    body.className = "page-card-body";

    const thumbWrap = document.createElement("div");
    thumbWrap.className = "page-thumb-wrap";
    thumbWrap.title = "Nhấn để phóng to trang PDF gốc để đối chiếu";

    const thumbImg = document.createElement("img");
    thumbImg.src = page.previewDataUrl;
    thumbImg.alt = `Trang ${page.pageNumber}`;
    thumbWrap.appendChild(thumbImg);
    thumbWrap.addEventListener("click", () => openLightbox(page.previewDataUrl, `Trang ${page.pageNumber}`));

    const contentCol = document.createElement("div");
    contentCol.className = "page-card-content";

    if (page.table && Array.isArray(page.table.rows) && page.table.rows.length > 0) {
      const headerInitial = (page.headerParagraphs || []).map((p) => p.text).join("\n");
      if (headerInitial) {
        headerTextarea = document.createElement("textarea");
        headerTextarea.className = "page-editor page-editor-compact";
        headerTextarea.value = headerInitial;
        headerTextarea.setAttribute("aria-label", `Tiêu đề phía trên bảng trang ${page.pageNumber}`);
        headerTextarea.addEventListener("input", () => {
          page.editedHeaderText = headerTextarea.value;
          page.isEdited = true;
          editedTag.classList.remove("hidden");
          const lower = headerTextarea.value.toLowerCase();
          warnings.forEach((w) => {
            if (w.type === "header" && !lower.includes(w.word.toLowerCase())) w.resolved = true;
          });
          refreshWarningChips();
          updateStats();
        });
        contentCol.appendChild(headerTextarea);
      }

      const tableWrap = document.createElement("div");
      tableWrap.className = "table-preview-wrap";

      const tbl = document.createElement("table");
      tbl.className = "preview-table";
      const tbody = document.createElement("tbody");
      const cellMeta = page.table.cellMeta || [];

      page.table.rows.forEach((rowCells, rIdx) => {
        const tr = document.createElement("tr");
        rowCells.forEach((cellVal, cIdx) => {
          const td = document.createElement("td");
          td.contentEditable = "true";
          td.spellcheck = false;
          td.textContent = cellVal || "";

          const meta = cellMeta[rIdx] && cellMeta[rIdx][cIdx];
          if (meta && meta.warnings && meta.warnings.length > 0) {
            td.classList.add("cell-needs-review");
            const reasons = meta.warnings.map((w) => `"${w.word}" (${w.reason})`).join("; ");
            td.title = `Cần soát lại: ${reasons}`;
          }

          td.addEventListener("input", () => {
            page.table.rows[rIdx][cIdx] = td.innerText.replace(/\r\n/g, "\n").trim();
            page.isEdited = true;
            editedTag.classList.remove("hidden");

            if (td.classList.contains("cell-needs-review")) {
              td.classList.remove("cell-needs-review");
              td.classList.add("cell-reviewed");
            }

            warnings.forEach((w) => {
              if (w.type === "cell" && w.row === rIdx && w.col === cIdx) {
                w.resolved = true;
              }
            });
            refreshWarningChips();
            updateStats();
          });

          tdMap.set(`${rIdx}:${cIdx}`, td);
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });

      tbl.appendChild(tbody);
      tableWrap.appendChild(tbl);
      contentCol.appendChild(tableWrap);

      const footerInitial = (page.footerParagraphs || []).map((p) => p.text).join("\n");
      if (footerInitial) {
        footerTextarea = document.createElement("textarea");
        footerTextarea.className = "page-editor page-editor-compact";
        footerTextarea.value = footerInitial;
        footerTextarea.setAttribute("aria-label", `Chú thích dưới bảng trang ${page.pageNumber}`);
        footerTextarea.addEventListener("input", () => {
          page.editedFooterText = footerTextarea.value;
          page.isEdited = true;
          editedTag.classList.remove("hidden");
          const lower = footerTextarea.value.toLowerCase();
          warnings.forEach((w) => {
            if (w.type === "footer" && !lower.includes(w.word.toLowerCase())) w.resolved = true;
          });
          refreshWarningChips();
          updateStats();
        });
        contentCol.appendChild(footerTextarea);
      }
    } else {
      mainTextarea = document.createElement("textarea");
      mainTextarea.className = "page-editor";
      mainTextarea.value = page.rawText;
      mainTextarea.placeholder =
        "(Không tìm thấy văn bản trên trang này — bạn có thể nhập nội dung trực tiếp hoặc thử chế độ Bắt buộc OCR)";
      mainTextarea.setAttribute("aria-label", `Nội dung trang ${page.pageNumber}`);

      mainTextarea.addEventListener("input", () => {
        page.editedText = mainTextarea.value;
        page.isEdited = mainTextarea.value !== page.rawText;
        editedTag.classList.toggle("hidden", !page.isEdited);

        const lower = mainTextarea.value.toLowerCase();
        warnings.forEach((w) => {
          if (w.type === "text" && !lower.includes(w.word.toLowerCase())) {
            w.resolved = true;
          }
        });
        refreshWarningChips();
        updateStats();
      });

      contentCol.appendChild(mainTextarea);
    }

    body.appendChild(thumbWrap);
    body.appendChild(contentCol);

    card.appendChild(body);
    el.pagesContainer.appendChild(card);
  }

  /* -------------------- Conversion Flow -------------------- */
  async function startConversion() {
    if (!state.pdfDoc || state.isProcessing) return;
    hideAlert();

    const mode = getSelectedMode();
    const languages = getSelectedLanguages();

    if (mode !== "text" && languages.length === 0) {
      showAlert("error", "Vui lòng chọn ít nhất 1 ngôn ngữ OCR trước khi chuyển đổi.");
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

      const totalWarns = convertedPages.reduce(
        (sum, p) => sum + (p.reviewWarnings || []).filter((w) => !w.resolved).length,
        0
      );

      setProgress(
        100,
        "Chuyển đổi hoàn tất!",
        `Đã xử lý ${convertedPages.length} trang trong ${elapsedSec.toFixed(1)} giây`
      );
      el.previewSubtitle.textContent =
        "Các vị trí nghi ngờ được đánh dấu vàng để bạn soát nhanh trước khi tải file Word (.docx)";
      el.exportActions.classList.remove("hidden");

      if (totalWarns > 0) {
        showAlert(
          "warning",
          `Hoàn tất ${convertedPages.length} trang — có ${totalWarns} vị trí nghi ngờ được tô vàng bên phải để bạn đọc soát lại trước khi tải Word (.docx).`
        );
      } else {
        showAlert(
          "success",
          `Hoàn tất! Đã chuyển đổi ${convertedPages.length} trang. Nhấn "Tải Word (.docx)" để lưu file.`
        );
      }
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

    el.convertBtn.addEventListener("click", startConversion);
    el.cancelBtn.addEventListener("click", cancelConversion);
    el.downloadDocxBtn.addEventListener("click", downloadWordFile);
    el.copyAllBtn.addEventListener("click", copyAllText);
  }

  document.addEventListener("DOMContentLoaded", () => {
    initTheme();
    syncModeVisibility();
    updateLanguageCounter();
    bindEvents();
  });
})();
