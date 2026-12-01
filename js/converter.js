/**
 * converter.js
 * Core 100% browser-based PDF analysis, digital text layout extraction (PDF.js),
 * scan image preprocessing, and multi-language OCR engine (Tesseract.js v5).
 */

(function (global) {
  "use strict";

  const PDFJS_VERSION = "3.11.174";
  const PDFJS_CDN_BASE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}`;
  const PDFJS_WORKER_URL = `${PDFJS_CDN_BASE}/build/pdf.worker.min.js`;

  let workerConfigured = false;
  let cachedOcrWorker = null;
  let cachedOcrLangs = "";

  function ensurePdfJsConfigured() {
    if (workerConfigured) return;
    const pdfjsLib = global.pdfjsLib;
    if (!pdfjsLib) {
      throw new Error("Thư viện PDF.js chưa tải xong. Vui lòng kiểm tra kết nối mạng và tải lại trang.");
    }

    // Use a same-origin Blob wrapper to prevent cross-origin Worker restrictions
    try {
      const workerBlob = new Blob([`importScripts("${PDFJS_WORKER_URL}");`], {
        type: "application/javascript",
      });
      pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(workerBlob);
    } catch (_) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
    }

    workerConfigured = true;
  }

  /**
   * Load PDF document from ArrayBuffer with full CMap & standard font support
   * (crucial for Vietnamese, Japanese, Korean, and Chinese PDFs)
   */
  async function loadPdfDocument(arrayBuffer) {
    ensurePdfJsConfigured();
    // Pass a copy because PDF.js transfers/detaches the underlying ArrayBuffer to the worker
    const dataCopy = new Uint8Array(arrayBuffer.slice(0));
    const loadingTask = global.pdfjsLib.getDocument({
      data: dataCopy,
      cMapUrl: `${PDFJS_CDN_BASE}/cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${PDFJS_CDN_BASE}/standard_fonts/`,
    });

    try {
      return await loadingTask.promise;
    } catch (err) {
      if (err && err.name === "PasswordException") {
        throw new Error("File PDF này có mật khẩu bảo vệ. Vui lòng mở khóa mật khẩu trước khi chuyển đổi.");
      }
      throw new Error(`Không thể đọc file PDF: ${err?.message || "Định dạng không hợp lệ"}`);
    }
  }

  /**
   * Parse page range string like "1-3, 5, 8-10" into sorted unique 1-based page numbers
   */
  function parsePageRange(rangeStr, totalPages) {
    const trimmed = (rangeStr || "").trim();
    if (!trimmed) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }

    const pages = new Set();
    const parts = trimmed.split(",");

    for (const rawPart of parts) {
      const part = rawPart.trim();
      if (!part) continue;

      if (part.includes("-")) {
        const bounds = part.split("-").map((s) => s.trim());
        if (bounds.length !== 2) {
          throw new Error(`Phạm vi trang không hợp lệ: "${part}". Ví dụ đúng: 1-3, 5, 8-10`);
        }
        const start = Number(bounds[0]);
        const end = Number(bounds[1]);
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > totalPages) {
          throw new Error(`Khoảng trang "${part}" vượt quá phạm vi tài liệu (1–${totalPages}).`);
        }
        for (let p = start; p <= end; p++) {
          pages.add(p);
        }
      } else {
        const num = Number(part);
        if (!Number.isInteger(num) || num < 1 || num > totalPages) {
          throw new Error(`Số trang "${part}" không hợp lệ (tài liệu có ${totalPages} trang).`);
        }
        pages.add(num);
      }
    }

    if (pages.size === 0) {
      throw new Error("Phạm vi trang không chứa trang nào hợp lệ.");
    }

    return Array.from(pages).sort((a, b) => a - b);
  }

  /**
   * Render a PDF page onto an HTMLCanvasElement at the given scale
   */
  async function renderPageToCanvas(page, scale) {
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      intent: "display",
    }).promise;

    return { canvas, viewport };
  }

  /**
   * Gently preprocess scanned page image for better OCR accuracy:
   * - Convert to luminance grayscale
   * - Percentile-based contrast stretch (2%–98%) so faded text becomes dark and gray paper turns white
   *   without destroying thin Vietnamese diacritics
   */
  function preprocessCanvasForOCR(sourceCanvas) {
    const out = document.createElement("canvas");
    out.width = sourceCanvas.width;
    out.height = sourceCanvas.height;
    const ctx = out.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(sourceCanvas, 0, 0);

    const imgData = ctx.getImageData(0, 0, out.width, out.height);
    const data = imgData.data;
    const len = data.length;
    const histogram = new Uint32Array(256);
    const pixelCount = len / 4;

    // 1. Grayscale conversion + histogram
    for (let i = 0; i < len; i += 4) {
      const gray = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      data[i] = gray;
      data[i + 1] = gray;
      data[i + 2] = gray;
      histogram[gray]++;
    }

    // 2. Find 1.5% low and 97% high percentiles for gentle contrast normalization
    const lowTarget = Math.floor(pixelCount * 0.015);
    const highTarget = Math.floor(pixelCount * 0.97);

    let acc = 0;
    let minVal = 0;
    let maxVal = 255;

    for (let v = 0; v < 256; v++) {
      acc += histogram[v];
      if (acc >= lowTarget) {
        minVal = v;
        break;
      }
    }

    acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += histogram[v];
      if (acc >= highTarget) {
        maxVal = v;
        break;
      }
    }

    const range = Math.max(1, maxVal - minVal);
    if (range < 245 && range > 20) {
      const scale = 255 / range;
      for (let i = 0; i < len; i += 4) {
        let val = (data[i] - minVal) * scale;
        // Mild gamma boost for crisp text edges while keeping white background pure white
        if (val > 230) val = 255;
        else if (val < 0) val = 0;
        const clamped = Math.round(val);
        data[i] = clamped;
        data[i + 1] = clamped;
        data[i + 2] = clamped;
      }
    }

    ctx.putImageData(imgData, 0, 0);
    return out;
  }

  /**
   * Convert a canvas to JPEG Uint8Array (for optional embedding inside .docx)
   */
  async function canvasToJpegBytes(canvas, quality = 0.82) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) return null;
    const buffer = await blob.arrayBuffer();
    return new Uint8Array(buffer);
  }

  function median(numbers) {
    if (!numbers.length) return 12;
    const sorted = [...numbers].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function looksLikeListStart(text) {
    return /^(\d+[\.\)]|[•\-–—▪●◦\*]|[a-zA-Z]\)|[IVXLCDM]+\.)\s+/.test(text.trim());
  }

  /**
   * Extract structured paragraphs (headings, bold/italic, alignment) from a digital PDF page
   */
  async function extractDigitalText(page) {
    const viewport = page.getViewport({ scale: 1.0 });
    const pageWidth = viewport.width || 595;
    const textContent = await page.getTextContent();
    const styles = textContent.styles || {};

    const rawItems = [];
    for (const item of textContent.items) {
      if (!item || typeof item.str !== "string") continue;
      if (!item.str.trim() && item.str !== " ") continue;

      const tx = item.transform || [12, 0, 0, 12, 0, 0];
      const fontSize = Math.hypot(tx[0], tx[1]) || Math.abs(tx[3]) || 12;
      const x = tx[4];
      const y = tx[5]; // PDF coordinate: bottom-left origin
      const width = item.width || 0;

      const styleInfo = styles[item.fontName] || {};
      const fontDesc = `${item.fontName || ""} ${styleInfo.fontFamily || ""}`.toLowerCase();
      const bold = /bold|black|heavy|demi|semibold|medi/.test(fontDesc);
      const italics = /italic|oblique/.test(fontDesc);

      rawItems.push({
        str: item.str,
        x,
        y,
        width,
        fontSize,
        bold,
        italics,
      });
    }

    const totalNonSpaceChars = rawItems.reduce((sum, it) => sum + it.str.replace(/\s+/g, "").length, 0);
    const replacementChars = rawItems.reduce((sum, it) => sum + (it.str.match(/\uFFFD/g) || []).length, 0);
    const hasQualityDigitalText =
      totalNonSpaceChars >= 25 && (totalNonSpaceChars === 0 || replacementChars / totalNonSpaceChars < 0.08);

    if (rawItems.length === 0) {
      return {
        hasQualityDigitalText: false,
        paragraphs: [],
        rawText: "",
      };
    }

    // 1. Group items into visual lines by Y coordinate (top-to-bottom => descending PDF Y)
    rawItems.sort((a, b) => b.y - a.y || a.x - b.x);

    const lines = [];
    for (const item of rawItems) {
      let targetLine = null;
      for (let i = lines.length - 1; i >= Math.max(0, lines.length - 4); i--) {
        const line = lines[i];
        const tolerance = Math.max(3, Math.min(line.avgFontSize, item.fontSize) * 0.55);
        if (Math.abs(line.y - item.y) <= tolerance) {
          targetLine = line;
          break;
        }
      }

      if (!targetLine) {
        lines.push({
          y: item.y,
          avgFontSize: item.fontSize,
          items: [item],
        });
      } else {
        targetLine.items.push(item);
        targetLine.avgFontSize =
          targetLine.items.reduce((s, it) => s + it.fontSize, 0) / targetLine.items.length;
      }
    }

    // 2. Sort lines top-to-bottom and items within each line left-to-right
    lines.sort((a, b) => b.y - a.y);

    const builtLines = [];
    const allFontSizes = [];

    for (const line of lines) {
      line.items.sort((a, b) => a.x - b.x);

      const runs = [];
      let fullText = "";
      let prevEndX = null;

      for (const it of line.items) {
        let piece = it.str;
        if (prevEndX !== null) {
          const gap = it.x - prevEndX;
          const spaceThreshold = Math.max(1.8, it.fontSize * 0.22);
          if (gap > spaceThreshold && !fullText.endsWith(" ") && !piece.startsWith(" ")) {
            piece = " " + piece;
          }
        }

        fullText += piece;
        prevEndX = it.x + it.width;

        const prevRun = runs[runs.length - 1];
        if (
          prevRun &&
          prevRun.bold === it.bold &&
          prevRun.italics === it.italics &&
          Math.abs(prevRun.sizePt - it.fontSize) < 0.8
        ) {
          prevRun.text += piece;
        } else {
          runs.push({
            text: piece,
            bold: it.bold,
            italics: it.italics,
            sizePt: it.fontSize,
          });
        }
      }

      const trimmed = fullText.trim();
      if (!trimmed) continue;

      const minX = line.items[0].x;
      const lastItem = line.items[line.items.length - 1];
      const maxX = lastItem.x + lastItem.width;
      const lineWidth = Math.max(0, maxX - minX);
      const centerOffset = Math.abs((minX + maxX) / 2 - pageWidth / 2);

      let alignment = "left";
      if (lineWidth < pageWidth * 0.72 && centerOffset < pageWidth * 0.06 && minX > pageWidth * 0.14) {
        alignment = "center";
      } else if (lineWidth < pageWidth * 0.55 && minX > pageWidth * 0.45) {
        alignment = "right";
      }

      allFontSizes.push(line.avgFontSize);

      builtLines.push({
        y: line.y,
        minX,
        maxX,
        lineWidth,
        fontSize: line.avgFontSize,
        alignment,
        text: trimmed,
        runs,
      });
    }

    const bodyFontSize = median(allFontSizes);

    // 3. Merge lines into clean paragraphs
    const paragraphs = [];
    let current = null;

    for (let i = 0; i < builtLines.length; i++) {
      const line = builtLines[i];

      let heading = null;
      if (line.fontSize >= bodyFontSize * 1.45 && line.text.length <= 160) heading = 1;
      else if (line.fontSize >= bodyFontSize * 1.24 && line.text.length <= 160) heading = 2;
      else if (line.fontSize >= bodyFontSize * 1.12 && line.runs.every((r) => r.bold) && line.text.length <= 140) {
        heading = 3;
      }

      const shouldStartNew =
        !current ||
        heading !== null ||
        current.heading !== null ||
        line.alignment !== current.alignment ||
        looksLikeListStart(line.text) ||
        Math.abs(current.lastY - line.y) > Math.max(current.fontSize, line.fontSize) * 1.65 ||
        // Previous line ended significantly before the right margin -> likely end of paragraph
        (current.lastWidth < pageWidth * 0.62 && /[\.\!\?\:\;»”"]$/.test(current.text));

      if (shouldStartNew) {
        current = {
          heading,
          alignment: line.alignment,
          fontSize: line.fontSize,
          lastY: line.y,
          lastWidth: line.lineWidth,
          text: line.text,
          runs: line.runs.map((r) => ({ ...r })),
        };
        paragraphs.push(current);
      } else {
        // Handle hyphenated word wrap cleanly
        const endsWithHyphen = /[\-‐]$/.test(current.text) && !/\s-$/.test(current.text);
        if (endsWithHyphen) {
          current.text = current.text.slice(0, -1) + line.text;
          const lastRun = current.runs[current.runs.length - 1];
          if (lastRun) lastRun.text = lastRun.text.replace(/[\-‐]$/, "");
        } else {
          current.text += " " + line.text;
          current.runs.push({
            text: " ",
            bold: false,
            italics: false,
            sizePt: line.fontSize,
          });
        }

        for (const r of line.runs) {
          const prev = current.runs[current.runs.length - 1];
          if (prev && prev.bold === r.bold && prev.italics === r.italics && Math.abs(prev.sizePt - r.sizePt) < 0.8) {
            prev.text += r.text;
          } else {
            current.runs.push({ ...r });
          }
        }
        current.lastY = line.y;
        current.lastWidth = line.lineWidth;
      }
    }

    const rawText = paragraphs.map((p) => p.text).join("\n\n");

    return {
      hasQualityDigitalText,
      paragraphs,
      rawText,
    };
  }

  /**
   * Acquire or reuse a Tesseract.js v5 worker for the selected languages
   */
  async function getOcrWorker(langString, onLogger) {
    if (!global.Tesseract || !global.Tesseract.createWorker) {
      throw new Error("Thư viện OCR (Tesseract.js) chưa tải xong. Vui lòng kiểm tra kết nối mạng và tải lại trang.");
    }

    if (cachedOcrWorker && cachedOcrLangs === langString) {
      return cachedOcrWorker;
    }

    if (cachedOcrWorker) {
      try {
        await cachedOcrWorker.terminate();
      } catch (_) {}
      cachedOcrWorker = null;
      cachedOcrLangs = "";
    }

    const worker = await global.Tesseract.createWorker(langString, 1, {
      logger: (msg) => {
        if (typeof onLogger === "function") {
          onLogger(msg);
        }
      },
    });

    cachedOcrWorker = worker;
    cachedOcrLangs = langString;
    return worker;
  }

  async function terminateOcrWorker() {
    if (cachedOcrWorker) {
      try {
        await cachedOcrWorker.terminate();
      } catch (_) {}
      cachedOcrWorker = null;
      cachedOcrLangs = "";
    }
  }

  /**
   * Convert Tesseract v5 structured blocks into clean Word paragraphs
   */
  function parseOcrDataToParagraphs(data, canvasWidth) {
    const paragraphs = [];
    const lineHeights = [];

    if (Array.isArray(data.blocks) && data.blocks.length > 0) {
      for (const block of data.blocks) {
        for (const para of block.paragraphs || []) {
          for (const line of para.lines || []) {
            if (line.bbox) {
              const h = line.bbox.y1 - line.bbox.y0;
              if (h > 4) lineHeights.push(h);
            }
          }
        }
      }

      const medianLineHeight = median(lineHeights);

      for (const block of data.blocks) {
        for (const para of block.paragraphs || []) {
          const validLines = (para.lines || [])
            .map((l) => ({
              text: (l.text || "").replace(/\s+/g, " ").trim(),
              bbox: l.bbox || null,
            }))
            .filter((l) => l.text.length > 0);

          if (validLines.length === 0) continue;

          // Join wrapped lines inside paragraph cleanly
          let combined = "";
          for (let i = 0; i < validLines.length; i++) {
            const lineText = validLines[i].text;
            if (i === 0) {
              combined = lineText;
            } else if (/[\-‐]$/.test(combined) && !/\s-$/.test(combined)) {
              combined = combined.slice(0, -1) + lineText;
            } else {
              combined += " " + lineText;
            }
          }

          combined = combined.trim();
          if (!combined) continue;

          // Estimate alignment & heading from OCR bounding boxes
          let alignment = "left";
          let heading = null;

          const firstBbox = validLines[0].bbox;
          if (validLines.length <= 2 && firstBbox && canvasWidth > 0) {
            const boxWidth = firstBbox.x1 - firstBbox.x0;
            const boxCenter = (firstBbox.x0 + firstBbox.x1) / 2;
            const avgHeight =
              validLines.reduce((s, l) => s + (l.bbox ? l.bbox.y1 - l.bbox.y0 : medianLineHeight), 0) /
              validLines.length;

            if (boxWidth < canvasWidth * 0.72 && Math.abs(boxCenter - canvasWidth / 2) < canvasWidth * 0.08) {
              alignment = "center";
            }

            if (medianLineHeight > 0 && combined.length <= 140) {
              if (avgHeight >= medianLineHeight * 1.48) heading = 1;
              else if (avgHeight >= medianLineHeight * 1.24) heading = 2;
            }
          }

          paragraphs.push({
            heading,
            alignment,
            text: combined,
            bold: Boolean(heading),
            italics: false,
          });
        }
      }
    }

    // Fallback to plain data.text if blocks weren't populated
    if (paragraphs.length === 0 && data && data.text) {
      const plainBlocks = data.text
        .replace(/\r\n/g, "\n")
        .split(/\n{2,}/)
        .map((b) => b.replace(/\n/g, " ").replace(/\s+/g, " ").trim())
        .filter(Boolean);

      for (const txt of plainBlocks) {
        paragraphs.push({
          heading: null,
          alignment: "left",
          text: txt,
          bold: false,
          italics: false,
        });
      }
    }

    const rawText = paragraphs.map((p) => p.text).join("\n\n");
    return { paragraphs, rawText };
  }

  /**
   * Main conversion pipeline: iterates through selected PDF pages, decides digital vs OCR,
   * reports granular progress, and streams each completed page to the UI.
   */
  async function convertPdfPages(pdfDoc, options, callbacks) {
    const pageNumbers = parsePageRange(options.pageRange, pdfDoc.numPages);
    const total = pageNumbers.length;
    const mode = options.mode || "auto"; // 'auto' | 'ocr' | 'text'
    const langString = (options.languages && options.languages.length > 0 ? options.languages : ["vie", "eng"]).join("+");
    const ocrScale = Number(options.ocrScale) || 2.7;
    const preprocess = options.preprocess !== false;
    const includeImage = Boolean(options.includeImage);

    const results = [];
    let currentOcrLogger = null;

    const notify = (pct, status, sub = "") => {
      if (callbacks && typeof callbacks.onProgress === "function") {
        callbacks.onProgress(Math.min(100, Math.max(0, Math.round(pct))), status, sub);
      }
    };

    const checkCancelled = () => {
      if (options.signal && options.signal.aborted) {
        throw new Error("CANCELLED");
      }
    };

    for (let idx = 0; idx < total; idx++) {
      checkCancelled();

      const pageNumber = pageNumbers[idx];
      const basePct = (idx / total) * 100;
      const slicePct = 100 / total;

      notify(
        basePct + slicePct * 0.05,
        `Đang đọc trang ${pageNumber} (${idx + 1}/${total})...`,
        "Phân tích cấu trúc PDF và tạo hình thu nhỏ"
      );

      const page = await pdfDoc.getPage(pageNumber);
      checkCancelled();

      // Generate small thumbnail for the preview UI
      const thumbRender = await renderPageToCanvas(page, 0.45);
      const previewDataUrl = thumbRender.canvas.toDataURL("image/jpeg", 0.72);

      // Optional higher-res image for embedding inside the Word file
      let imageBytes = null;
      let imageWidth = 0;
      let imageHeight = 0;
      if (includeImage) {
        const refRender = await renderPageToCanvas(page, 1.35);
        imageBytes = await canvasToJpegBytes(refRender.canvas, 0.82);
        imageWidth = refRender.canvas.width;
        imageHeight = refRender.canvas.height;
      }

      let useOcr = mode === "ocr";
      let digitalResult = null;

      if (mode !== "ocr") {
        digitalResult = await extractDigitalText(page);
        if (mode === "auto" && !digitalResult.hasQualityDigitalText) {
          useOcr = true;
        }
      }

      let pageResult;

      if (!useOcr && digitalResult) {
        pageResult = {
          pageNumber,
          method: "text",
          confidence: null,
          paragraphs: digitalResult.paragraphs,
          rawText: digitalResult.rawText,
          editedText: digitalResult.rawText,
          isEdited: false,
          previewDataUrl,
          imageBytes,
          imageWidth,
          imageHeight,
        };
      } else {
        notify(
          basePct + slicePct * 0.18,
          `Trang ${pageNumber} (${idx + 1}/${total}): Đang chuẩn bị OCR...`,
          `Ngôn ngữ: ${langString.replace(/\+/g, ", ")}`
        );

        const highResRender = await renderPageToCanvas(page, ocrScale);
        checkCancelled();

        const ocrCanvas = preprocess ? preprocessCanvasForOCR(highResRender.canvas) : highResRender.canvas;

        currentOcrLogger = (m) => {
          if (!m || !m.status) return;
          const p = typeof m.progress === "number" ? m.progress : 0;
          if (m.status === "loading tesseract core" || m.status === "initializing tesseract") {
            notify(
              basePct + slicePct * 0.25,
              `Trang ${pageNumber} (${idx + 1}/${total}): Khởi tạo bộ máy OCR...`,
              "Lần đầu chạy sẽ tải WebAssembly OCR vào bộ nhớ đệm trình duyệt"
            );
          } else if (m.status === "loading language traineddata") {
            notify(
              basePct + slicePct * (0.25 + p * 0.2),
              `Đang tải gói ngôn ngữ OCR (${langString})... ${Math.round(p * 100)}%`,
              "Dữ liệu sẽ được cache lại cho các lần chuyển đổi tiếp theo"
            );
          } else if (m.status === "recognizing text") {
            notify(
              basePct + slicePct * (0.45 + p * 0.52),
              `Đang OCR trang ${pageNumber} (${idx + 1}/${total})... ${Math.round(p * 100)}%`,
              `Đang nhận diện ký tự (${langString.replace(/\+/g, " + ")})`
            );
          }
        };

        const worker = await getOcrWorker(langString, (msg) => {
          if (currentOcrLogger) currentOcrLogger(msg);
        });
        checkCancelled();

        const { data } = await worker.recognize(ocrCanvas, {}, { blocks: true });
        checkCancelled();

        const parsed = parseOcrDataToParagraphs(data, ocrCanvas.width);
        const confidence = typeof data.confidence === "number" ? Math.round(data.confidence) : null;

        pageResult = {
          pageNumber,
          method: "ocr",
          confidence,
          paragraphs: parsed.paragraphs,
          rawText: parsed.rawText,
          editedText: parsed.rawText,
          isEdited: false,
          previewDataUrl,
          imageBytes,
          imageWidth,
          imageHeight,
        };
      }

      results.push(pageResult);

      if (callbacks && typeof callbacks.onPageComplete === "function") {
        callbacks.onPageComplete(pageResult, idx + 1, total);
      }

      notify(
        ((idx + 1) / total) * 100,
        `Hoàn tất trang ${pageNumber} (${idx + 1}/${total})`,
        pageResult.method === "ocr" ? "Đã nhận diện bằng OCR" : "Đã trích xuất văn bản gốc"
      );
    }

    return results;
  }

  global.PdfConverter = {
    loadPdfDocument,
    parsePageRange,
    convertPdfPages,
    terminateOcrWorker,
  };
})(window);
