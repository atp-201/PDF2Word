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
   * Finds the cleanest inter-line whitespace gap at or above maxY so continuous multi-page Word sections
   * never slice through text or separate Vietnamese diacritics from their base characters.
   */
  function findSmartRowCut(canvas, maxY, minY) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return maxY;
    const w = canvas.width;
    const h = canvas.height;
    const endY = Math.min(h - 1, maxY);
    const startY = Math.max(minY, endY - 180);
    if (endY <= startY) return endY;

    const bandH = endY - startY + 1;
    const data = ctx.getImageData(0, startY, w, bandH).data;
    const stepX = Math.max(1, Math.floor(w / 320));

    // Compute dark pixel count per row
    const rowDark = new Int32Array(bandH);
    for (let row = 0; row < bandH; row++) {
      let darkPixels = 0;
      const rowOffset = row * w * 4;
      for (let x = 0; x < w; x += stepX) {
        const i = rowOffset + x * 4;
        if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) {
          darkPixels++;
        }
      }
      rowDark[row] = darkPixels;
    }

    // Score each candidate row using a 11-pixel vertical window (radius 5) so we only pick true inter-line gaps
    let bestY = endY;
    let bestScore = Infinity;
    const radius = 5;
    for (let row = radius; row < bandH - radius; row++) {
      let windowDark = 0;
      for (let k = -radius; k <= radius; k++) {
        windowDark += rowDark[row + k];
      }
      const actualY = startY + row;
      const score = windowDark * 1000 + (endY - actualY) * 0.25;
      if (score < bestScore) {
        bestScore = score;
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
          if (nonWhite > 10) return false;
        }
      }
    }
    return true;
  }

  const PAGE_NUM_TOKEN = "__PDF2WORD_PAGE_NUM__";
  const NUM_PAGES_TOKEN = "__PDF2WORD_NUM_PAGES__";

  function unwrapWordSpecialWrappers(xml) {
    return xml
      .replace(/<w:smartTagPr\b[^>]*>[\s\S]*?<\/w:smartTagPr>/gi, "")
      .replace(/<w:smartTagPr\b[^>]*\/>/gi, "")
      .replace(/<\/?w:smartTag\b[^>]*>/gi, "")
      .replace(/<w:customXmlPr\b[^>]*>[\s\S]*?<\/w:customXmlPr>/gi, "")
      .replace(/<w:customXmlPr\b[^>]*\/>/gi, "")
      .replace(/<\/?w:customXml\b[^>]*>/gi, "")
      .replace(/<\/?w:ins\b[^>]*>/gi, "")
      .replace(/<w:del\b[^>]*>[\s\S]*?<\/w:del>/gi, "");
  }

  function tokenizeHeaderFooterPageFields(xml) {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(xml, "application/xml");
      if (doc.getElementsByTagName("parsererror").length > 0) return xml;

      let changed = false;

      // 1) Simple fields: <w:fldSimple w:instr="PAGE ...">
      const simpleFields = Array.from(doc.getElementsByTagName("*")).filter(
        (el) => el.localName === "fldSimple"
      );
      for (const fld of simpleFields) {
        const instr = fld.getAttribute("w:instr") || fld.getAttribute("instr") || "";
        let token = null;
        if (/\bNUMPAGES\b/i.test(instr)) token = NUM_PAGES_TOKEN;
        else if (/\bPAGE\b/i.test(instr)) token = PAGE_NUM_TOKEN;
        if (!token) continue;
        const tNodes = Array.from(fld.getElementsByTagName("*")).filter((el) => el.localName === "t");
        if (tNodes.length > 0) {
          tNodes[0].textContent = token;
          for (let i = 1; i < tNodes.length; i++) tNodes[i].textContent = "";
          changed = true;
        }
      }

      // 2) Complex fields: fldChar begin -> instrText -> fldChar separate -> cached <w:t> -> fldChar end
      const paragraphs = Array.from(doc.getElementsByTagName("*")).filter((el) => el.localName === "p");
      for (const p of paragraphs) {
        let depth = 0;
        let instr = "";
        let inResult = false;
        let resultToken = null;
        let wroteToken = false;

        const runs = Array.from(p.getElementsByTagName("*")).filter((el) => el.localName === "r");
        for (const r of runs) {
          const children = Array.from(r.childNodes);
          for (const ch of children) {
            if (ch.nodeType !== 1) continue;
            const ln = ch.localName;
            if (ln === "fldChar") {
              const ft = ch.getAttribute("w:fldCharType") || ch.getAttribute("fldCharType") || "";
              if (ft === "begin") {
                depth++;
                if (depth === 1) {
                  instr = "";
                  inResult = false;
                  resultToken = null;
                  wroteToken = false;
                }
              } else if (ft === "separate" && depth === 1) {
                inResult = true;
                if (/\bNUMPAGES\b/i.test(instr)) resultToken = NUM_PAGES_TOKEN;
                else if (/\bPAGE\b/i.test(instr)) resultToken = PAGE_NUM_TOKEN;
              } else if (ft === "end" && depth > 0) {
                depth--;
                if (depth === 0) {
                  inResult = false;
                  resultToken = null;
                }
              }
            } else if (ln === "instrText" && depth === 1 && !inResult) {
              instr += ch.textContent || "";
            } else if (ln === "t" && depth === 1 && inResult && resultToken) {
              if (!wroteToken) {
                ch.textContent = resultToken;
                wroteToken = true;
              } else {
                ch.textContent = "";
              }
              changed = true;
            }
          }
        }
      }

      return changed ? new XMLSerializer().serializeToString(doc) : xml;
    } catch (_) {
      return xml;
    }
  }

  function parseThemeFonts(themeXml) {
    const out = { major: "", minor: "" };
    if (!themeXml) return out;
    const majorMatch = themeXml.match(/<a:majorFont\b[\s\S]*?<a:latin\b[^>]*typeface="([^"]+)"/i);
    const minorMatch = themeXml.match(/<a:minorFont\b[\s\S]*?<a:latin\b[^>]*typeface="([^"]+)"/i);
    if (majorMatch && majorMatch[1]) out.major = majorMatch[1].trim();
    if (minorMatch && minorMatch[1]) out.minor = minorMatch[1].trim();
    return out;
  }

  function resolveThemeFontsInXml(xml, themeFonts) {
    if (!themeFonts || (!themeFonts.major && !themeFonts.minor)) return xml;
    return xml.replace(/<w:rFonts\b([^>]*)\/>/gi, (full, attrs) => {
      let updated = attrs;
      const pick = (themeVal) => {
        if (!themeVal) return "";
        return /^major/i.test(themeVal) ? themeFonts.major : themeFonts.minor;
      };
      if (!/\bw:ascii="/i.test(updated)) {
        const m = updated.match(/\bw:asciiTheme="([^"]+)"/i);
        const font = pick(m && m[1]);
        if (font) updated += ` w:ascii="${font}"`;
      }
      if (!/\bw:hAnsi="/i.test(updated)) {
        const m = updated.match(/\bw:hAnsiTheme="([^"]+)"/i);
        const font = pick(m && m[1]);
        if (font) updated += ` w:hAnsi="${font}"`;
      }
      if (!/\bw:cs="/i.test(updated)) {
        const m = updated.match(/\bw:cstheme="([^"]+)"/i);
        const font = pick(m && m[1]);
        if (font) updated += ` w:cs="${font}"`;
      }
      if (!/\bw:eastAsia="/i.test(updated)) {
        const m = updated.match(/\bw:eastAsiaTheme="([^"]+)"/i);
        const font = pick(m && m[1]);
        if (font) updated += ` w:eastAsia="${font}"`;
      }
      return `<w:rFonts${updated}/>`;
    });
  }

  /**
   * Fixes two docx-preview OOXML layout bugs inside word/document.xml:
   * 1) When <w:lastRenderedPageBreak/> appears at the start of a numbered paragraph (<w:numPr>),
   *    docx-preview splits it into an empty numbered item ("1.") on the previous page and shifts
   *    all following items (+1). Moving the page break into a non-numbered paragraph right before
   *    prevents empty phantom numbers and off-by-one list numbering.
   * 2) When a paragraph uses <w:tab/> without explicit <w:tabs>, inject Word's defaultTabStop
   *    multiples (from word/settings.xml, default 720 twips) so leading tabs (e.g. "Kính gửi:")
   *    align accurately with Word/WPS.
   */
  function normalizeDocumentXmlLayout(xml, defaultTabStopTwips) {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(xml, "application/xml");
      if (doc.getElementsByTagName("parsererror").length > 0) return xml;

      const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
      let changed = false;

      const paragraphs = Array.from(doc.getElementsByTagName("*")).filter((el) => el.localName === "p");
      for (const p of paragraphs) {
        let pPr = null;
        for (const ch of Array.from(p.childNodes)) {
          if (ch.nodeType === 1 && ch.localName === "pPr") {
            pPr = ch;
            break;
          }
        }

        // Fix 1: Move leading <w:lastRenderedPageBreak/> out of numbered paragraphs (<w:numPr>)
        const hasNumPr = pPr && Array.from(pPr.childNodes).some((ch) => ch.nodeType === 1 && ch.localName === "numPr");
        if (hasNumPr && p.parentNode) {
          let foundBreak = null;
          let seenContentBeforeBreak = false;

          const walkRuns = Array.from(p.childNodes).filter((ch) => ch.nodeType === 1 && ch.localName === "r");
          for (const r of walkRuns) {
            for (const ch of Array.from(r.childNodes)) {
              if (ch.nodeType !== 1) continue;
              if (ch.localName === "lastRenderedPageBreak") {
                foundBreak = ch;
                break;
              }
              if (
                (ch.localName === "t" && (ch.textContent || "").length > 0) ||
                ch.localName === "drawing" ||
                ch.localName === "pict" ||
                ch.localName === "tab"
              ) {
                seenContentBeforeBreak = true;
                break;
              }
            }
            if (foundBreak || seenContentBeforeBreak) break;
          }

          if (foundBreak && !seenContentBeforeBreak) {
            foundBreak.parentNode.removeChild(foundBreak);
            const brP = doc.createElementNS(W_NS, "w:p");
            const brPPr = doc.createElementNS(W_NS, "w:pPr");
            const brSp = doc.createElementNS(W_NS, "w:spacing");
            brSp.setAttributeNS(W_NS, "w:before", "0");
            brSp.setAttributeNS(W_NS, "w:after", "0");
            brSp.setAttributeNS(W_NS, "w:line", "20");
            brSp.setAttributeNS(W_NS, "w:lineRule", "exact");
            brPPr.appendChild(brSp);
            brP.appendChild(brPPr);
            const brR = doc.createElementNS(W_NS, "w:r");
            brR.appendChild(doc.createElementNS(W_NS, "w:lastRenderedPageBreak"));
            brP.appendChild(brR);
            p.parentNode.insertBefore(brP, p);
            changed = true;
          }
        }

        // Fix 2: Inject defaultTabStop grid on paragraphs using <w:tab/> without explicit <w:tabs>
        const hasTabRun = Array.from(p.getElementsByTagName("*")).some((el) => el.localName === "tab" && el.parentNode && el.parentNode.localName === "r");
        if (hasTabRun) {
          const hasExplicitTabs =
            pPr && Array.from(pPr.childNodes).some((ch) => ch.nodeType === 1 && ch.localName === "tabs");
          if (!hasExplicitTabs) {
            if (!pPr) {
              pPr = doc.createElementNS(W_NS, "w:pPr");
              p.insertBefore(pPr, p.firstChild);
            }
            const tabsEl = doc.createElementNS(W_NS, "w:tabs");
            const step = Math.max(360, defaultTabStopTwips || 720);
            for (let k = 1; k <= 12; k++) {
              const t = doc.createElementNS(W_NS, "w:tab");
              t.setAttributeNS(W_NS, "w:val", "left");
              t.setAttributeNS(W_NS, "w:pos", String(step * k));
              tabsEl.appendChild(t);
            }
            pPr.appendChild(tabsEl);
            changed = true;
          }
        }
      }

      return changed ? new XMLSerializer().serializeToString(doc) : xml;
    } catch (_) {
      return xml;
    }
  }

  /**
   * Cleans OOXML quirks that docx-preview drops (smartTag, customXml, tracked changes),
   * resolves theme fonts from word/theme/theme1.xml, fixes page breaks on numbered lists,
   * injects Word defaultTabStop stops, and extracts section metadata (titlePg, startPageNum, defaultFont).
   */
  async function preprocessDocxBuffer(arrayBuffer) {
    const meta = {
      hasTitlePg: false,
      hasFirstHeader: false,
      hasFirstFooter: false,
      startPageNum: 1,
      defaultFont: "",
    };

    if (!window.JSZip) {
      return { buffer: arrayBuffer.slice(0), meta };
    }

    try {
      const zip = await window.JSZip.loadAsync(arrayBuffer.slice(0));
      let modified = false;

      // Read theme fonts (majorFont / minorFont) so w:asciiTheme / w:hAnsiTheme never drop to browser default
      let themeFonts = { major: "", minor: "" };
      const themeEntry = zip.file("word/theme/theme1.xml");
      if (themeEntry) {
        const themeXml = await themeEntry.async("string");
        themeFonts = parseThemeFonts(themeXml);
      }

      // Read defaultTabStop from word/settings.xml (Word default is 720 twips = 0.5 inch)
      let defaultTabStop = 720;
      const settingsEntry = zip.file("word/settings.xml");
      if (settingsEntry) {
        const settingsXml = await settingsEntry.async("string");
        const tabMatch = settingsXml.match(/<w:defaultTabStop\b[^>]*w:val="(\d+)"/i);
        if (tabMatch) {
          const v = parseInt(tabMatch[1], 10);
          if (!Number.isNaN(v) && v >= 200 && v <= 3600) defaultTabStop = v;
        }
      }

      // Read document default font from word/styles.xml (rPrDefault -> fallback to theme minorFont)
      const stylesEntry = zip.file("word/styles.xml");
      if (stylesEntry) {
        let stylesXml = await stylesEntry.async("string");
        const origStyles = stylesXml;
        stylesXml = resolveThemeFontsInXml(stylesXml, themeFonts);
        const rPrDef = stylesXml.match(/<w:rPrDefault\b[\s\S]*?<\/w:rPrDefault>/i);
        if (rPrDef) {
          const fMatch = rPrDef[0].match(/<w:rFonts\b[^>]*(?:w:ascii|w:hAnsi)="([^"]+)"/i);
          if (fMatch && fMatch[1]) meta.defaultFont = fMatch[1].trim();
        }
        if (stylesXml !== origStyles) {
          zip.file("word/styles.xml", stylesXml);
          modified = true;
        }
      }
      if (!meta.defaultFont && themeFonts.minor) {
        meta.defaultFont = themeFonts.minor;
      }

      const xmlPaths = Object.keys(zip.files).filter((p) =>
        /^word\/(document|header\d+|footer\d+|footnotes|endnotes)\.xml$/i.test(p)
      );

      for (const path of xmlPaths) {
        const entry = zip.file(path);
        if (!entry) continue;
        let xml = await entry.async("string");
        const orig = xml;

        if (/^word\/document\.xml$/i.test(path)) {
          // Inspect the document's section properties (first/default sectPr)
          const sectPrMatches = xml.match(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/gi) || [];
          const primarySect = sectPrMatches[0] || "";
          if (/<w:titlePg\b(?![^>]*w:val="(?:0|false)")/i.test(primarySect)) {
            meta.hasTitlePg = true;
          }
          if (/<w:headerReference\b[^>]*w:type="first"/i.test(primarySect)) {
            meta.hasFirstHeader = true;
          }
          if (/<w:footerReference\b[^>]*w:type="first"/i.test(primarySect)) {
            meta.hasFirstFooter = true;
          }
          const startMatch = primarySect.match(/<w:pgNumType\b[^>]*w:start="(\d+)"/i);
          if (startMatch) {
            const n = parseInt(startMatch[1], 10);
            if (!Number.isNaN(n) && n >= 0) meta.startPageNum = n;
          }
        }

        xml = unwrapWordSpecialWrappers(xml);
        xml = resolveThemeFontsInXml(xml, themeFonts);
        if (/^word\/document\.xml$/i.test(path)) {
          xml = normalizeDocumentXmlLayout(xml, defaultTabStop);
        }
        if (/^word\/(header|footer)\d+\.xml$/i.test(path)) {
          xml = tokenizeHeaderFooterPageFields(xml);
        }

        if (xml !== orig) {
          zip.file(path, xml);
          modified = true;
        }
      }

      const outBuf = modified ? await zip.generateAsync({ type: "arraybuffer" }) : arrayBuffer.slice(0);
      return { buffer: outBuf, meta };
    } catch (_) {
      return { buffer: arrayBuffer.slice(0), meta };
    }
  }

  function formatCssCounterValue(value, style) {
    const s = (style || "decimal").trim().toLowerCase();
    const n = Math.max(0, Math.floor(Number(value) || 0));
    if (s === "none") return "";
    if (s === "disc") return "•";
    if (s === "circle") return "◦";
    if (s === "square") return "▪";
    if (s === "decimal-leading-zero") return n < 10 ? `0${n}` : String(n);
    if (s === "lower-alpha" || s === "lower-latin") {
      if (n <= 0) return String(n);
      let v = n;
      let out = "";
      while (v > 0) {
        v--;
        out = String.fromCharCode(97 + (v % 26)) + out;
        v = Math.floor(v / 26);
      }
      return out;
    }
    if (s === "upper-alpha" || s === "upper-latin") {
      return formatCssCounterValue(n, "lower-alpha").toUpperCase();
    }
    if (s === "lower-roman" || s === "upper-roman") {
      if (n <= 0 || n > 3999) return String(n);
      const map = [
        [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"],
        [100, "c"], [90, "xc"], [50, "l"], [40, "xl"],
        [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
      ];
      let v = n;
      let out = "";
      for (const [num, sym] of map) {
        while (v >= num) {
          out += sym;
          v -= num;
        }
      }
      return s === "upper-roman" ? out.toUpperCase() : out;
    }
    return String(n);
  }

  function applyCounterSpec(spec, counters, isReset) {
    if (!spec || spec === "none") return;
    const tokens = spec.trim().split(/\s+/);
    let i = 0;
    while (i < tokens.length) {
      const name = tokens[i];
      if (!name || name === "none") {
        i++;
        continue;
      }
      let num = isReset ? 0 : 1;
      if (i + 1 < tokens.length && /^-?\d+$/.test(tokens[i + 1])) {
        num = parseInt(tokens[i + 1], 10);
        i += 2;
      } else {
        i += 1;
      }
      if (isReset) {
        counters.set(name, num);
      } else {
        counters.set(name, (counters.has(name) ? counters.get(name) : 0) + num);
      }
    }
  }

  function evalCssContentString(contentVal, counters) {
    if (!contentVal || contentVal === "none" || contentVal === "normal") return null;
    if (!/counters?\s*\(/i.test(contentVal)) return null;

    // Tokenize CSS content property: quoted strings + counter(name[, style]) + counters(name, sep[, style])
    const tokenRe = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|counters\s*\(\s*([^,\s)]+)\s*,\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')(?:\s*,\s*([^)]+))?\s*\)|counter\s*\(\s*([^,\s)]+)(?:\s*,\s*([^)]+))?\s*\)/gi;
    let out = "";
    let matched = false;
    let m;
    while ((m = tokenRe.exec(contentVal)) !== null) {
      matched = true;
      if (m[1] !== undefined) {
        out += m[1].replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16))).replace(/\\(.)/g, "$1");
      } else if (m[2] !== undefined) {
        out += m[2].replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16))).replace(/\\(.)/g, "$1");
      } else if (m[3] !== undefined) {
        const val = counters.has(m[3]) ? counters.get(m[3]) : 0;
        out += formatCssCounterValue(val, m[6] || "decimal");
      } else if (m[7] !== undefined) {
        const val = counters.has(m[7]) ? counters.get(m[7]) : 0;
        out += formatCssCounterValue(val, m[8] || "decimal");
      }
    }
    return matched ? out : null;
  }

  /**
   * Evaluates CSS counters (used by docx-preview for Word numbered lists like "1. Mục đích", "2. Yêu cầu")
   * across the whole document and pins the resolved static strings onto each element's ::before pseudo-element
   * so standalone per-section captures via modern-screenshot NEVER lose list numbers.
   */
  function materializeCssCounters(renderTarget, iframeDoc, iframeWin) {
    const counters = new Map();
    const cssRules = [];
    let uid = 0;

    const walker = iframeDoc.createTreeWalker(renderTarget, NodeFilter.SHOW_ELEMENT, null);
    let el = renderTarget;
    while (el) {
      const cs = iframeWin.getComputedStyle(el);
      if (cs.display !== "none") {
        applyCounterSpec(cs.counterReset, counters, true);
        applyCounterSpec(cs.counterIncrement, counters, false);

        const beforeCs = iframeWin.getComputedStyle(el, "::before");
        if (beforeCs && beforeCs.content && beforeCs.content !== "none" && beforeCs.content !== "normal") {
          applyCounterSpec(beforeCs.counterReset, counters, true);
          applyCounterSpec(beforeCs.counterIncrement, counters, false);

          const resolved = evalCssContentString(beforeCs.content, counters);
          if (resolved !== null) {
            const id = String(++uid);
            el.setAttribute("data-p2w-num", id);
            const escaped = resolved
              .replace(/\\/g, "\\\\")
              .replace(/"/g, '\\"')
              .replace(/\n/g, "\\A ");
            cssRules.push(`[data-p2w-num="${id}"]::before{content:"${escaped}" !important;}`);
          }
        }
      }
      el = walker.nextNode();
    }

    if (cssRules.length > 0) {
      const styleEl = iframeDoc.createElement("style");
      styleEl.textContent = cssRules.join("\n");
      iframeDoc.head.appendChild(styleEl);
    }
  }

  function replaceTokensInElement(rootEl, pageNum, totalPages) {
    const walker = rootEl.ownerDocument.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, null);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue) continue;
      if (node.nodeValue.includes(PAGE_NUM_TOKEN) || node.nodeValue.includes(NUM_PAGES_TOKEN)) {
        node.nodeValue = node.nodeValue
          .split(PAGE_NUM_TOKEN)
          .join(String(pageNum))
          .split(NUM_PAGES_TOKEN)
          .join(String(totalPages));
      }
    }
  }

  function preventTableRightOverflow(sec) {
    const secRect = sec.getBoundingClientRect();
    if (secRect.width < 100) return;

    const tables = Array.from(sec.querySelectorAll("table"));
    for (const tbl of tables) {
      // Only adjust top-level tables (skip nested tables)
      if (tbl.parentElement && tbl.parentElement.closest("table")) continue;
      const tblRect = tbl.getBoundingClientRect();
      const rightOverflow = tblRect.right - (secRect.right - 8);
      if (rightOverflow <= 2) continue;

      const availableLeft = tblRect.left - (secRect.left + 12);
      if (availableLeft >= rightOverflow) {
        // Slightly overhangs right margin (common with centered Word header tables) — shift left cleanly
        const shift = Math.ceil(rightOverflow);
        tbl.style.marginLeft = `${-shift}px`;
      } else {
        // Truly wider than page width — gently fit into page width so right-side text is never clipped
        const maxW = Math.max(200, secRect.width - 24);
        const scale = Math.min(1, maxW / tblRect.width);
        if (scale < 0.995) {
          tbl.style.transformOrigin = "top left";
          tbl.style.transform = `scale(${scale.toFixed(4)})`;
          const shiftLeft = Math.min(availableLeft, Math.max(0, tblRect.left - (secRect.left + 12)));
          if (shiftLeft > 0) tbl.style.marginLeft = `${-Math.floor(shiftLeft)}px`;
        }
      }
    }
  }

  async function captureSectionToCanvas(sec, iframe, scale = 2) {
    const rect = sec.getBoundingClientRect();
    const secW = Math.max(1, Math.ceil(rect.width));
    const secH = Math.max(1, Math.ceil(rect.height));

    // Ensure the isolated iframe viewport is larger than the section so nothing is clipped
    iframe.style.width = `${Math.max(1400, secW + 120)}px`;
    iframe.style.height = `${Math.max(2000, secH + 120)}px`;
    await new Promise((res) => requestAnimationFrame(() => res()));

    const hasText = (sec.innerText || "").trim().length > 0;
    const hasImg = sec.querySelectorAll("img, svg, canvas").length > 0;

    // Primary: native browser engine via modern-screenshot (preserves justify, CSS counters, tabs, tables)
    if (window.modernScreenshot && typeof window.modernScreenshot.domToCanvas === "function") {
      try {
        const canvas = await window.modernScreenshot.domToCanvas(sec, {
          scale,
          width: secW,
          height: secH,
          backgroundColor: "#ffffff",
          features: { removeControlCharacter: true },
        });
        if (canvas && canvas.width >= 10 && canvas.height >= 10) {
          if ((!hasText && !hasImg) || !isSliceMostlyBlank(canvas)) {
            return canvas;
          }
        }
      } catch (_) {
        // Fall through to html2canvas fallback
      }
    }

    // Fallback: html2canvas
    if (typeof window.html2canvas === "function") {
      return await window.html2canvas(sec, {
        scale,
        width: secW,
        height: secH,
        windowWidth: secW,
        windowHeight: secH,
        backgroundColor: "#ffffff",
        useCORS: true,
        allowTaint: false,
        logging: false,
        scrollX: 0,
        scrollY: 0,
      });
    }

    throw new Error("Không tìm thấy thư viện xuất trang Word thành hình ảnh.");
  }

  async function appendDocxPagesToPdf(mergedPdfDoc, arrayBuffer) {
    if (!window.DocxPreview || typeof window.DocxPreview.renderAsync !== "function") {
      throw new Error("Thư viện đọc file Word (docx-preview) chưa tải xong. Vui lòng kiểm tra mạng và tải lại trang.");
    }
    if (
      !(window.modernScreenshot && typeof window.modernScreenshot.domToCanvas === "function") &&
      typeof window.html2canvas !== "function"
    ) {
      throw new Error("Thư viện chuyển trang Word sang PDF chưa tải xong. Vui lòng kiểm tra mạng và tải lại trang.");
    }

    // 1. Clean OOXML wrappers (smartTag/customXml/ins/del) & tokenize dynamic PAGE fields
    const { buffer: cleanBuffer, meta } = await preprocessDocxBuffer(arrayBuffer);

    // 2. Mount an isolated iframe so NONE of our app's styles.css (line-height, font, dark mode, box-sizing) leak in
    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.cssText =
      "position:fixed;left:-20000px;top:0;width:1400px;height:2400px;border:0;background:#ffffff;opacity:1;pointer-events:none;z-index:-1;";
    document.body.appendChild(iframe);

    let pagesAdded = 0;
    try {
      const iframeDoc = iframe.contentDocument;
      const iframeWin = iframe.contentWindow;
      const safeDefaultFont = (meta.defaultFont || "").replace(/["'<>\\;{}]/g, "").trim();
      const baseFontCss = safeDefaultFont
        ? `font-family:"${safeDefaultFont}",serif;`
        : "";
      iframeDoc.open();
      iframeDoc.write(
        '<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>' +
          `html,body{margin:0;padding:0;background:#ffffff;color:#000000;${baseFontCss}}` +
          ".docx-wrapper{background:#ffffff !important;padding:0 !important;margin:0 !important;align-items:flex-start !important;}" +
          "section.docx{box-shadow:none !important;margin:0 !important;background:#ffffff !important;overflow:visible !important;}" +
          "</style></head><body><div id=\"docxRenderRoot\"></div></body></html>"
      );
      iframeDoc.close();

      const renderTarget = iframeDoc.getElementById("docxRenderRoot");

      await window.DocxPreview.renderAsync(cleanBuffer, renderTarget, iframeDoc.head, {
        className: "docx",
        inWrapper: true,
        ignoreWidth: false,
        ignoreHeight: false,
        ignoreFonts: false,
        breakPages: true,
        ignoreLastRenderedPageBreak: false,
        experimental: true,
        trimXmlDeclaration: true,
        useBase64URL: true,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        renderEndnotes: true,
      });

      // Wait for fonts, embedded images, and experimental tab-stop layout pass
      if (iframeDoc.fonts && iframeDoc.fonts.ready) {
        await iframeDoc.fonts.ready.catch(() => {});
      }
      const imgs = Array.from(renderTarget.querySelectorAll("img"));
      await Promise.all(
        imgs.map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise((res) => {
                img.onload = res;
                img.onerror = res;
                setTimeout(res, 2500);
              })
        )
      );
      await new Promise((res) => setTimeout(res, 100));

      // Materialize Word numbered list CSS counters across the entire document BEFORE per-section capture
      materializeCssCounters(renderTarget, iframeDoc, iframeWin);

      let sections = Array.from(renderTarget.querySelectorAll("section.docx")).filter((sec) => {
        const r = sec.getBoundingClientRect();
        return r.width >= 10 && r.height >= 10;
      });
      if (sections.length === 0) {
        sections = [renderTarget];
      }

      const CAPTURE_SCALE = 2;
      const totalWordSections = sections.length;

      for (let secIdx = 0; secIdx < sections.length; secIdx++) {
        const sec = sections[secIdx];

        // Honor Word's differentFirstPageHeaderFooter (<w:titlePg/>)
        if (secIdx === 0 && meta.hasTitlePg) {
          if (!meta.hasFirstHeader) {
            sec.querySelectorAll("header").forEach((h) => {
              h.style.visibility = "hidden";
            });
          }
          if (!meta.hasFirstFooter) {
            sec.querySelectorAll("footer").forEach((f) => {
              f.style.visibility = "hidden";
            });
          }
        }

        // Fill dynamic PAGE / NUMPAGES tokens for this page
        replaceTokensInElement(sec, meta.startPageNum + secIdx, totalWordSections);

        // Keep wide/centered tables inside the page boundary so right-side text is never clipped
        preventTableRightOverflow(sec);

        const rect = sec.getBoundingClientRect();
        if (rect.width < 10 || rect.height < 10) continue;

        // A4 Portrait at 96dpi is ~794px wide; A4 Landscape is ~1123px wide
        const isLandscape = rect.width > 950 || (rect.width > rect.height * 1.08 && rect.height > 420);
        const pageW = isLandscape ? 841.89 : 595.28;
        const pageH = isLandscape ? 595.28 : 841.89;

        const canvas = await captureSectionToCanvas(sec, iframe, CAPTURE_SCALE);
        if (!canvas || canvas.width < 10 || canvas.height < 10) continue;

        const idealSliceH = Math.round(canvas.width * (pageH / pageW));

        // When Word already split the document into per-page sections (lastRenderedPageBreak / pageBreak),
        // minor browser-vs-Word line-height differences (~5-18%) should stay cleanly on 1 A4 page
        // instead of creating ugly 1-2 line orphan pages that also desync printed page numbers.
        const singlePageRatioLimit = totalWordSections > 1 ? 1.28 : 1.05;

        if (canvas.height <= idealSliceH * singlePageRatioLimit) {
          // Fits cleanly on a single A4 page (uniformly fit without clipping any bottom text)
          const jpgBytes = await canvasToJpegBytes(canvas, 0.92);
          const jpgImg = await mergedPdfDoc.embedJpg(jpgBytes);
          const pdfPage = mergedPdfDoc.addPage([pageW, pageH]);
          const fitScale = Math.min(pageW / canvas.width, pageH / canvas.height);
          const drawW = canvas.width * fitScale;
          const drawH = canvas.height * fitScale;
          const x = (pageW - drawW) / 2;
          const y = pageH - drawH;
          pdfPage.drawImage(jpgImg, { x, y, width: drawW, height: drawH });
          pagesAdded++;
        } else {
          // Continuous multi-page section (e.g. DOCX without lastRenderedPageBreak):
          // Preserve real top & bottom margins on every sliced page and NEVER truncate bottom lines.
          const cs = iframeWin.getComputedStyle(sec);
          const rawPadTop = parseFloat(cs.paddingTop) || 56;
          const rawPadBottom = parseFloat(cs.paddingBottom) || 56;
          const marginTopPx = Math.min(Math.round(idealSliceH * 0.16), Math.max(48, Math.round(rawPadTop * CAPTURE_SCALE)));
          const marginBottomPx = Math.min(Math.round(idealSliceH * 0.16), Math.max(48, Math.round(rawPadBottom * CAPTURE_SCALE)));

          let curY = 0;
          let sliceIndex = 0;
          while (curY < canvas.height - 4) {
            const destY = sliceIndex === 0 ? 0 : marginTopPx;
            const maxChunkH = Math.max(200, idealSliceH - destY - marginBottomPx);
            const remaining = canvas.height - curY;

            let nextY;
            if (remaining <= maxChunkH) {
              nextY = canvas.height;
            } else {
              nextY = findSmartRowCut(
                canvas,
                curY + maxChunkH,
                curY + Math.round(maxChunkH * 0.65)
              );
              if (nextY <= curY + 20) nextY = curY + maxChunkH;
            }

            const chunkH = Math.max(1, nextY - curY);
            const sliceCanvas = document.createElement("canvas");
            sliceCanvas.width = canvas.width;
            sliceCanvas.height = idealSliceH;
            const sCtx = sliceCanvas.getContext("2d");
            sCtx.fillStyle = "#ffffff";
            sCtx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);
            sCtx.drawImage(canvas, 0, curY, canvas.width, chunkH, 0, destY, canvas.width, chunkH);

            // Only skip an overflow sliver if it is truly blank white space (padding-bottom tail)
            if (sliceIndex > 0 && isSliceMostlyBlank(sliceCanvas)) {
              curY = nextY;
              sliceIndex++;
              continue;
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
      iframe.remove();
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
