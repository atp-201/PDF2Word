/**
 * converter.js
 * Core 100% browser-based PDF analysis, digital text layout extraction (PDF.js),
 * broken embedded OCR layer detection, red-stamp removal, automatic scan deskewing,
 * robust table grid detection, and multi-language cell-by-cell / full-page OCR (Tesseract.js v5).
 */

(function (global) {
  "use strict";

  const PDFJS_VERSION = "3.11.174";
  const PDFJS_CDN_BASE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}`;
  const PDFJS_WORKER_URL = `${PDFJS_CDN_BASE}/build/pdf.worker.min.js`;

  let workerConfigured = false;
  let workerConfigPromise = null;
  let cachedOcrWorker = null;
  let cachedOcrLangs = "";

  async function ensurePdfJsConfigured() {
    if (workerConfigured) return;
    if (workerConfigPromise) return workerConfigPromise;

    workerConfigPromise = (async () => {
      const pdfjsLib = global.pdfjsLib;
      if (!pdfjsLib) {
        throw new Error("Thư viện PDF.js chưa tải xong. Vui lòng kiểm tra kết nối mạng và tải lại trang.");
      }

      // Fetch the worker JS through the Service Worker cache and wrap as a self-contained Blob
      // so PDF.js works 100% offline without cross-origin or uncached importScripts calls.
      try {
        const resp = await fetch(PDFJS_WORKER_URL, { mode: "cors" });
        if (resp && resp.ok) {
          const workerCode = await resp.text();
          const workerBlob = new Blob([workerCode], { type: "application/javascript" });
          pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(workerBlob);
          workerConfigured = true;
          return;
        }
      } catch (_) {}

      try {
        const fallbackBlob = new Blob([`importScripts("${PDFJS_WORKER_URL}");`], {
          type: "application/javascript",
        });
        pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(fallbackBlob);
      } catch (_) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
      }

      workerConfigured = true;
    })();

    return workerConfigPromise;
  }

  async function loadPdfDocument(arrayBuffer) {
    await ensurePdfJsConfigured();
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
        for (let p = start; p <= end; p++) pages.add(p);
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
   * Preprocess scanned page image for high-accuracy Vietnamese & multilingual OCR:
   * 1. Red Stamp Removal: removes red/pink official stamps (R clearly > G & B)
   *    while preserving black text and blue pen handwriting.
   * 2. Grayscale conversion + gentle percentile contrast stretch (preserves fine Vietnamese diacritics).
   */
  function preprocessCanvasForOCR(sourceCanvas, options = {}) {
    const removeRedStamp = options.removeRedStamp !== false;
    const enhanceContrast = options.enhanceContrast !== false;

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

    for (let i = 0; i < len; i += 4) {
      let r = data[i];
      let g = data[i + 1];
      let b = data[i + 2];

      if (removeRedStamp) {
        const rg = r - g;
        const rb = r - b;
        if (r > 95 && rg > 24 && rb > 20 && (r > 130 || (rg > 32 && rb > 28))) {
          r = 255;
          g = 255;
          b = 255;
        }
      }

      if (enhanceContrast) {
        const gray = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
        data[i] = gray;
        data[i + 1] = gray;
        data[i + 2] = gray;
        histogram[gray]++;
      } else {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
      }
    }

    if (enhanceContrast) {
      const lowTarget = Math.floor(pixelCount * 0.012);
      const highTarget = Math.floor(pixelCount * 0.96);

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
          if (val > 238) val = 255;
          else if (val < 0) val = 0;
          const clamped = Math.round(val);
          data[i] = clamped;
          data[i + 1] = clamped;
          data[i + 2] = clamped;
        }
      }

      // Gentle 3x3 unsharp sharpening (strength 0.35) clarifies fine Vietnamese diacritics
      const W = out.width;
      const H = out.height;
      const grayCopy = new Uint8Array(W * H);
      for (let p = 0, i = 0; i < len; p++, i += 4) grayCopy[p] = data[i];

      for (let y = 1; y < H - 1; y++) {
        const rowOff = y * W;
        for (let x = 1; x < W - 1; x++) {
          const p = rowOff + x;
          const center = grayCopy[p];
          if (center >= 245) continue; // skip pure white background for speed
          const blur =
            (grayCopy[p - W - 1] +
              grayCopy[p - W] * 2 +
              grayCopy[p - W + 1] +
              grayCopy[p - 1] * 2 +
              center * 4 +
              grayCopy[p + 1] * 2 +
              grayCopy[p + W - 1] +
              grayCopy[p + W] * 2 +
              grayCopy[p + W + 1]) >>
            4;
          const sharp = Math.max(0, Math.min(255, Math.round(center + (center - blur) * 0.4)));
          const i = p * 4;
          data[i] = sharp;
          data[i + 1] = sharp;
          data[i + 2] = sharp;
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);
    return out;
  }

  /**
   * Automatically detect and correct small scan tilt (-3.5° to +3.5°)
   * using fast horizontal projection profile variance on a downscaled copy.
   * Straightening skewed scans dramatically improves both table column detection and OCR accuracy.
   */
  function deskewCanvas(sourceCanvas) {
    const W = sourceCanvas.width;
    const H = sourceCanvas.height;
    if (W < 300 || H < 300) return { canvas: sourceCanvas, angleDeg: 0 };

    // Downscale to ~680px max dimension for fast projection scoring (~20ms)
    const maxDim = 680;
    const scale = Math.min(1, maxDim / Math.max(W, H));
    const sw = Math.max(1, Math.round(W * scale));
    const sh = Math.max(1, Math.round(H * scale));

    const small = document.createElement("canvas");
    small.width = sw;
    small.height = sh;
    const sctx = small.getContext("2d", { willReadFrequently: true });
    sctx.drawImage(sourceCanvas, 0, 0, sw, sh);

    const imgData = sctx.getImageData(0, 0, sw, sh).data;
    const ptsX = [];
    const ptsY = [];
    const cx = sw / 2;
    const cy = sh / 2;
    const marginX = Math.floor(sw * 0.03);
    const marginY = Math.floor(sh * 0.03);

    // Collect dark ink points (step 2px for speed)
    for (let y = marginY; y < sh - marginY; y += 2) {
      const rowOff = y * sw * 4;
      for (let x = marginX; x < sw - marginX; x += 2) {
        const idx = rowOff + x * 4;
        if (imgData[idx] + imgData[idx + 1] + imgData[idx + 2] < 570) {
          ptsX.push(x - cx);
          ptsY.push(y - cy);
        }
      }
    }

    if (ptsX.length < 150) {
      return { canvas: sourceCanvas, angleDeg: 0 };
    }

    const histSize = sh + Math.ceil(sw * 0.15) * 2 + 10;
    const histOffset = Math.floor(histSize / 2);
    const hist = new Uint32Array(histSize);

    function scoreAngleDeg(deg) {
      hist.fill(0);
      const rad = (deg * Math.PI) / 180;
      const cosA = Math.cos(rad);
      const sinA = Math.sin(rad);

      for (let i = 0; i < ptsX.length; i++) {
        // Projection y' = y*cos(theta) - x*sin(theta) matches ctx.rotate(-theta)
        const py = Math.round(ptsY[i] * cosA - ptsX[i] * sinA) + histOffset;
        if (py >= 0 && py < histSize) {
          hist[py]++;
        }
      }

      let score = 0;
      for (let i = 0; i < histSize; i++) {
        const v = hist[i];
        if (v > 0) score += v * v;
      }
      return score;
    }

    // 1. Coarse search: -3.2° to +3.2° step 0.4°
    let bestAngle = 0;
    let bestScore = scoreAngleDeg(0);

    for (let a = -3.2; a <= 3.21; a += 0.4) {
      const s = scoreAngleDeg(a);
      if (s > bestScore) {
        bestScore = s;
        bestAngle = a;
      }
    }

    // 2. Fine search: around bestAngle ±0.5° step 0.1°
    const coarseBest = bestAngle;
    for (let a = coarseBest - 0.5; a <= coarseBest + 0.51; a += 0.1) {
      const s = scoreAngleDeg(a);
      if (s > bestScore) {
        bestScore = s;
        bestAngle = a;
      }
    }

    bestAngle = Math.round(bestAngle * 10) / 10;
    const zeroScore = scoreAngleDeg(0);

    // Only rotate if the tilt is meaningful (>= 0.2°) and clearly improves alignment (>= 2% gain)
    if (Math.abs(bestAngle) < 0.2 || bestScore < zeroScore * 1.02) {
      return { canvas: sourceCanvas, angleDeg: 0 };
    }

    const rotated = document.createElement("canvas");
    rotated.width = W;
    rotated.height = H;
    const rctx = rotated.getContext("2d", { willReadFrequently: true });
    rctx.fillStyle = "#ffffff";
    rctx.fillRect(0, 0, W, H);
    rctx.imageSmoothingEnabled = true;
    rctx.imageSmoothingQuality = "high";
    rctx.translate(W / 2, H / 2);
    rctx.rotate((-bestAngle * Math.PI) / 180);
    rctx.drawImage(sourceCanvas, -W / 2, -H / 2);

    return { canvas: rotated, angleDeg: bestAngle };
  }

  /**
   * Crop a rectangular region, optionally scrub residual edge border lines,
   * optionally upscale slightly for tiny table text, and add generous white padding.
   */
  function cropCanvasWithPadding(sourceCanvas, x, y, w, h, padding = 20, upscale = 1.0, scrubEdges = false) {
    const sx = Math.max(0, Math.floor(x));
    const sy = Math.max(0, Math.floor(y));
    const sw = Math.min(sourceCanvas.width - sx, Math.max(1, Math.floor(w)));
    const sh = Math.min(sourceCanvas.height - sy, Math.max(1, Math.floor(h)));

    // First extract exact crop so we can scrub residual grid lines on the outer rim
    const raw = document.createElement("canvas");
    raw.width = sw;
    raw.height = sh;
    const rawCtx = raw.getContext("2d", { willReadFrequently: true });
    rawCtx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

    if (scrubEdges && sw > 12 && sh > 12) {
      const img = rawCtx.getImageData(0, 0, sw, sh);
      const d = img.data;
      // Top/bottom: tight 3px rim & 72% threshold so text descenders (q/y/g/p) are never clipped
      const rimY = 3;
      for (const yy of [...Array(rimY).keys(), ...Array(rimY).keys().map((k) => sh - 1 - k)]) {
        let darkCount = 0;
        for (let xx = 0; xx < sw; xx++) {
          const i = (yy * sw + xx) * 4;
          if (d[i] < 195) darkCount++;
        }
        if (darkCount > sw * 0.72) {
          for (let xx = 0; xx < sw; xx++) {
            const i = (yy * sw + xx) * 4;
            d[i] = d[i + 1] = d[i + 2] = 255;
          }
        }
      }

      // Left/right: 5px rim & 50% threshold to cleanly remove any vertical border residue
      const rimX = 5;
      for (const xx of [...Array(rimX).keys(), ...Array(rimX).keys().map((k) => sw - 1 - k)]) {
        let darkCount = 0;
        for (let yy = 0; yy < sh; yy++) {
          const i = (yy * sw + xx) * 4;
          if (d[i] < 195) darkCount++;
        }
        if (darkCount > sh * 0.5) {
          for (let yy = 0; yy < sh; yy++) {
            const i = (yy * sw + xx) * 4;
            d[i] = d[i + 1] = d[i + 2] = 255;
          }
        }
      }

      rawCtx.putImageData(img, 0, 0);
    }

    const dw = Math.max(1, Math.round(sw * upscale));
    const dh = Math.max(1, Math.round(sh * upscale));
    const canvas = document.createElement("canvas");
    canvas.width = dw + padding * 2;
    canvas.height = dh + padding * 2;

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(raw, 0, 0, sw, sh, padding, padding, dw, dh);
    return canvas;
  }

  function trimCanvasToInk(sourceCanvas, padding = 26, upscale = 1.6) {
    const W = sourceCanvas.width;
    const H = sourceCanvas.height;
    const ctx = sourceCanvas.getContext("2d", { willReadFrequently: true });
    const data = ctx.getImageData(0, 0, W, H).data;

    let minX = W;
    let minY = H;
    let maxX = -1;
    let maxY = -1;

    for (let y = 0; y < H; y++) {
      const rowOff = y * W * 4;
      for (let x = 0; x < W; x++) {
        const i = rowOff + x * 4;
        if (data[i] < 195) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX < minX || maxY < minY) return sourceCanvas;

    const iw = maxX - minX + 1;
    const ih = maxY - minY + 1;
    const dw = Math.max(1, Math.round(iw * upscale));
    const dh = Math.max(1, Math.round(ih * upscale));

    const out = document.createElement("canvas");
    out.width = dw + padding * 2;
    out.height = dh + padding * 2;
    const octx = out.getContext("2d", { willReadFrequently: true });
    octx.fillStyle = "#ffffff";
    octx.fillRect(0, 0, out.width, out.height);
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = "high";
    octx.drawImage(sourceCanvas, minX, minY, iw, ih, padding, padding, dw, dh);
    return out;
  }

  function hasSignificantInk(canvas, threshold = 190, minDarkPixels = 14) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 8) {
      if (data[i] < threshold && data[i + 1] < threshold && data[i + 2] < threshold) {
        count++;
        if (count >= minDarkPixels) return true;
      }
    }
    return false;
  }

  /**
   * Detect ruled table grid lines on a deskewed page canvas.
   * Uses long-run morphological line detection so even thin/faint gray inner column dividers
   * are detected reliably without ever confusing normal text columns for vertical borders.
   */
  function detectTableGrid(canvas) {
    const W = canvas.width;
    const H = canvas.height;
    if (W < 300 || H < 300) return null;

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const data = ctx.getImageData(0, 0, W, H).data;

    // Soft threshold (avg < 205) so thin anti-aliased gray scanned grid lines remain connected
    const dark = new Uint8Array(W * H);
    for (let p = 0, i = 0; i < data.length; p++, i += 4) {
      dark[p] = data[i] + data[i + 1] + data[i + 2] < 615 ? 1 : 0;
    }

    // 1. Find long horizontal grid lines
    const minHRun = Math.floor(W * 0.45);
    const hCandidates = [];
    const marginX = Math.floor(W * 0.015);
    const marginY = Math.floor(H * 0.015);

    for (let y = marginY; y < H - marginY; y++) {
      const rowOffset = y * W;
      let runStart = -1;
      let gap = 0;
      let bestStart = 0;
      let bestEnd = 0;

      for (let x = marginX; x < W - marginX; x++) {
        // 5px vertical tolerance band catches tiny residual page curvature
        const isDark =
          dark[rowOffset + x] ||
          (y > 0 && dark[rowOffset - W + x]) ||
          (y + 1 < H && dark[rowOffset + W + x]) ||
          (y > 1 && dark[rowOffset - 2 * W + x]) ||
          (y + 2 < H && dark[rowOffset + 2 * W + x]);

        if (isDark) {
          if (runStart === -1) runStart = x;
          gap = 0;
        } else if (runStart !== -1) {
          gap++;
          if (gap > 8) {
            const end = x - gap;
            if (end - runStart > bestEnd - bestStart) {
              bestStart = runStart;
              bestEnd = end;
            }
            runStart = -1;
            gap = 0;
          }
        }
      }
      if (runStart !== -1) {
        const end = W - marginX - 1 - gap;
        if (end - runStart > bestEnd - bestStart) {
          bestStart = runStart;
          bestEnd = end;
        }
      }

      if (bestEnd - bestStart >= minHRun) {
        hCandidates.push({ y, x0: bestStart, x1: bestEnd, len: bestEnd - bestStart });
      }
    }

    if (hCandidates.length < 3) return null;

    // Group adjacent y rows into distinct horizontal lines
    const hLines = [];
    for (const c of hCandidates) {
      const prev = hLines[hLines.length - 1];
      if (prev && c.y - prev.yMax <= 10) {
        prev.yMax = c.y;
        prev.ySum += c.y;
        prev.count++;
        prev.x0 = Math.min(prev.x0, c.x0);
        prev.x1 = Math.max(prev.x1, c.x1);
      } else {
        hLines.push({ yMin: c.y, yMax: c.y, ySum: c.y, count: 1, x0: c.x0, x1: c.x1 });
      }
    }

    const mergedHLines = hLines
      .map((l) => ({
        y: Math.round(l.ySum / l.count),
        x0: l.x0,
        x1: l.x1,
        len: l.x1 - l.x0,
      }))
      .filter((l) => l.len >= minHRun);

    if (mergedHLines.length < 3) return null;

    const tableX0 = Math.round(median(mergedHLines.map((l) => l.x0)));
    const tableX1 = Math.round(median(mergedHLines.map((l) => l.x1)));
    const tableW = tableX1 - tableX0;
    if (tableW < W * 0.45) return null;

    const tableHLines = mergedHLines.filter(
      (l) => Math.abs(l.x0 - tableX0) < tableW * 0.12 && Math.abs(l.x1 - tableX1) < tableW * 0.12
    );
    if (tableHLines.length < 3) return null;

    const tableY0 = tableHLines[0].y;
    const tableY1 = tableHLines[tableHLines.length - 1].y;
    const tableH = tableY1 - tableY0;
    if (tableH < H * 0.16) return null;

    // 2. Find vertical column dividers using long-run vertical continuity
    //    (Normal text characters have vertical runs < 30px, while real column borders have runs >= 50px..tableH)
    const minSegmentLen = Math.max(48, Math.floor(tableH * 0.1));
    const vCandidates = [];
    const searchX0 = Math.max(2, tableX0 - 14);
    const searchX1 = Math.min(W - 3, tableX1 + 14);

    for (let x = searchX0; x <= searchX1; x++) {
      let curRun = 0;
      let gap = 0;
      let longestRun = 0;
      let longRunSum = 0;

      for (let y = tableY0; y <= tableY1; y++) {
        const rowOffset = y * W;
        // 7px horizontal tolerance band handles faint thin lines + slight remaining scan bow
        const isDark =
          dark[rowOffset + x] ||
          dark[rowOffset + x - 1] ||
          dark[rowOffset + x + 1] ||
          dark[rowOffset + x - 2] ||
          dark[rowOffset + x + 2] ||
          (x >= 3 && dark[rowOffset + x - 3]) ||
          (x + 3 < W && dark[rowOffset + x + 3]);

        if (isDark) {
          curRun++;
          gap = 0;
        } else if (curRun > 0) {
          gap++;
          if (gap > 8) {
            const actualLen = curRun;
            if (actualLen > longestRun) longestRun = actualLen;
            if (actualLen >= minSegmentLen) longRunSum += actualLen;
            curRun = 0;
            gap = 0;
          }
        }
      }
      if (curRun > 0) {
        if (curRun > longestRun) longestRun = curRun;
        if (curRun >= minSegmentLen) longRunSum += curRun;
      }

      if (longRunSum >= tableH * 0.5 || longestRun >= tableH * 0.42) {
        vCandidates.push({ x, score: longRunSum + longestRun });
      }
    }

    if (vCandidates.length < 3) return null;

    // Merge adjacent x positions into distinct vertical column dividers (pick peak x in each cluster)
    const vGroups = [];
    for (const c of vCandidates) {
      const prev = vGroups[vGroups.length - 1];
      if (prev && c.x - prev.xMax <= 14) {
        prev.xMax = c.x;
        if (c.score > prev.bestScore) {
          prev.bestScore = c.score;
          prev.bestX = c.x;
        }
      } else {
        vGroups.push({ xMin: c.x, xMax: c.x, bestX: c.x, bestScore: c.score });
      }
    }

    let colXs = vGroups.map((g) => g.bestX);

    if (Math.abs(colXs[0] - tableX0) > 25) colXs.unshift(tableX0);
    if (Math.abs(colXs[colXs.length - 1] - tableX1) > 25) colXs.push(tableX1);

    // Filter out tiny spurious columns (< 26px wide)
    const cleanCols = [colXs[0]];
    for (let i = 1; i < colXs.length; i++) {
      if (colXs[i] - cleanCols[cleanCols.length - 1] >= 26) {
        cleanCols.push(colXs[i]);
      }
    }

    // Filter out tiny spurious rows (< 24px tall)
    const rawRows = tableHLines.map((l) => l.y);
    const cleanRows = [rawRows[0]];
    for (let i = 1; i < rawRows.length; i++) {
      if (rawRows[i] - cleanRows[cleanRows.length - 1] >= 24) {
        cleanRows.push(rawRows[i]);
      }
    }

    if (cleanCols.length < 3 || cleanRows.length < 3) return null;

    return {
      tableX0: cleanCols[0],
      tableX1: cleanCols[cleanCols.length - 1],
      tableY0: cleanRows[0],
      tableY1: cleanRows[cleanRows.length - 1],
      colXs: cleanCols,
      rowYs: cleanRows,
    };
  }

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
   * Detect whether extracted digital text is genuinely clean vs a broken/garbled
   * embedded OCR layer (common in Vietnamese PDFs scanned with English-only OCR).
   */
  function assessDigitalTextQuality(fullText, selectedLanguages = []) {
    const nonSpace = (fullText || "").replace(/\s+/g, "");
    if (nonSpace.length < 25) {
      return { isClean: false, reason: "Trang không có văn bản gốc (PDF scan)" };
    }

    const replacementCount = (nonSpace.match(/\uFFFD/g) || []).length;
    if (replacementCount / nonSpace.length >= 0.05) {
      return { isClean: false, reason: "Phát hiện lỗi mã hóa font chữ" };
    }

    const words = fullText.trim().split(/\s+/).filter(Boolean);
    if (words.length < 5) {
      return { isClean: false, reason: "Quá ít văn bản gốc" };
    }

    const expectsVietnamese = selectedLanguages.includes("vie");
    const expectsGermanOrFrench =
      selectedLanguages.includes("deu") ||
      selectedLanguages.includes("fra") ||
      selectedLanguages.includes("spa");

    if (expectsVietnamese && !expectsGermanOrFrench) {
      const foreignMarks = (fullText.match(/[üäöçñïëÿåøÜÄÖÇÑÏËß£¥§¦¬]/g) || []).length;
      if (foreignMarks >= 2 && foreignMarks / words.length >= 0.012) {
        return { isClean: false, reason: "Phát hiện lớp OCR cũ bị lỗi dấu tiếng Việt" };
      }
    }

    let suspiciousWords = 0;
    for (const rawWord of words) {
      const w = rawWord.replace(/^[("'«„\-–—]+|[.,;:!?)}"'»]+$/g, "");
      if (w.length < 2) continue;

      if (/[/\\@]|^[0-9]+[%.,:/-][0-9A-Za-zÀ-ỹ/-]*$|^[A-Z0-9-]+$/.test(w)) continue;
      if (/^\d+(?:[.,]\d+)?(?:cm|mm|dm|km|m|kg|g|mg|ml|l|pt|px|em|rem|kb|mb|gb|tb|hz|ghz|v|w|kw|h|s|ms)$/i.test(w)) continue;
      if (/\.(vn|com|org|net|gov|edu)\b/i.test(w)) continue;

      const hasMidDigitOrSymbol =
        /[a-zà-ỹ][0-9%&$#*][a-zà-ỹ]/i.test(w) ||
        /^[0-9][a-zà-ỹ]{2,}$/.test(w) ||
        /[a-zà-ỹ][&%$#]$/.test(w);

      const hasBrokenInnerCaps = /^[a-zà-ỹ]{1,4}[IOUC][a-zà-ỹ]{1,4}$/.test(w);

      if (hasMidDigitOrSymbol || hasBrokenInnerCaps) {
        suspiciousWords++;
      }
    }

    if (suspiciousWords >= 3 && suspiciousWords / words.length >= 0.035) {
      return { isClean: false, reason: "Phát hiện lớp OCR ẩn bị lỗi ký tự" };
    }

    return { isClean: true, reason: "" };
  }

  async function extractDigitalText(page, selectedLanguages) {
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
      const y = tx[5];
      const width = item.width || 0;

      const styleInfo = styles[item.fontName] || {};
      const fontDesc = `${item.fontName || ""} ${styleInfo.fontFamily || ""}`.toLowerCase();
      const bold = /bold|black|heavy|demi|semibold|medi/.test(fontDesc);
      const italics = /italic|oblique/.test(fontDesc);

      rawItems.push({ str: item.str, x, y, width, fontSize, bold, italics });
    }

    if (rawItems.length === 0) {
      return {
        hasQualityDigitalText: false,
        qualityReason: "Trang ảnh scan (không có văn bản gốc)",
        paragraphs: [],
        rawText: "",
      };
    }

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
        lines.push({ y: item.y, avgFontSize: item.fontSize, items: [item] });
      } else {
        targetLine.items.push(item);
        targetLine.avgFontSize =
          targetLine.items.reduce((s, it) => s + it.fontSize, 0) / targetLine.items.length;
      }
    }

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
          runs.push({ text: piece, bold: it.bold, italics: it.italics, sizePt: it.fontSize });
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
      if (lineWidth < pageWidth * 0.65 && centerOffset < pageWidth * 0.045 && minX > pageWidth * 0.2) {
        alignment = "center";
      } else if (lineWidth < pageWidth * 0.5 && minX > pageWidth * 0.5) {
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
        (current.lastWidth < pageWidth * 0.62 && /[\.\!\?\:\;»”"]$/.test(current.text));

      if (shouldStartNew) {
        current = {
          heading,
          alignment: line.alignment,
          fontSize: line.fontSize,
          topY: line.y,
          lastY: line.y,
          lastWidth: line.lineWidth,
          text: line.text,
          runs: line.runs.map((r) => ({ ...r })),
        };
        paragraphs.push(current);
      } else {
        const endsWithHyphen = /[\-‐]$/.test(current.text) && !/\s-$/.test(current.text);
        if (endsWithHyphen) {
          current.text = current.text.slice(0, -1) + line.text;
          const lastRun = current.runs[current.runs.length - 1];
          if (lastRun) lastRun.text = lastRun.text.replace(/[\-‐]$/, "");
        } else {
          current.text += " " + line.text;
          current.runs.push({ text: " ", bold: false, italics: false, sizePt: line.fontSize });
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
    const quality = assessDigitalTextQuality(rawText, selectedLanguages);

    return {
      hasQualityDigitalText: quality.isClean,
      qualityReason: quality.reason,
      paragraphs,
      rawText,
    };
  }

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
        if (typeof onLogger === "function") onLogger(msg);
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

  function cleanCellOcrText(raw) {
    if (!raw) return "";
    const lines = raw
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter(Boolean);

    if (lines.length === 0) return "";

    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (i === 0) {
        out.push(line);
      } else if (looksLikeListStart(line) || /^[-–—•▪]/.test(line)) {
        out.push(line);
      } else {
        const prev = out[out.length - 1];
        if (/[\-‐]$/.test(prev) && !/\s-$/.test(prev)) {
          out[out.length - 1] = prev.slice(0, -1) + line;
        } else {
          out[out.length - 1] = prev + " " + line;
        }
      }
    }

    return out.join("\n").trim();
  }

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

          const groups = [];
          for (const vl of validLines) {
            if (groups.length === 0 || looksLikeListStart(vl.text)) {
              groups.push([vl]);
            } else {
              groups[groups.length - 1].push(vl);
            }
          }

          for (const grp of groups) {
            let combined = "";
            for (let i = 0; i < grp.length; i++) {
              const lineText = grp[i].text;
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

            let alignment = "left";
            let heading = null;
            const firstBbox = grp[0].bbox;

            if (grp.length <= 2 && firstBbox && canvasWidth > 0) {
              const boxWidth = firstBbox.x1 - firstBbox.x0;
              const boxCenter = (firstBbox.x0 + firstBbox.x1) / 2;
              const avgHeight =
                grp.reduce((s, l) => s + (l.bbox ? l.bbox.y1 - l.bbox.y0 : medianLineHeight), 0) /
                grp.length;

              if (
                boxWidth < canvasWidth * 0.65 &&
                firstBbox.x0 > canvasWidth * 0.2 &&
                Math.abs(boxCenter - canvasWidth / 2) < canvasWidth * 0.05
              ) {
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
    }

    if (paragraphs.length === 0 && data && data.text) {
      const plainBlocks = data.text
        .replace(/\r\n/g, "\n")
        .split(/\n{2,}/)
        .map((b) => b.replace(/\n/g, " ").replace(/\s+/g, " ").trim())
        .filter(Boolean);

      for (const txt of plainBlocks) {
        paragraphs.push({ heading: null, alignment: "left", text: txt, bold: false, italics: false });
      }
    }

    const rawText = paragraphs.map((p) => p.text).join("\n\n");
    return { paragraphs, rawText };
  }

  function postProcessText(text, applyViFix, isTableCell = false) {
    if (!text) return "";
    if (applyViFix && global.ViPostProcess && typeof global.ViPostProcess.cleanVietnameseText === "function") {
      return global.ViPostProcess.cleanVietnameseText(text, isTableCell);
    }
    if (isTableCell) {
      return String(text)
        .replace(/^\s*[\|\\]+\s*/gm, "")
        .replace(/\s*[\|\\]+\s*$/gm, "")
        .trim();
    }
    return String(text).trim();
  }

  /**
   * Collect words that need human proofreading from BOTH:
   * 1. Tesseract word-level low confidence (< 74%)
   * 2. Vietnamese OCR anomaly rules (stray symbols, glued words, broken glyphs)
   */
  function collectReviewWarnings(data, cleanedText, expectVietnamese, meta) {
    const warnings = [];
    const seen = new Set();

    // 1. Heuristic suspicious words on the final post-processed text
    if (global.ViPostProcess && typeof global.ViPostProcess.findSuspiciousWords === "function") {
      const suspicious = global.ViPostProcess.findSuspiciousWords(cleanedText, expectVietnamese);
      for (const item of suspicious) {
        const key = item.word.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          warnings.push({
            ...meta,
            word: item.word,
            reason: item.reason,
            confidence: null,
            resolved: false,
          });
        }
      }
    }

    // 2. Tesseract word-level low confidence (< 74%)
    if (data && Array.isArray(data.blocks)) {
      const cleanedLower = (cleanedText || "").toLowerCase();
      for (const block of data.blocks) {
        for (const para of block.paragraphs || []) {
          for (const line of para.lines || []) {
            for (const w of line.words || []) {
              const rawWord = String(w.text || "").replace(/^[("'«„\-–—•▪*]+|[.,;:!?)}"'»]+$/g, "").trim();
              if (!rawWord) continue;
              const conf = typeof w.confidence === "number" ? Math.round(w.confidence) : 100;
              const threshold = rawWord.length === 1 ? 60 : 74;
              if (conf >= threshold) continue;
              // Skip if our post-processor already fixed/removed this exact token
              if (!cleanedLower.includes(rawWord.toLowerCase())) continue;

              const key = rawWord.toLowerCase();
              if (!seen.has(key)) {
                seen.add(key);
                warnings.push({
                  ...meta,
                  word: rawWord,
                  reason: `Độ tin cậy thấp (${conf}%)`,
                  confidence: conf,
                  resolved: false,
                });
              }
            }
          }
        }
      }
    }

    return warnings;
  }

  /**
   * OCR a page containing a detected bordered table:
   * - Header region above table -> structured paragraphs
   * - Each table cell (r, c) -> descender-safe crop + rim scrub + smart STT digits mode + PSM 6 OCR
   * - Footer region below table -> structured paragraphs
   */
  async function ocrPageWithTable(worker, ocrCanvas, grid, applyViFix, expectVietnamese, onCellProgress, checkCancelled) {
    const W = ocrCanvas.width;
    const H = ocrCanvas.height;

    const headerParagraphs = [];
    const footerParagraphs = [];
    const confidences = [];
    const reviewWarnings = [];

    // 1. Header above table
    if (grid.tableY0 > 35) {
      const headerCrop = cropCanvasWithPadding(ocrCanvas, 0, 0, W, Math.max(1, grid.tableY0 - 4), 18, 1.0, true);
      if (hasSignificantInk(headerCrop, 190, 30)) {
        await worker.setParameters({ tessedit_pageseg_mode: "3", tessedit_char_whitelist: "" });
        const { data } = await worker.recognize(headerCrop, {}, { blocks: true });
        checkCancelled();
        const parsed = parseOcrDataToParagraphs(data, headerCrop.width);
        parsed.paragraphs.forEach((p) => {
          p.text = postProcessText(p.text, applyViFix, false);
        });
        const cleanHeader = parsed.paragraphs.filter((p) => p.text);
        headerParagraphs.push(...cleanHeader);
        const headerPlain = cleanHeader.map((p) => p.text).join("\n");
        reviewWarnings.push(
          ...collectReviewWarnings(data, headerPlain, expectVietnamese, { type: "header", row: null, col: null })
        );
        if (typeof data.confidence === "number" && headerPlain) confidences.push(data.confidence);
      }
    }

    // 2. Table cells (r, c)
    const numRows = grid.rowYs.length - 1;
    const numCols = grid.colXs.length - 1;
    const totalCells = numRows * numCols;
    const tableTotalW = Math.max(1, grid.tableX1 - grid.tableX0);

    const colWidthsPct = [];
    for (let c = 0; c < numCols; c++) {
      colWidthsPct.push(((grid.colXs[c + 1] - grid.colXs[c]) / tableTotalW) * 100);
    }

    await worker.setParameters({ tessedit_pageseg_mode: "6", tessedit_char_whitelist: "" });

    const rows = [];
    const cellMeta = [];
    let processedCells = 0;
    let firstColIsIndex = false;

    for (let r = 0; r < numRows; r++) {
      const rowCells = [];
      const rowMeta = [];
      const y0 = grid.rowYs[r];
      const y1 = grid.rowYs[r + 1];

      for (let c = 0; c < numCols; c++) {
        checkCancelled();
        const x0 = grid.colXs[c];
        const x1 = grid.colXs[c + 1];

        const insetX = Math.min(7, Math.max(4, Math.floor((x1 - x0) * 0.04)));
        const insetY = 2;
        const cw = Math.max(1, x1 - x0 - insetX * 2);
        const ch = Math.max(1, y1 - y0 - insetY * 2);

        const isSttBodyCell = r > 0 && c === 0 && firstColIsIndex;
        const cellUpscale = isSttBodyCell ? 1.0 : numCols >= 5 ? 1.3 : 1.0;

        const cellCanvas = cropCanvasWithPadding(
          ocrCanvas,
          x0 + insetX,
          y0 + insetY,
          cw,
          ch,
          isSttBodyCell ? 6 : 24,
          cellUpscale,
          true
        );

        let cellText = "";
        let cellConf = null;
        let cellWarns = [];

        if (hasSignificantInk(cellCanvas, 190, 10)) {
          if (isSttBodyCell) {
            const digitCanvas = trimCanvasToInk(cellCanvas, 28, 1.8);
            await worker.setParameters({ tessedit_pageseg_mode: "7", tessedit_char_whitelist: "0123456789.-" });
            const { data } = await worker.recognize(digitCanvas, {}, { blocks: true });
            await worker.setParameters({ tessedit_pageseg_mode: "6", tessedit_char_whitelist: "" });
            checkCancelled();
            cellText = cleanCellOcrText(data.text).replace(/[^0-9.-]/g, "").trim();
            if (typeof data.confidence === "number" && cellText) {
              cellConf = Math.round(data.confidence);
              confidences.push(data.confidence);
              if (cellConf < 78) {
                cellWarns.push({
                  type: "cell",
                  row: r,
                  col: c,
                  word: cellText,
                  reason: `Số STT tin cậy thấp (${cellConf}%)`,
                  confidence: cellConf,
                  resolved: false,
                });
              }
            }
          } else {
            const { data } = await worker.recognize(cellCanvas, {}, { blocks: true });
            checkCancelled();
            cellText = postProcessText(cleanCellOcrText(data.text), applyViFix, true);
            if (typeof data.confidence === "number" && cellText) {
              cellConf = Math.round(data.confidence);
              confidences.push(data.confidence);
            }
            cellWarns = collectReviewWarnings(data, cellText, expectVietnamese, { type: "cell", row: r, col: c });
            if (cellConf !== null && cellConf < 76 && cellWarns.length === 0 && cellText) {
              cellWarns.push({
                type: "cell",
                row: r,
                col: c,
                word: cellText.length > 26 ? cellText.slice(0, 26) + "…" : cellText,
                reason: `Ô có độ tin cậy OCR thấp (${cellConf}%)`,
                confidence: cellConf,
                resolved: false,
              });
            }
          }
        }

        if (r === 0 && c === 0 && colWidthsPct[0] <= 9 && /^(stt|tt|no\.?|#)$/i.test(cellText.trim())) {
          firstColIsIndex = true;
        }

        if (cellWarns.length > 0) {
          reviewWarnings.push(...cellWarns);
        }

        rowCells.push(cellText);
        rowMeta.push({ confidence: cellConf, warnings: cellWarns, resolved: false });
        processedCells++;
        if (typeof onCellProgress === "function") {
          onCellProgress(processedCells, totalCells, r + 1, numRows);
        }
      }

      rows.push(rowCells);
      cellMeta.push(rowMeta);
    }

    await worker.setParameters({ tessedit_pageseg_mode: "3", tessedit_char_whitelist: "" });

    // 3. Footer below table
    if (H - grid.tableY1 > 40) {
      const footerCrop = cropCanvasWithPadding(
        ocrCanvas,
        0,
        grid.tableY1 + 4,
        W,
        Math.max(1, H - grid.tableY1 - 4),
        18,
        1.0,
        true
      );
      if (hasSignificantInk(footerCrop, 190, 30)) {
        const { data } = await worker.recognize(footerCrop, {}, { blocks: true });
        checkCancelled();
        const parsed = parseOcrDataToParagraphs(data, footerCrop.width);
        parsed.paragraphs.forEach((p) => {
          p.text = postProcessText(p.text, applyViFix, false);
        });
        const cleanFooter = parsed.paragraphs.filter((p) => p.text);
        footerParagraphs.push(...cleanFooter);
        const footerPlain = cleanFooter.map((p) => p.text).join("\n");
        reviewWarnings.push(
          ...collectReviewWarnings(data, footerPlain, expectVietnamese, { type: "footer", row: null, col: null })
        );
        if (typeof data.confidence === "number" && footerPlain) confidences.push(data.confidence);
      }
    }

    const avgConfidence = confidences.length
      ? Math.round(confidences.reduce((a, b) => a + b, 0) / confidences.length)
      : null;

    const tablePlain = rows.map((r) => r.map((c) => c.replace(/\n/g, " ")).join(" | ")).join("\n");
    const rawTextParts = [];
    if (headerParagraphs.length) rawTextParts.push(headerParagraphs.map((p) => p.text).join("\n\n"));
    if (tablePlain) rawTextParts.push(tablePlain);
    if (footerParagraphs.length) rawTextParts.push(footerParagraphs.map((p) => p.text).join("\n\n"));

    return {
      headerParagraphs,
      footerParagraphs,
      table: {
        colWidthsPct,
        rows,
        cellMeta,
      },
      reviewWarnings,
      confidence: avgConfidence,
      rawText: rawTextParts.join("\n\n"),
    };
  }

  /**
   * Fallback detector for an isolated top-center printed page number on scanned pages
   * when Tesseract full-page PSM 3 skips a small standalone digit in the top header margin.
   */
  async function detectTopCenterPageNumberFromCanvas(worker, ocrCanvas) {
    const W = ocrCanvas.width;
    const H = ocrCanvas.height;
    if (W < 300 || H < 400) return null;

    const rx = Math.floor(W * 0.36);
    const rw = Math.floor(W * 0.28);
    const rh = Math.floor(H * 0.085);
    const topCrop = cropCanvasWithPadding(ocrCanvas, rx, 2, rw, rh, 6, 1.0, false);

    // Verify ink in the top-center zone is compact (a small page number, not a wide title line)
    const ctx = topCrop.getContext("2d", { willReadFrequently: true });
    const d = ctx.getImageData(0, 0, topCrop.width, topCrop.height).data;
    let minX = topCrop.width, maxX = -1, minY = topCrop.height, maxY = -1, darkPx = 0;
    for (let y = 0; y < topCrop.height; y++) {
      for (let x = 0; x < topCrop.width; x++) {
        const i = (y * topCrop.width + x) * 4;
        if (d[i] < 190) {
          darkPx++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (darkPx < 15 || maxX < minX) return null;
    const inkW = maxX - minX + 1;
    const inkH = maxY - minY + 1;
    if (inkW > W * 0.09 || inkH > H * 0.045 || inkH < 8) return null;

    const digitCanvas = trimCanvasToInk(topCrop, 26, 1.8);
    await worker.setParameters({ tessedit_pageseg_mode: "7", tessedit_char_whitelist: "0123456789" });
    const { data } = await worker.recognize(digitCanvas);
    await worker.setParameters({ tessedit_pageseg_mode: "3", tessedit_char_whitelist: "" });

    const digits = String(data.text || "").replace(/[^0-9]/g, "").trim();
    const conf = typeof data.confidence === "number" ? data.confidence : 0;
    if (/^\d{1,3}$/.test(digits) && conf >= 65) {
      const n = parseInt(digits, 10);
      if (n >= 1 && n <= 999) return n;
    }
    return null;
  }

  /* -------------------- Embedded PDF Image Extraction -------------------- */

  function multiplyMatrix(m1, m2) {
    return [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
    ];
  }

  function applyMatrixToPoint(m, x, y) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }

  /**
   * Extract real embedded photos/figures from a PDF page along with their vertical PDF Y position
   * so they can be interleaved cleanly between paragraphs in the generated Word document.
   * Crops from a 2.0x rendered page canvas so JPEG, PNG, CMYK, SMask, clipped & tiled collage images
   * always render identically to the original PDF.
   */
  async function extractEmbeddedImages(page) {
    const OPS = global.pdfjsLib && global.pdfjsLib.OPS;
    if (!OPS) return [];

    const baseVp = page.getViewport({ scale: 1.0 });
    const pageW = baseVp.width || 595;
    const pageH = baseVp.height || 842;

    let opList;
    try {
      opList = await page.getOperatorList();
    } catch (_) {
      return [];
    }

    const imageOps = new Set(
      [
        OPS.paintImageXObject,
        OPS.paintJpegXObject,
        OPS.paintInlineImageXObject,
        OPS.paintImageXObjectRepeat,
      ].filter((v) => typeof v === "number")
    );

    const stack = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    const rawBoxes = [];

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        stack.push(ctm.slice());
      } else if (fn === OPS.restore) {
        ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        ctm = multiplyMatrix(ctm, args);
      } else if (imageOps.has(fn)) {
        const p0 = applyMatrixToPoint(ctm, 0, 0);
        const p1 = applyMatrixToPoint(ctm, 1, 0);
        const p2 = applyMatrixToPoint(ctm, 0, 1);
        const p3 = applyMatrixToPoint(ctm, 1, 1);

        const minX = Math.max(0, Math.min(p0[0], p1[0], p2[0], p3[0]));
        const maxX = Math.min(pageW, Math.max(p0[0], p1[0], p2[0], p3[0]));
        const minY = Math.max(0, Math.min(p0[1], p1[1], p2[1], p3[1]));
        const maxY = Math.min(pageH, Math.max(p0[1], p1[1], p2[1], p3[1]));

        const w = maxX - minX;
        const h = maxY - minY;

        // Ignore tiny decorative icons/lines and full-page scan backgrounds
        if (w < 55 || h < 45) continue;
        if (w > pageW * 0.94 && h > pageH * 0.92) continue;
        // Ignore thin app footer watermarks at bottom 9% (e.g. "Chỉnh sửa bằng WPS Office")
        if (maxY < pageH * 0.09 && h < 48) continue;

        rawBoxes.push({ minX, minY, maxX, maxY });
      }
    }

    if (rawBoxes.length === 0) return [];

    // Merge overlapping or tightly tiled collage image boxes (gap <= 10pt)
    const boxes = rawBoxes.map((b) => ({ ...b }));
    let mergedAny = true;
    const gapTol = 10;
    while (mergedAny) {
      mergedAny = false;
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          const overlapX = a.minX - gapTol <= b.maxX && b.minX - gapTol <= a.maxX;
          const overlapY = a.minY - gapTol <= b.maxY && b.minY - gapTol <= a.maxY;
          if (overlapX && overlapY) {
            a.minX = Math.min(a.minX, b.minX);
            a.minY = Math.min(a.minY, b.minY);
            a.maxX = Math.max(a.maxX, b.maxX);
            a.maxY = Math.max(a.maxY, b.maxY);
            boxes.splice(j, 1);
            mergedAny = true;
            break;
          }
        }
        if (mergedAny) break;
      }
    }

    // Filter out any merged box that turned into a full-page background
    const validBoxes = boxes
      .filter((b) => !(b.maxX - b.minX > pageW * 0.94 && b.maxY - b.minY > pageH * 0.92))
      .sort((a, b) => b.maxY - a.maxY); // Top-to-bottom in PDF coordinates

    if (validBoxes.length === 0) return [];

    // Render page at crisp 2.0x scale and crop exact image rectangles
    const { canvas: hiCanvas, viewport: hiVp } = await renderPageToCanvas(page, 2.0);
    const extracted = [];

    for (const b of validBoxes) {
      const rect = hiVp.convertToViewportRectangle([b.minX, b.minY, b.maxX, b.maxY]);
      const vx0 = Math.max(0, Math.floor(Math.min(rect[0], rect[2])));
      const vy0 = Math.max(0, Math.floor(Math.min(rect[1], rect[3])));
      const vx1 = Math.min(hiCanvas.width, Math.ceil(Math.max(rect[0], rect[2])));
      const vy1 = Math.min(hiCanvas.height, Math.ceil(Math.max(rect[1], rect[3])));
      const cw = vx1 - vx0;
      const ch = vy1 - vy0;
      if (cw < 40 || ch < 35) continue;

      const crop = document.createElement("canvas");
      crop.width = cw;
      crop.height = ch;
      const cctx = crop.getContext("2d");
      cctx.fillStyle = "#ffffff";
      cctx.fillRect(0, 0, cw, ch);
      cctx.drawImage(hiCanvas, vx0, vy0, cw, ch, 0, 0, cw, ch);

      const bytes = await canvasToJpegBytes(crop, 0.88);
      if (!bytes) continue;

      extracted.push({
        bytes,
        dataUrl: crop.toDataURL("image/jpeg", 0.8),
        width: cw,
        height: ch,
        topY: b.maxY,
        bottomY: b.minY,
      });
    }

    return extracted;
  }

  /**
   * Detect a standalone printed page number at the top of a PDF page (e.g. "2", "3", "- 4 -")
   * and strip it from body paragraphs so Word can place it cleanly in the top-center Header
   * (supporting non-continuous numbering when multiple documents are merged in 1 PDF).
   */
  function extractTopPageNumber(paragraphs) {
    if (!Array.isArray(paragraphs) || paragraphs.length === 0) {
      return { detectedPageNumber: null, remainingParagraphs: paragraphs || [] };
    }

    const first = paragraphs[0];
    const firstText = String(first?.text || "").trim();
    const match = firstText.match(/^[-–—]?\s*(\d{1,3})\s*[-–—]?$/);
    if (match) {
      const num = parseInt(match[1], 10);
      if (num >= 1 && num <= 999) {
        return {
          detectedPageNumber: num,
          remainingParagraphs: paragraphs.slice(1),
        };
      }
    }

    return { detectedPageNumber: null, remainingParagraphs: paragraphs };
  }

  /**
   * Main conversion pipeline (100% local in browser — free & unlimited)
   */
  async function convertPdfPages(pdfDoc, options, callbacks) {
    const pageNumbers = parsePageRange(options.pageRange, pdfDoc.numPages);
    const total = pageNumbers.length;
    const mode = options.mode || "auto";
    const languages = options.languages && options.languages.length > 0 ? options.languages : ["vie"];
    const langString = languages.join("+");
    const expectVietnamese = languages.includes("vie");
    const ocrScale = Number(options.ocrScale) || 2.8;
    const preprocess = options.preprocess !== false;
    const removeRedStamp = options.removeRedStamp !== false;
    const detectTables = options.detectTables !== false;
    const viSpellFix = options.viSpellFix !== false && expectVietnamese;
    const keepEmbeddedImages = options.keepEmbeddedImages !== false;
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
        "Phân tích hướng trang, văn bản gốc và cấu trúc bảng"
      );

      const page = await pdfDoc.getPage(pageNumber);
      checkCancelled();

      const baseViewport = page.getViewport({ scale: 1.0 });
      const orientation = baseViewport.width > baseViewport.height ? "landscape" : "portrait";

      const thumbRender = await renderPageToCanvas(page, 0.45);
      const previewDataUrl = thumbRender.canvas.toDataURL("image/jpeg", 0.72);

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
      let autoOcrReason = "";
      let digitalResult = null;

      if (mode !== "ocr") {
        digitalResult = await extractDigitalText(page, languages);
        if (mode === "auto" && !digitalResult.hasQualityDigitalText) {
          useOcr = true;
          autoOcrReason = digitalResult.qualityReason || "Trang scan";
        }
      }

      let pageResult;

      if (!useOcr && digitalResult) {
        const topNum = extractTopPageNumber(digitalResult.paragraphs);
        const cleanRawText = topNum.remainingParagraphs.map((p) => p.text).join("\n\n");
        const embeddedImages = keepEmbeddedImages ? await extractEmbeddedImages(page) : [];
        checkCancelled();
        pageResult = {
          pageNumber,
          detectedPageNumber: topNum.detectedPageNumber,
          orientation,
          method: "text",
          methodNote: embeddedImages.length ? `${embeddedImages.length} ảnh` : "",
          confidence: null,
          reviewWarnings: [],
          paragraphs: topNum.remainingParagraphs,
          embeddedImages,
          headerParagraphs: [],
          footerParagraphs: [],
          table: null,
          rawText: cleanRawText,
          editedText: cleanRawText,
          isEdited: false,
          previewDataUrl,
          imageBytes,
          imageWidth,
          imageHeight,
        };
      } else {
        notify(
          basePct + slicePct * 0.14,
          `Trang ${pageNumber} (${idx + 1}/${total}): Đang cân thẳng & xử lý ảnh scan...`,
          autoOcrReason
            ? `${autoOcrReason} → tự động chạy OCR (${langString})`
            : `Ngôn ngữ OCR: ${langString.replace(/\+/g, ", ")}`
        );

        const highResRender = await renderPageToCanvas(page, ocrScale);
        checkCancelled();

        const preprocessed =
          preprocess || removeRedStamp
            ? preprocessCanvasForOCR(highResRender.canvas, {
                removeRedStamp,
                enhanceContrast: preprocess,
              })
            : highResRender.canvas;

        const { canvas: ocrCanvas, angleDeg } = deskewCanvas(preprocessed);
        checkCancelled();

        const tableGrid = detectTables ? detectTableGrid(ocrCanvas) : null;

        currentOcrLogger = (m) => {
          if (!m || !m.status) return;
          const p = typeof m.progress === "number" ? m.progress : 0;
          if (m.status === "loading tesseract core" || m.status === "initializing tesseract") {
            notify(
              basePct + slicePct * 0.22,
              `Trang ${pageNumber} (${idx + 1}/${total}): Khởi tạo bộ máy OCR...`,
              "Lần đầu chạy sẽ tải WebAssembly OCR vào bộ nhớ đệm trình duyệt"
            );
          } else if (m.status === "loading language traineddata") {
            notify(
              basePct + slicePct * (0.22 + p * 0.2),
              `Đang tải gói ngôn ngữ OCR (${langString})... ${Math.round(p * 100)}%`,
              "Dữ liệu chất lượng cao sẽ được cache lại cho các lần sau"
            );
          } else if (!tableGrid && m.status === "recognizing text") {
            notify(
              basePct + slicePct * (0.42 + p * 0.54),
              `Đang OCR trang ${pageNumber} (${idx + 1}/${total})... ${Math.round(p * 100)}%`,
              angleDeg
                ? `Đã tự cân thẳng trang ${angleDeg > 0 ? "+" : ""}${angleDeg}°`
                : `Đang nhận diện ký tự (${langString.replace(/\+/g, " + ")})`
            );
          }
        };

        const worker = await getOcrWorker(langString, (msg) => {
          if (currentOcrLogger) currentOcrLogger(msg);
        });
        checkCancelled();

        if (tableGrid) {
          const numRows = tableGrid.rowYs.length - 1;
          const numCols = tableGrid.colXs.length - 1;

          notify(
            basePct + slicePct * 0.35,
            `Trang ${pageNumber}: Phát hiện bảng ${numRows} hàng × ${numCols} cột`,
            angleDeg
              ? `Đã cân thẳng góc nghiêng ${angleDeg}° • Đang OCR từng ô...`
              : "Đang nhận diện OCR từng ô để giữ nguyên cấu trúc bảng Word..."
          );

          const tableRes = await ocrPageWithTable(
            worker,
            ocrCanvas,
            tableGrid,
            viSpellFix,
            expectVietnamese,
            (doneCells, totalCells, curRow, totalRows) => {
              const cellFrac = doneCells / Math.max(1, totalCells);
              notify(
                basePct + slicePct * (0.35 + cellFrac * 0.62),
                `Trang ${pageNumber}: OCR bảng (${doneCells}/${totalCells} ô — hàng ${curRow}/${totalRows})`,
                `Phát hiện bảng ${numRows}×${numCols} • Giữ nguyên bố cục cột trong Word`
              );
            },
            checkCancelled
          );

          const topNum = extractTopPageNumber(tableRes.headerParagraphs);
          let detectedNum = topNum.detectedPageNumber;
          if (detectedNum === null) {
            detectedNum = await detectTopCenterPageNumberFromCanvas(worker, ocrCanvas);
            checkCancelled();
          }
          const cleanHeaderParagraphs = topNum.remainingParagraphs;
          const tablePlain = tableRes.table.rows.map((r) => r.map((c) => c.replace(/\n/g, " ")).join(" | ")).join("\n");
          const rawParts = [];
          if (cleanHeaderParagraphs.length) rawParts.push(cleanHeaderParagraphs.map((p) => p.text).join("\n\n"));
          if (tablePlain) rawParts.push(tablePlain);
          if (tableRes.footerParagraphs.length) rawParts.push(tableRes.footerParagraphs.map((p) => p.text).join("\n\n"));
          const cleanTableRaw = rawParts.join("\n\n");

          pageResult = {
            pageNumber,
            detectedPageNumber: detectedNum,
            orientation,
            method: "ocr",
            methodNote: `Bảng ${numRows}×${numCols}`,
            confidence: tableRes.confidence,
            reviewWarnings: tableRes.reviewWarnings,
            paragraphs: [],
            headerParagraphs: cleanHeaderParagraphs,
            footerParagraphs: tableRes.footerParagraphs,
            table: tableRes.table,
            rawText: cleanTableRaw,
            editedText: cleanTableRaw,
            isEdited: false,
            previewDataUrl,
            imageBytes,
            imageWidth,
            imageHeight,
          };
        } else {
          await worker.setParameters({ tessedit_pageseg_mode: "3", tessedit_char_whitelist: "" });
          const { data } = await worker.recognize(ocrCanvas, {}, { blocks: true });
          checkCancelled();

          const parsed = parseOcrDataToParagraphs(data, ocrCanvas.width);
          parsed.paragraphs.forEach((p) => {
            p.text = postProcessText(p.text, viSpellFix, false);
          });
          const topNum = extractTopPageNumber(parsed.paragraphs.filter((p) => p.text));
          let detectedNum = topNum.detectedPageNumber;
          if (detectedNum === null) {
            detectedNum = await detectTopCenterPageNumberFromCanvas(worker, ocrCanvas);
            checkCancelled();
          }
          const cleanedParagraphs = topNum.remainingParagraphs;
          const cleanedRawText = cleanedParagraphs.map((p) => p.text).join("\n\n");
          const confidence = typeof data.confidence === "number" ? Math.round(data.confidence) : null;
          const reviewWarnings = collectReviewWarnings(data, cleanedRawText, expectVietnamese, {
            type: "text",
            row: null,
            col: null,
          });

          pageResult = {
            pageNumber,
            detectedPageNumber: detectedNum,
            orientation,
            method: "ocr",
            methodNote: autoOcrReason ? "Tự động OCR lại" : "",
            confidence,
            reviewWarnings,
            paragraphs: cleanedParagraphs,
            headerParagraphs: [],
            footerParagraphs: [],
            table: null,
            rawText: cleanedRawText,
            editedText: cleanedRawText,
            isEdited: false,
            previewDataUrl,
            imageBytes,
            imageWidth,
            imageHeight,
          };
        }
      }

      results.push(pageResult);

      if (callbacks && typeof callbacks.onPageComplete === "function") {
        callbacks.onPageComplete(pageResult, idx + 1, total);
      }

      notify(
        ((idx + 1) / total) * 100,
        `Hoàn tất trang ${pageNumber} (${idx + 1}/${total})`,
        pageResult.table
          ? `Đã nhận diện bảng ${pageResult.table.rows.length}×${pageResult.table.colWidthsPct.length}`
          : pageResult.method === "ocr"
          ? "Đã nhận diện bằng OCR"
          : "Đã trích xuất văn bản gốc"
      );
    }

    return results;
  }

  /**
   * Load a browser File (JPG, PNG, WebP, BMP) onto a clean white-backed canvas,
   * automatically honoring EXIF camera orientation via createImageBitmap when available.
   */
  async function loadImageFileToCanvas(file, maxEdge = 2400) {
    let source = null;
    let srcW = 0;
    let srcH = 0;
    let cleanup = null;

    if (typeof global.createImageBitmap === "function") {
      try {
        const bitmap = await global.createImageBitmap(file);
        source = bitmap;
        srcW = bitmap.width;
        srcH = bitmap.height;
        cleanup = () => {
          try {
            bitmap.close();
          } catch (_) {}
        };
      } catch (_) {}
    }

    if (!source) {
      const url = URL.createObjectURL(file);
      source = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`Không thể đọc file ảnh "${file.name}".`));
        img.src = url;
      });
      srcW = source.naturalWidth || source.width;
      srcH = source.naturalHeight || source.height;
      cleanup = () => URL.revokeObjectURL(url);
    }

    try {
      const longEdge = Math.max(srcW, srcH, 1);
      const scale = longEdge > maxEdge ? maxEdge / longEdge : 1;
      const w = Math.max(1, Math.round(srcW * scale));
      const h = Math.max(1, Math.round(srcH * scale));

      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(source, 0, 0, w, h);

      // Build lightweight preview thumbnail
      const thumbScale = Math.min(1, 480 / Math.max(w, h));
      const thumbCanvas = document.createElement("canvas");
      thumbCanvas.width = Math.max(1, Math.round(w * thumbScale));
      thumbCanvas.height = Math.max(1, Math.round(h * thumbScale));
      const tctx = thumbCanvas.getContext("2d");
      tctx.fillStyle = "#ffffff";
      tctx.fillRect(0, 0, thumbCanvas.width, thumbCanvas.height);
      tctx.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);

      return {
        canvas,
        previewDataUrl: thumbCanvas.toDataURL("image/jpeg", 0.74),
        orientation: w > h ? "landscape" : "portrait",
      };
    } finally {
      if (cleanup) cleanup();
    }
  }

  /**
   * Normalize uneven lighting / shadows on phone-captured document photos
   * using fast local background illumination estimation (1/24 downscale-upscale division).
   */
  function flattenUnevenLighting(sourceCanvas) {
    const W = sourceCanvas.width;
    const H = sourceCanvas.height;
    if (W < 120 || H < 120) return sourceCanvas;

    const bgW = Math.max(8, Math.round(W / 24));
    const bgH = Math.max(8, Math.round(H / 24));

    const tiny = document.createElement("canvas");
    tiny.width = bgW;
    tiny.height = bgH;
    const tinyCtx = tiny.getContext("2d");
    tinyCtx.imageSmoothingEnabled = true;
    tinyCtx.drawImage(sourceCanvas, 0, 0, bgW, bgH);

    const bg = document.createElement("canvas");
    bg.width = W;
    bg.height = H;
    const bgCtx = bg.getContext("2d", { willReadFrequently: true });
    bgCtx.imageSmoothingEnabled = true;
    bgCtx.imageSmoothingQuality = "high";
    bgCtx.drawImage(tiny, 0, 0, W, H);

    const out = document.createElement("canvas");
    out.width = W;
    out.height = H;
    const outCtx = out.getContext("2d", { willReadFrequently: true });
    outCtx.drawImage(sourceCanvas, 0, 0);

    const srcData = outCtx.getImageData(0, 0, W, H);
    const bgData = bgCtx.getImageData(0, 0, W, H).data;
    const d = srcData.data;

    for (let i = 0; i < d.length; i += 4) {
      const br = Math.max(50, bgData[i]);
      const bgVal = Math.max(50, bgData[i + 1]);
      const bb = Math.max(50, bgData[i + 2]);
      d[i] = Math.min(255, Math.round((d[i] / br) * 246));
      d[i + 1] = Math.min(255, Math.round((d[i + 1] / bgVal) * 246));
      d[i + 2] = Math.min(255, Math.round((d[i + 2] / bb) * 246));
    }

    outCtx.putImageData(srcData, 0, 0);
    return out;
  }

  /**
   * Convert one or more uploaded image files (JPG, PNG, WebP, BMP) directly to Word pages via OCR
   */
  async function convertImageFiles(imageFiles, options, callbacks) {
    const total = imageFiles.length;
    const pageNumbers = parsePageRange(options.pageRange, total);
    const selectedTotal = pageNumbers.length;
    const languages = options.languages && options.languages.length > 0 ? options.languages : ["vie"];
    const langString = languages.join("+");
    const expectVietnamese = languages.includes("vie");
    const preprocess = options.preprocess !== false;
    const removeRedStamp = options.removeRedStamp !== false;
    const detectTables = options.detectTables !== false;
    const viSpellFix = options.viSpellFix !== false && expectVietnamese;
    const keepEmbeddedImages = options.keepEmbeddedImages !== false;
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

    for (let idx = 0; idx < selectedTotal; idx++) {
      checkCancelled();

      const pageNumber = pageNumbers[idx];
      const file = imageFiles[pageNumber - 1];
      const basePct = (idx / selectedTotal) * 100;
      const slicePct = 100 / selectedTotal;

      notify(
        basePct + slicePct * 0.08,
        `Đang đọc ảnh ${idx + 1}/${selectedTotal} (${file.name})...`,
        "Cân bằng ánh sáng chụp, cân thẳng góc nghiêng và nhận diện cấu trúc"
      );

      const loaded = await loadImageFileToCanvas(file, 2400);
      checkCancelled();

      let imageBytes = null;
      let imageWidth = 0;
      let imageHeight = 0;
      if (includeImage) {
        imageBytes = await canvasToJpegBytes(loaded.canvas, 0.82);
        imageWidth = loaded.canvas.width;
        imageHeight = loaded.canvas.height;
      }

      const lightingFixed = preprocess ? flattenUnevenLighting(loaded.canvas) : loaded.canvas;
      const preprocessed =
        preprocess || removeRedStamp
          ? preprocessCanvasForOCR(lightingFixed, {
              removeRedStamp,
              enhanceContrast: preprocess,
            })
          : lightingFixed;

      const { canvas: ocrCanvas, angleDeg } = deskewCanvas(preprocessed);
      checkCancelled();

      const tableGrid = detectTables ? detectTableGrid(ocrCanvas) : null;

      currentOcrLogger = (m) => {
        if (!m || !m.status) return;
        const p = typeof m.progress === "number" ? m.progress : 0;
        if (m.status === "loading tesseract core" || m.status === "initializing tesseract") {
          notify(
            basePct + slicePct * 0.22,
            `Ảnh ${idx + 1}/${selectedTotal}: Khởi tạo bộ máy OCR...`,
            "Lần đầu chạy sẽ tải WebAssembly OCR vào bộ nhớ đệm trình duyệt"
          );
        } else if (m.status === "loading language traineddata") {
          notify(
            basePct + slicePct * (0.22 + p * 0.2),
            `Đang tải gói ngôn ngữ OCR (${langString})... ${Math.round(p * 100)}%`,
            "Dữ liệu chất lượng cao sẽ được cache lại cho các lần sau"
          );
        } else if (!tableGrid && m.status === "recognizing text") {
          notify(
            basePct + slicePct * (0.42 + p * 0.54),
            `Đang OCR ảnh ${idx + 1}/${selectedTotal}... ${Math.round(p * 100)}%`,
            angleDeg
              ? `Đã tự cân thẳng ảnh ${angleDeg > 0 ? "+" : ""}${angleDeg}°`
              : `Đang nhận diện ký tự (${langString.replace(/\+/g, " + ")})`
          );
        }
      };

      const worker = await getOcrWorker(langString, (msg) => {
        if (currentOcrLogger) currentOcrLogger(msg);
      });
      checkCancelled();

      let pageResult;

      if (tableGrid) {
        const numRows = tableGrid.rowYs.length - 1;
        const numCols = tableGrid.colXs.length - 1;

        notify(
          basePct + slicePct * 0.35,
          `Ảnh ${idx + 1}: Phát hiện bảng ${numRows} hàng × ${numCols} cột`,
          "Đang OCR từng ô để giữ nguyên cấu trúc bảng Word..."
        );

        const tableRes = await ocrPageWithTable(
          worker,
          ocrCanvas,
          tableGrid,
          viSpellFix,
          expectVietnamese,
          (doneCells, totalCells, curRow, totalRows) => {
            const cellFrac = doneCells / Math.max(1, totalCells);
            notify(
              basePct + slicePct * (0.35 + cellFrac * 0.62),
              `Ảnh ${idx + 1}: OCR bảng (${doneCells}/${totalCells} ô — hàng ${curRow}/${totalRows})`,
              `Phát hiện bảng ${numRows}×${numCols}`
            );
          },
          checkCancelled
        );

        const topNum = extractTopPageNumber(tableRes.headerParagraphs);
        let detectedNum = topNum.detectedPageNumber;
        if (detectedNum === null) {
          detectedNum = await detectTopCenterPageNumberFromCanvas(worker, ocrCanvas);
          checkCancelled();
        }
        const cleanHeaderParagraphs = topNum.remainingParagraphs;
        const tablePlain = tableRes.table.rows.map((r) => r.map((c) => c.replace(/\n/g, " ")).join(" | ")).join("\n");
        const rawParts = [];
        if (cleanHeaderParagraphs.length) rawParts.push(cleanHeaderParagraphs.map((p) => p.text).join("\n\n"));
        if (tablePlain) rawParts.push(tablePlain);
        if (tableRes.footerParagraphs.length) rawParts.push(tableRes.footerParagraphs.map((p) => p.text).join("\n\n"));
        const cleanTableRaw = rawParts.join("\n\n");

        pageResult = {
          pageNumber,
          detectedPageNumber: detectedNum,
          orientation: loaded.orientation,
          method: "ocr",
          methodNote: `Ảnh • Bảng ${numRows}×${numCols}`,
          confidence: tableRes.confidence,
          reviewWarnings: tableRes.reviewWarnings,
          paragraphs: [],
          headerParagraphs: cleanHeaderParagraphs,
          footerParagraphs: tableRes.footerParagraphs,
          table: tableRes.table,
          rawText: cleanTableRaw,
          editedText: cleanTableRaw,
          isEdited: false,
          previewDataUrl: loaded.previewDataUrl,
          imageBytes,
          imageWidth,
          imageHeight,
        };
      } else {
        await worker.setParameters({ tessedit_pageseg_mode: "3", tessedit_char_whitelist: "" });
        const { data } = await worker.recognize(ocrCanvas, {}, { blocks: true });
        checkCancelled();

        const parsed = parseOcrDataToParagraphs(data, ocrCanvas.width);
        parsed.paragraphs.forEach((p) => {
          p.text = postProcessText(p.text, viSpellFix, false);
        });
        const topNum = extractTopPageNumber(parsed.paragraphs.filter((p) => p.text));
        let detectedNum = topNum.detectedPageNumber;
        if (detectedNum === null) {
          detectedNum = await detectTopCenterPageNumberFromCanvas(worker, ocrCanvas);
          checkCancelled();
        }
        const cleanedParagraphs = topNum.remainingParagraphs;
        const cleanedRawText = cleanedParagraphs.map((p) => p.text).join("\n\n");
        const confidence = typeof data.confidence === "number" ? Math.round(data.confidence) : null;

        pageResult = {
          pageNumber,
          detectedPageNumber: detectedNum,
          orientation: loaded.orientation,
          method: "ocr",
          methodNote: "OCR Ảnh",
          confidence,
          reviewWarnings: [],
          paragraphs: cleanedParagraphs,
          headerParagraphs: [],
          footerParagraphs: [],
          table: null,
          rawText: cleanedRawText,
          editedText: cleanedRawText,
          isEdited: false,
          previewDataUrl: loaded.previewDataUrl,
          imageBytes,
          imageWidth,
          imageHeight,
        };
      }

      results.push(pageResult);

      if (callbacks && typeof callbacks.onPageComplete === "function") {
        callbacks.onPageComplete(pageResult, idx + 1, selectedTotal);
      }

      notify(
        ((idx + 1) / selectedTotal) * 100,
        `Hoàn tất ảnh ${idx + 1}/${selectedTotal}`,
        pageResult.table
          ? `Đã nhận diện bảng ${pageResult.table.rows.length}×${pageResult.table.colWidthsPct.length}`
          : "Đã nhận diện văn bản từ ảnh"
      );
    }

    return results;
  }

  /**
   * Pre-cache PDF.js worker + Tesseract.js v5 WASM core + Vietnamese traineddata
   * so all 7 tools AND Vietnamese OCR work 100% offline.
   */
  async function prefetchOfflineAssets(onPercent) {
    if (typeof onPercent === "function") onPercent(10);
    await ensurePdfJsConfigured();
    if (typeof onPercent === "function") onPercent(25);

    if (global.Tesseract && global.Tesseract.createWorker) {
      const worker = await global.Tesseract.createWorker("vie", 1, {
        logger: (m) => {
          if (m && typeof m.progress === "number" && typeof onPercent === "function") {
            onPercent(Math.min(98, Math.round(25 + m.progress * 70)));
          }
        },
      });
      await worker.terminate();
    }

    if (typeof onPercent === "function") onPercent(100);
  }

  global.PdfConverter = {
    loadPdfDocument,
    parsePageRange,
    convertPdfPages,
    convertImageFiles,
    prefetchOfflineAssets,
    terminateOcrWorker,
  };
})(window);
