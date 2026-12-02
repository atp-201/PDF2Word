/**
 * docx-builder.js
 * Generates Microsoft Word (.docx) files following Vietnamese official document
 * formatting (Nghị định 30/2020/NĐ-CP):
 * - A4 Portrait margins: Top 2cm, Bottom 2cm, Left 3cm, Right 1.5cm
 * - Default Font: Times New Roman, 14pt, Justified body (centered headings)
 * - Top-center page numbers (blank on Page 1, "2" on Page 2) with automatic
 *   non-continuous Word sections when a PDF contains multiple merged documents
 * - Native Word Footnotes (FootnoteReferenceRun) for Ghi chú / Chú thích / (*) / [1] / [^note]
 * - Native Word Tables & automatic Landscape A4 sections for wide tables
 */

(function (global) {
  "use strict";

  function sanitizeXmlText(str) {
    if (!str) return "";
    return String(str).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFE\uFFFF]/g, "");
  }

  function mapAlignment(docx, align, defaultBodyAlign) {
    switch (align) {
      case "center":
        return docx.AlignmentType.CENTER;
      case "right":
        return docx.AlignmentType.RIGHT;
      case "justify":
        return docx.AlignmentType.JUSTIFIED;
      case "left":
        return defaultBodyAlign;
      default:
        return defaultBodyAlign;
    }
  }

  function resolveDefaultBodyAlignment(docx, pref) {
    if (pref === "center") return docx.AlignmentType.CENTER;
    if (pref === "left") return docx.AlignmentType.LEFT;
    return docx.AlignmentType.JUSTIFIED;
  }

  function mapHeading(docx, level) {
    if (level === 1) return docx.HeadingLevel.HEADING_1;
    if (level === 2) return docx.HeadingLevel.HEADING_2;
    if (level === 3) return docx.HeadingLevel.HEADING_3;
    return undefined;
  }

  /* -------------------- Footnote Extraction & Inline Parsing -------------------- */

  function registerFootnote(docx, footnoteState, noteText, fontFamily) {
    const clean = sanitizeXmlText(noteText).trim();
    if (!clean) return null;
    const id = footnoteState.nextId++;
    footnoteState.map[id] = {
      children: [
        new docx.Paragraph({
          alignment: docx.AlignmentType.JUSTIFIED,
          spacing: { after: 60, line: 240 },
          children: [
            new docx.TextRun({
              text: " " + clean,
              font: fontFamily,
              size: 20, // 10pt standard Word footnote size
            }),
          ],
        }),
      ],
    };
    return id;
  }

  /**
   * Detect footnote definition paragraphs at the bottom of a page:
   * - "Ghi chú: ..." / "Chú thích: ..."
   * - "(*) ..." / "(**) ..."
   * - "[1] ..." / "[2] ..."
   * - "¹ ..." / "² ..."
   */
  function parseFootnoteDefinition(text) {
    const t = String(text || "").trim();
    if (!t) return null;

    let m = t.match(/^(?:Ghi\s+ch[úu]|Ch[úu]\s+th[íi]ch)\s*:\s*(.+)$/is);
    if (m) return { marker: null, content: m[1].trim() };

    m = t.match(/^(\(\*+\))\s*(.+)$/s);
    if (m) return { marker: m[1], content: m[2].trim() };

    m = t.match(/^(\[\d{1,2}\])\s+(.+)$/s);
    if (m) return { marker: m[1], content: m[2].trim() };

    m = t.match(/^([¹²³⁴⁵⁶⁷⁸⁹]+)\s*(.+)$/s);
    if (m) return { marker: m[1], content: m[2].trim() };

    return null;
  }

  /**
   * Separate bottom footnote paragraphs from body paragraphs and return
   * { bodyItems, bottomFootnotes: [{ marker, id }] }
   */
  function separateBottomFootnotes(docx, paragraphs, footnoteState, fontFamily) {
    if (!Array.isArray(paragraphs) || paragraphs.length === 0) {
      return { bodyItems: [], bottomFootnotes: [] };
    }

    const items = paragraphs.map((p) => ({ ...p }));
    const extracted = [];

    // Scan trailing paragraphs (up to 6 at bottom of page) for footnote definitions
    let idx = items.length - 1;
    let checked = 0;
    while (idx >= 0 && checked < 6) {
      const def = parseFootnoteDefinition(items[idx].text);
      if (def && def.content) {
        extracted.unshift(def);
        items.splice(idx, 1);
        idx--;
        checked++;
      } else {
        break;
      }
    }

    const bottomFootnotes = [];
    for (const def of extracted) {
      const id = registerFootnote(docx, footnoteState, def.content, fontFamily);
      if (id !== null) {
        bottomFootnotes.push({ marker: def.marker, id, attached: false });
      }
    }

    return { bodyItems: items, bottomFootnotes };
  }

  /**
   * Build TextRun / FootnoteReferenceRun children for a string, supporting:
   * - Inline manual footnote syntax: [^Nội dung ghi chú]
   * - Automatic matching of bottom footnote markers: (*), [1], ¹
   */
  function buildRunsWithFootnotes(docx, text, runStyle, footnoteState, bottomFootnotes) {
    const safe = sanitizeXmlText(text);
    if (!safe) return [];

    // Replace inline [^note] syntax first into tokens
    const parts = [];
    const inlineRegex = /\[\^([^\]]+)\]/g;
    let lastIndex = 0;
    let match;

    while ((match = inlineRegex.exec(safe)) !== null) {
      if (match.index > lastIndex) {
        parts.push({ type: "text", value: safe.slice(lastIndex, match.index) });
      }
      const fnId = registerFootnote(docx, footnoteState, match[1], runStyle.font);
      if (fnId !== null) {
        parts.push({ type: "footnote", id: fnId });
      }
      lastIndex = inlineRegex.lastIndex;
    }
    if (lastIndex < safe.length) {
      parts.push({ type: "text", value: safe.slice(lastIndex) });
    }

    // Match unattached bottom footnote markers (e.g. (*), [1], ¹) inside text chunks
    let expanded = parts;
    for (const bf of bottomFootnotes) {
      if (!bf.marker || bf.attached) continue;
      const nextExpanded = [];
      for (const part of expanded) {
        if (part.type !== "text" || bf.attached) {
          nextExpanded.push(part);
          continue;
        }
        const pos = part.value.indexOf(bf.marker);
        if (pos !== -1) {
          const before = part.value.slice(0, pos);
          const after = part.value.slice(pos + bf.marker.length);
          if (before) nextExpanded.push({ type: "text", value: before });
          nextExpanded.push({ type: "footnote", id: bf.id });
          if (after) nextExpanded.push({ type: "text", value: after });
          bf.attached = true;
        } else {
          nextExpanded.push(part);
        }
      }
      expanded = nextExpanded;
    }

    const runs = [];
    for (const part of expanded) {
      if (part.type === "footnote") {
        runs.push(new docx.FootnoteReferenceRun(part.id));
      } else if (part.value) {
        runs.push(
          new docx.TextRun({
            text: part.value,
            bold: Boolean(runStyle.bold),
            italics: Boolean(runStyle.italics),
            font: runStyle.font,
            size: runStyle.size,
          })
        );
      }
    }
    return runs;
  }

  /* -------------------- Paragraph Builders -------------------- */

  function buildParagraphsFromPlainText(docx, text, fontFamily, baseSizePt, defaultBodyAlign, footnoteState, emptyPlaceholder = true) {
    const clean = sanitizeXmlText(text).replace(/\r\n/g, "\n").trim();
    if (!clean) {
      if (!emptyPlaceholder) return [];
      return [
        new docx.Paragraph({
          alignment: defaultBodyAlign,
          children: [
            new docx.TextRun({
              text: "(Trang trống)",
              italics: true,
              color: "888888",
              font: fontFamily,
              size: Math.round(baseSizePt * 2),
            }),
          ],
          spacing: { after: 120 },
        }),
      ];
    }

    const rawBlocks = clean.split(/\n{2,}/).map((b) => ({ text: b }));
    const { bodyItems, bottomFootnotes } = separateBottomFootnotes(docx, rawBlocks, footnoteState, fontFamily);

    const halfPt = Math.round(baseSizePt * 2);
    const result = [];

    bodyItems.forEach((item, blockIdx) => {
      const lines = item.text.split("\n");
      const runs = [];

      lines.forEach((line, idx) => {
        const cleanedLine = line.trimEnd();
        if (idx > 0) {
          runs.push(new docx.TextRun({ break: 1, font: fontFamily, size: halfPt }));
        }
        runs.push(
          ...buildRunsWithFootnotes(
            docx,
            cleanedLine,
            { font: fontFamily, size: halfPt, bold: false, italics: false },
            footnoteState,
            bottomFootnotes
          )
        );
      });

      // Attach any remaining unanchored bottom footnotes (e.g. "Ghi chú: ...") to the last body paragraph
      if (blockIdx === bodyItems.length - 1) {
        for (const bf of bottomFootnotes) {
          if (!bf.attached) {
            runs.push(new docx.FootnoteReferenceRun(bf.id));
            bf.attached = true;
          }
        }
      }

      result.push(
        new docx.Paragraph({
          alignment: defaultBodyAlign,
          children: runs,
          spacing: { after: 120, line: 276 },
        })
      );
    });

    // Edge case: page contained ONLY footnote lines
    const dangling = bottomFootnotes.filter((bf) => !bf.attached);
    if (dangling.length > 0) {
      const runs = [new docx.TextRun({ text: "Ghi chú", italics: true, font: fontFamily, size: halfPt })];
      dangling.forEach((bf) => {
        runs.push(new docx.FootnoteReferenceRun(bf.id));
        bf.attached = true;
      });
      result.push(new docx.Paragraph({ alignment: defaultBodyAlign, children: runs, spacing: { after: 120 } }));
    }

    return result;
  }

  function buildParagraphsFromStructured(docx, paragraphs, fontFamily, baseSizePt, defaultBodyAlign, footnoteState, emptyPlaceholder = true) {
    if (!paragraphs || paragraphs.length === 0) {
      return buildParagraphsFromPlainText(docx, "", fontFamily, baseSizePt, defaultBodyAlign, footnoteState, emptyPlaceholder);
    }

    const { bodyItems, bottomFootnotes } = separateBottomFootnotes(docx, paragraphs, footnoteState, fontFamily);
    const children = [];

    bodyItems.forEach((para, pIdx) => {
      const heading = mapHeading(docx, para.heading);
      const alignment = mapAlignment(docx, para.alignment, defaultBodyAlign);

      let runs = [];
      if (Array.isArray(para.runs) && para.runs.length > 0) {
        for (const run of para.runs) {
          const safeText = sanitizeXmlText(run.text);
          if (!safeText) continue;

          let pt = baseSizePt;
          if (para.heading === 1) pt = Math.max(baseSizePt + 2, 16);
          else if (para.heading === 2) pt = Math.max(baseSizePt + 1, 15);
          else if (para.heading === 3) pt = baseSizePt;

          runs.push(
            ...buildRunsWithFootnotes(
              docx,
              safeText,
              {
                font: fontFamily,
                size: Math.round(pt * 2),
                bold: Boolean(run.bold || para.heading),
                italics: Boolean(run.italics),
              },
              footnoteState,
              bottomFootnotes
            )
          );
        }
      } else {
        const safeText = sanitizeXmlText(para.text || "");
        if (safeText) {
          let pt = baseSizePt;
          if (para.heading === 1) pt = Math.max(baseSizePt + 2, 16);
          else if (para.heading === 2) pt = Math.max(baseSizePt + 1, 15);
          else if (para.heading === 3) pt = baseSizePt;

          runs.push(
            ...buildRunsWithFootnotes(
              docx,
              safeText,
              {
                font: fontFamily,
                size: Math.round(pt * 2),
                bold: Boolean(para.bold || para.heading),
                italics: Boolean(para.italics),
              },
              footnoteState,
              bottomFootnotes
            )
          );
        }
      }

      if (pIdx === bodyItems.length - 1) {
        for (const bf of bottomFootnotes) {
          if (!bf.attached) {
            runs.push(new docx.FootnoteReferenceRun(bf.id));
            bf.attached = true;
          }
        }
      }

      if (runs.length === 0) return;

      children.push(
        new docx.Paragraph({
          heading,
          alignment,
          children: runs,
          spacing: {
            before: para.heading ? 180 : 0,
            after: para.heading ? 110 : 120,
            line: 276,
          },
        })
      );
    });

    const dangling = bottomFootnotes.filter((bf) => !bf.attached);
    if (dangling.length > 0) {
      const runs = [new docx.TextRun({ text: "Ghi chú", italics: true, font: fontFamily, size: Math.round(baseSizePt * 2) })];
      dangling.forEach((bf) => {
        runs.push(new docx.FootnoteReferenceRun(bf.id));
        bf.attached = true;
      });
      children.push(new docx.Paragraph({ alignment: defaultBodyAlign, children: runs, spacing: { after: 120 } }));
    }

    if (children.length === 0) {
      return buildParagraphsFromPlainText(docx, "", fontFamily, baseSizePt, defaultBodyAlign, footnoteState, emptyPlaceholder);
    }

    return children;
  }

  /* -------------------- Word Table Builder -------------------- */

  function buildWordTable(docx, tableData, fontFamily, baseSizePt, isLandscape, footnoteState) {
    const rowsData = tableData.rows || [];
    if (!rowsData.length) return null;

    const numCols = Math.max(1, ...rowsData.map((r) => r.length));
    // Usable printable width in twips:
    // A4 Landscape (16838 - 1134 left - 850 right = 14854); A4 Portrait (11906 - 1701 left - 850 right = 9355)
    const totalWidthDxa = isLandscape ? 14850 : 9350;

    const colWidthsPct =
      Array.isArray(tableData.colWidthsPct) && tableData.colWidthsPct.length === numCols
        ? tableData.colWidthsPct
        : Array(numCols).fill(100 / numCols);

    const pctSum = colWidthsPct.reduce((s, v) => s + v, 0) || 100;
    const colWidthsDxa = colWidthsPct.map((pct) => Math.max(450, Math.round((pct / pctSum) * totalWidthDxa)));

    // Wide multi-column tables slightly compact for readability while respecting NĐ30 (11–13pt)
    const tableFontPt = numCols >= 6 ? Math.max(11, baseSizePt - 2) : Math.max(12, baseSizePt - 1);
    const halfPt = Math.round(tableFontPt * 2);

    const thinBorder = {
      style: docx.BorderStyle.SINGLE,
      size: 4,
      color: "444444",
    };

    const tableRows = rowsData.map((rowCells, rIdx) => {
      const isHeaderRow = rIdx === 0;

      const cells = [];
      for (let cIdx = 0; cIdx < numCols; cIdx++) {
        const rawCell = sanitizeXmlText(rowCells[cIdx] || "").replace(/\r\n/g, "\n").trim();
        const cellLines = rawCell ? rawCell.split("\n") : [""];

        const isNarrowCol = colWidthsPct[cIdx] <= 10;
        const align =
          isHeaderRow || (isNarrowCol && rawCell.length <= 16)
            ? docx.AlignmentType.CENTER
            : docx.AlignmentType.LEFT;

        const cellParagraphs = cellLines.map(
          (lineText, lIdx) =>
            new docx.Paragraph({
              alignment: align,
              spacing: { before: lIdx === 0 ? 20 : 40, after: 40, line: 240 },
              children: buildRunsWithFootnotes(
                docx,
                lineText.trim(),
                { font: fontFamily, size: halfPt, bold: isHeaderRow, italics: false },
                footnoteState,
                []
              ),
            })
        );

        cells.push(
          new docx.TableCell({
            width: { size: colWidthsDxa[cIdx], type: docx.WidthType.DXA },
            verticalAlign: docx.VerticalAlign.CENTER,
            shading: isHeaderRow
              ? { fill: "F1F5F9", type: docx.ShadingType.CLEAR, color: "auto" }
              : undefined,
            margins: { top: 75, bottom: 75, left: 100, right: 100 },
            children: cellParagraphs,
          })
        );
      }

      return new docx.TableRow({
        tableHeader: isHeaderRow,
        cantSplit: false,
        children: cells,
      });
    });

    return new docx.Table({
      width: { size: totalWidthDxa, type: docx.WidthType.DXA },
      columnWidths: colWidthsDxa,
      borders: {
        top: thinBorder,
        bottom: thinBorder,
        left: thinBorder,
        right: thinBorder,
        insideHorizontal: thinBorder,
        insideVertical: thinBorder,
      },
      rows: tableRows,
    });
  }

  /* -------------------- Header (NĐ 30 Top-Center Page Numbering) -------------------- */

  function buildSectionHeaders(docx, fontFamily, hideFirstPageNumber) {
    const centeredPageNumHeader = new docx.Header({
      children: [
        new docx.Paragraph({
          alignment: docx.AlignmentType.CENTER,
          children: [
            new docx.TextRun({
              children: [docx.PageNumber.CURRENT],
              font: fontFamily,
              size: 26, // 13pt Times New Roman đứng, đặt giữa lề trên (chuẩn Nghị định 30)
            }),
          ],
        }),
      ],
    });

    if (hideFirstPageNumber) {
      return {
        first: new docx.Header({
          children: [new docx.Paragraph("")], // Trang 1 để trống
        }),
        default: centeredPageNumHeader, // Trang 2 trở đi đánh số 2, 3... ở trên giữa
      };
    }

    return {
      default: centeredPageNumHeader,
    };
  }

  function buildEmbeddedImageParagraph(docx, img, isLandscape) {
    if (!img || !img.bytes || !img.width || !img.height) return null;
    const maxW = isLandscape ? 640 : 465; // fits comfortably inside NĐ30 A4 margins
    const maxH = isLandscape ? 380 : 430;
    const ratio = Math.min(1, maxW / img.width, maxH / img.height);
    const targetW = Math.max(40, Math.round(img.width * ratio));
    const targetH = Math.max(30, Math.round(img.height * ratio));

    return new docx.Paragraph({
      alignment: docx.AlignmentType.CENTER,
      spacing: { before: 120, after: 140 },
      children: [
        new docx.ImageRun({
          type: "jpg",
          data: img.bytes,
          transformation: {
            width: targetW,
            height: targetH,
          },
        }),
      ],
    });
  }

  function buildPageChildren(docx, page, options, isLandscape, defaultBodyAlign, footnoteState) {
    const fontFamily = options.fontFamily || "Times New Roman";
    const baseSizePt = Number(options.fontSizePt) || 14;
    const includeImage = Boolean(options.includeImage);
    const keepEmbeddedImages = options.keepEmbeddedImages !== false;
    const embeddedImages =
      keepEmbeddedImages && Array.isArray(page.embeddedImages) ? page.embeddedImages : [];
    const items = [];

    if (includeImage && page.imageBytes && page.imageWidth && page.imageHeight) {
      const maxDisplayWidth = isLandscape ? 720 : 520;
      const ratio = Math.min(1, maxDisplayWidth / page.imageWidth);
      items.push(
        new docx.Paragraph({
          alignment: docx.AlignmentType.CENTER,
          spacing: { after: 160 },
          children: [
            new docx.ImageRun({
              type: "jpg",
              data: page.imageBytes,
              transformation: {
                width: Math.round(page.imageWidth * ratio),
                height: Math.round(page.imageHeight * ratio),
              },
            }),
          ],
        })
      );
    }

    if (page.table && Array.isArray(page.table.rows) && page.table.rows.length > 0) {
      if (typeof page.editedHeaderText === "string") {
        items.push(
          ...buildParagraphsFromPlainText(
            docx,
            page.editedHeaderText,
            fontFamily,
            baseSizePt,
            docx.AlignmentType.CENTER,
            footnoteState,
            false
          )
        );
      } else if (page.headerParagraphs && page.headerParagraphs.length > 0) {
        items.push(
          ...buildParagraphsFromStructured(
            docx,
            page.headerParagraphs,
            fontFamily,
            baseSizePt,
            docx.AlignmentType.CENTER,
            footnoteState,
            false
          )
        );
      }

      const wordTable = buildWordTable(docx, page.table, fontFamily, baseSizePt, isLandscape, footnoteState);
      if (wordTable) items.push(wordTable);

      if (typeof page.editedFooterText === "string") {
        items.push(
          ...buildParagraphsFromPlainText(
            docx,
            page.editedFooterText,
            fontFamily,
            baseSizePt,
            defaultBodyAlign,
            footnoteState,
            false
          )
        );
      } else if (page.footerParagraphs && page.footerParagraphs.length > 0) {
        items.push(
          ...buildParagraphsFromStructured(
            docx,
            page.footerParagraphs,
            fontFamily,
            baseSizePt,
            defaultBodyAlign,
            footnoteState,
            false
          )
        );
      }
    } else if (!page.isEdited && embeddedImages.length > 0 && Array.isArray(page.paragraphs)) {
      // Interleave extracted PDF images and structured paragraphs in exact top-to-bottom PDF order
      const sortedImgs = [...embeddedImages].sort((a, b) => (b.topY || 0) - (a.topY || 0));
      let imgCursor = 0;

      // Flush images placed above each paragraph chunk
      const emitImgBeforeY = (paraTopY) => {
        while (imgCursor < sortedImgs.length && (sortedImgs[imgCursor].topY || 0) > paraTopY) {
          const imgPara = buildEmbeddedImageParagraph(docx, sortedImgs[imgCursor], isLandscape);
          if (imgPara) items.push(imgPara);
          imgCursor++;
        }
      };

      // Group consecutive paragraphs that have no intervening image so footnote handling stays intact
      const paraGroups = [];
      let curGroup = [];
      for (const p of page.paragraphs) {
        const pTopY = typeof p.topY === "number" ? p.topY : typeof p.lastY === "number" ? p.lastY : 0;
        const hasImgAbove = imgCursor < sortedImgs.length && (sortedImgs[imgCursor].topY || 0) > pTopY;
        if (hasImgAbove) {
          if (curGroup.length > 0) {
            paraGroups.push({ type: "paras", list: curGroup });
            curGroup = [];
          }
          while (imgCursor < sortedImgs.length && (sortedImgs[imgCursor].topY || 0) > pTopY) {
            paraGroups.push({ type: "img", img: sortedImgs[imgCursor] });
            imgCursor++;
          }
        }
        curGroup.push(p);
      }
      if (curGroup.length > 0) {
        paraGroups.push({ type: "paras", list: curGroup });
      }
      while (imgCursor < sortedImgs.length) {
        paraGroups.push({ type: "img", img: sortedImgs[imgCursor] });
        imgCursor++;
      }

      for (const grp of paraGroups) {
        if (grp.type === "img") {
          const imgPara = buildEmbeddedImageParagraph(docx, grp.img, isLandscape);
          if (imgPara) items.push(imgPara);
        } else {
          items.push(
            ...buildParagraphsFromStructured(
              docx,
              grp.list,
              fontFamily,
              baseSizePt,
              defaultBodyAlign,
              footnoteState,
              false
            )
          );
        }
      }

      // Suppress unused warning on helper
      void emitImgBeforeY;
    } else {
      const pageParagraphs = page.isEdited
        ? buildParagraphsFromPlainText(
            docx,
            page.editedText,
            fontFamily,
            baseSizePt,
            defaultBodyAlign,
            footnoteState,
            embeddedImages.length === 0
          )
        : buildParagraphsFromStructured(
            docx,
            page.paragraphs,
            fontFamily,
            baseSizePt,
            defaultBodyAlign,
            footnoteState,
            embeddedImages.length === 0
          );

      items.push(...pageParagraphs);

      // Keep extracted images even if the user edited the page's text
      if (embeddedImages.length > 0) {
        for (const img of embeddedImages) {
          const imgPara = buildEmbeddedImageParagraph(docx, img, isLandscape);
          if (imgPara) items.push(imgPara);
        }
      }
    }

    return items;
  }

  /**
   * Partition pages into Word sections so both orientation changes AND non-continuous
   * sub-document page numbering (e.g. merged PDF with [3, blank(1), 2] or [blank(1), 2, blank(1), 2])
   * are preserved accurately without forcing continuous numbering across merged files.
   */
  function groupPagesIntoSections(pages) {
    const groups = [];

    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      const orient = page.orientation === "landscape" ? "landscape" : "portrait";
      const det = typeof page.detectedPageNumber === "number" ? page.detectedPageNumber : null;

      if (groups.length === 0) {
        const startNumber = det !== null && det >= 2 ? det : 1;
        const titlePage = startNumber === 1;
        groups.push({
          orientation: orient,
          startNumber,
          titlePage,
          expectedNext: startNumber + 1,
          prevHadNumber: det !== null,
          pages: [page],
        });
        continue;
      }

      const cur = groups[groups.length - 1];
      const orientChanged = orient !== cur.orientation;
      const explicitNonContinuous = det !== null && det !== cur.expectedNext;
      // An unnumbered page right after a numbered page indicates a new sub-document starting at Page 1
      const restartedAtBlankPage1 = det === null && cur.prevHadNumber;

      if (orientChanged || explicitNonContinuous || restartedAtBlankPage1) {
        let startNumber;
        let titlePage;

        if (det !== null && det >= 2) {
          startNumber = det;
          titlePage = false;
        } else {
          startNumber = 1;
          titlePage = true;
        }

        groups.push({
          orientation: orient,
          startNumber,
          titlePage,
          expectedNext: startNumber + 1,
          prevHadNumber: det !== null,
          pages: [page],
        });
      } else {
        cur.pages.push(page);
        cur.expectedNext += 1;
        cur.prevHadNumber = det !== null;
      }
    }

    return groups;
  }

  /**
   * Build the complete .docx Blob
   */
  async function generateDocxBlob(pages, options) {
    const docx = global.docx;
    if (!docx || !docx.Document || !docx.Packer) {
      throw new Error("Thư viện tạo file Word (docx) chưa tải xong. Vui lòng kiểm tra kết nối mạng và tải lại trang.");
    }

    const fontFamily = options.fontFamily || "Times New Roman";
    const baseSizePt = Number(options.fontSizePt) || 14;
    const defaultBodyAlign = resolveDefaultBodyAlignment(docx, options.bodyAlignment || "justify");
    const insertPageBreaks = options.pageBreak !== false;

    const footnoteState = {
      nextId: 1,
      map: {},
    };

    const groups = groupPagesIntoSections(pages);

    const sections = groups.map((group) => {
      const isLandscape = group.orientation === "landscape";
      const children = [];

      group.pages.forEach((page, idx) => {
        if (idx > 0 && insertPageBreaks) {
          children.push(
            new docx.Paragraph({
              children: [new docx.PageBreak()],
            })
          );
        }
        children.push(...buildPageChildren(docx, page, options, isLandscape, defaultBodyAlign, footnoteState));
      });

      return {
        properties: {
          titlePage: group.titlePage,
          page: {
            size: {
              width: 11906, // A4 210mm
              height: 16838, // A4 297mm
              orientation: isLandscape ? docx.PageOrientation.LANDSCAPE : docx.PageOrientation.PORTRAIT,
            },
            margin: isLandscape
              ? { top: 1134, bottom: 1134, left: 1134, right: 850, header: 567, footer: 567 }
              : {
                  // Chuẩn Nghị định 30/2020/NĐ-CP cho A4 dọc: Trên 2cm, Dưới 2cm, Trái 3cm, Phải 1.5cm
                  top: 1134,
                  bottom: 1134,
                  left: 1701,
                  right: 850,
                  header: 567,
                  footer: 567,
                },
            pageNumbers: {
              start: group.startNumber,
            },
          },
        },
        headers: buildSectionHeaders(docx, fontFamily, group.titlePage),
        children,
      };
    });

    const docConfig = {
      creator: "PDF2Word OCR",
      title: sanitizeXmlText(options.title || "Converted Document"),
      description: "Converted from PDF to Word (.docx) following Vietnamese A4 Nghị định 30 standard",
      styles: {
        default: {
          document: {
            run: {
              font: fontFamily,
              size: Math.round(baseSizePt * 2),
            },
          },
        },
      },
      sections,
    };

    if (Object.keys(footnoteState.map).length > 0) {
      docConfig.footnotes = footnoteState.map;
    }

    const doc = new docx.Document(docConfig);
    return docx.Packer.toBlob(doc);
  }

  global.DocxBuilder = {
    generateDocxBlob,
  };
})(window);
