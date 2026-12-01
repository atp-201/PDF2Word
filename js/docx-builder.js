/**
 * docx-builder.js
 * Generates clean, Word-compatible .docx files from extracted/OCR'd pages,
 * supporting mixed Portrait & Landscape A4 sections, structured paragraphs,
 * and native Microsoft Word tables with proportional column widths.
 */

(function (global) {
  "use strict";

  function sanitizeXmlText(str) {
    if (!str) return "";
    return String(str).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFE\uFFFF]/g, "");
  }

  function mapAlignment(docx, align) {
    switch (align) {
      case "center":
        return docx.AlignmentType.CENTER;
      case "right":
        return docx.AlignmentType.RIGHT;
      case "justify":
        return docx.AlignmentType.JUSTIFIED;
      default:
        return docx.AlignmentType.LEFT;
    }
  }

  function mapHeading(docx, level) {
    if (level === 1) return docx.HeadingLevel.HEADING_1;
    if (level === 2) return docx.HeadingLevel.HEADING_2;
    if (level === 3) return docx.HeadingLevel.HEADING_3;
    return undefined;
  }

  function buildParagraphsFromPlainText(docx, text, fontFamily, baseSizePt, emptyPlaceholder = true) {
    const clean = sanitizeXmlText(text).replace(/\r\n/g, "\n").trim();
    if (!clean) {
      if (!emptyPlaceholder) return [];
      return [
        new docx.Paragraph({
          children: [
            new docx.TextRun({
              text: "(Trang trống)",
              italics: true,
              color: "888888",
              font: fontFamily,
              size: Math.round(baseSizePt * 2),
            }),
          ],
          spacing: { after: 140 },
        }),
      ];
    }

    const blocks = clean.split(/\n{2,}/);
    const result = [];

    for (const block of blocks) {
      const lines = block.split("\n");
      const runs = [];

      lines.forEach((line, idx) => {
        const cleanedLine = line.trimEnd();
        if (idx > 0) {
          runs.push(
            new docx.TextRun({
              break: 1,
              font: fontFamily,
              size: Math.round(baseSizePt * 2),
            })
          );
        }
        runs.push(
          new docx.TextRun({
            text: cleanedLine,
            font: fontFamily,
            size: Math.round(baseSizePt * 2),
          })
        );
      });

      result.push(
        new docx.Paragraph({
          children: runs,
          spacing: { after: 140, line: 276 },
        })
      );
    }

    return result;
  }

  function buildParagraphsFromStructured(docx, paragraphs, fontFamily, baseSizePt, emptyPlaceholder = true) {
    if (!paragraphs || paragraphs.length === 0) {
      return buildParagraphsFromPlainText(docx, "", fontFamily, baseSizePt, emptyPlaceholder);
    }

    const children = [];

    for (const para of paragraphs) {
      const heading = mapHeading(docx, para.heading);
      const alignment = mapAlignment(docx, para.alignment);

      let runs = [];
      if (Array.isArray(para.runs) && para.runs.length > 0) {
        runs = para.runs
          .map((run) => {
            const safeText = sanitizeXmlText(run.text);
            if (!safeText) return null;

            let pt = baseSizePt;
            if (para.heading === 1) pt = Math.max(baseSizePt + 5, 16);
            else if (para.heading === 2) pt = Math.max(baseSizePt + 3, 14);
            else if (para.heading === 3) pt = Math.max(baseSizePt + 1.5, 13);
            else if (run.sizePt && Number.isFinite(run.sizePt)) {
              pt = Math.min(Math.max(run.sizePt, 8), 28);
            }

            return new docx.TextRun({
              text: safeText,
              bold: Boolean(run.bold || para.heading),
              italics: Boolean(run.italics),
              font: fontFamily,
              size: Math.round(pt * 2),
            });
          })
          .filter(Boolean);
      } else {
        const safeText = sanitizeXmlText(para.text || "");
        if (safeText) {
          let pt = baseSizePt;
          if (para.heading === 1) pt = Math.max(baseSizePt + 5, 16);
          else if (para.heading === 2) pt = Math.max(baseSizePt + 3, 14);
          else if (para.heading === 3) pt = Math.max(baseSizePt + 1.5, 13);

          runs.push(
            new docx.TextRun({
              text: safeText,
              bold: Boolean(para.bold || para.heading),
              italics: Boolean(para.italics),
              font: fontFamily,
              size: Math.round(pt * 2),
            })
          );
        }
      }

      if (runs.length === 0) continue;

      children.push(
        new docx.Paragraph({
          heading,
          alignment,
          children: runs,
          spacing: {
            before: para.heading ? 180 : 0,
            after: para.heading ? 110 : 130,
            line: 276,
          },
        })
      );
    }

    if (children.length === 0) {
      return buildParagraphsFromPlainText(docx, "", fontFamily, baseSizePt, emptyPlaceholder);
    }

    return children;
  }

  /**
   * Build a native Word Table (docx.Table) with proportional DXA column widths,
   * styled header row, clean borders, and multi-paragraph cell content.
   */
  function buildWordTable(docx, tableData, fontFamily, baseSizePt, isLandscape) {
    const rowsData = tableData.rows || [];
    if (!rowsData.length) return null;

    const numCols = Math.max(1, ...rowsData.map((r) => r.length));
    // Usable printable width in twips (A4 Landscape: 16838 - 1700 = 15138; A4 Portrait: 11906 - 2551 = 9355)
    const totalWidthDxa = isLandscape ? 15000 : 9350;

    let colWidthsPct = Array.isArray(tableData.colWidthsPct) && tableData.colWidthsPct.length === numCols
      ? tableData.colWidthsPct
      : Array(numCols).fill(100 / numCols);

    const pctSum = colWidthsPct.reduce((s, v) => s + v, 0) || 100;
    const colWidthsDxa = colWidthsPct.map((pct) => Math.max(450, Math.round((pct / pctSum) * totalWidthDxa)));

    // Slightly smaller font for wide multi-column tables so cells read cleanly without cramped wrapping
    const tableFontPt = numCols >= 6 ? Math.max(9.5, baseSizePt - 1.5) : Math.max(10, baseSizePt - 1);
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

        // Center header row, very narrow columns (like STT), and short date/code columns
        const isNarrowCol = colWidthsPct[cIdx] <= 10;
        const align =
          isHeaderRow || (isNarrowCol && rawCell.length <= 16)
            ? docx.AlignmentType.CENTER
            : docx.AlignmentType.LEFT;

        const cellParagraphs = cellLines.map(
          (lineText, lIdx) =>
            new docx.Paragraph({
              alignment: align,
              spacing: {
                before: lIdx === 0 ? 20 : 40,
                after: 40,
                line: 240,
              },
              children: [
                new docx.TextRun({
                  text: lineText.trim(),
                  bold: isHeaderRow,
                  font: fontFamily,
                  size: halfPt,
                }),
              ],
            })
        );

        cells.push(
          new docx.TableCell({
            width: {
              size: colWidthsDxa[cIdx],
              type: docx.WidthType.DXA,
            },
            verticalAlign: docx.VerticalAlign.CENTER,
            shading: isHeaderRow
              ? {
                  fill: "F1F5F9",
                  type: docx.ShadingType.CLEAR,
                  color: "auto",
                }
              : undefined,
            margins: {
              top: 75,
              bottom: 75,
              left: 100,
              right: 100,
            },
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
      width: {
        size: totalWidthDxa,
        type: docx.WidthType.DXA,
      },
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

  function buildFooter(docx, fontFamily) {
    return new docx.Footer({
      children: [
        new docx.Paragraph({
          alignment: docx.AlignmentType.RIGHT,
          children: [
            new docx.TextRun({ text: "Trang ", font: fontFamily, size: 18, color: "666666" }),
            new docx.TextRun({ children: [docx.PageNumber.CURRENT], font: fontFamily, size: 18, color: "666666" }),
            new docx.TextRun({ text: " / ", font: fontFamily, size: 18, color: "666666" }),
            new docx.TextRun({ children: [docx.PageNumber.TOTAL_PAGES], font: fontFamily, size: 18, color: "666666" }),
          ],
        }),
      ],
    });
  }

  function buildPageChildren(docx, page, options, isLandscape) {
    const fontFamily = options.fontFamily || "Times New Roman";
    const baseSizePt = Number(options.fontSizePt) || 12;
    const includeImage = Boolean(options.includeImage);
    const items = [];

    if (includeImage && page.imageBytes && page.imageWidth && page.imageHeight) {
      const maxDisplayWidth = isLandscape ? 720 : 540;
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
      // Header text above table (supports live edits)
      if (typeof page.editedHeaderText === "string") {
        items.push(...buildParagraphsFromPlainText(docx, page.editedHeaderText, fontFamily, baseSizePt, false));
      } else if (page.headerParagraphs && page.headerParagraphs.length > 0) {
        items.push(...buildParagraphsFromStructured(docx, page.headerParagraphs, fontFamily, baseSizePt, false));
      }

      const wordTable = buildWordTable(docx, page.table, fontFamily, baseSizePt, isLandscape);
      if (wordTable) {
        items.push(wordTable);
      }

      // Footer text below table
      if (typeof page.editedFooterText === "string") {
        items.push(...buildParagraphsFromPlainText(docx, page.editedFooterText, fontFamily, baseSizePt, false));
      } else if (page.footerParagraphs && page.footerParagraphs.length > 0) {
        items.push(
          new docx.Paragraph({ spacing: { before: 120 }, children: [] }),
          ...buildParagraphsFromStructured(docx, page.footerParagraphs, fontFamily, baseSizePt, false)
        );
      }
    } else {
      const pageParagraphs = page.isEdited
        ? buildParagraphsFromPlainText(docx, page.editedText, fontFamily, baseSizePt, true)
        : buildParagraphsFromStructured(docx, page.paragraphs, fontFamily, baseSizePt, true);

      items.push(...pageParagraphs);
    }

    return items;
  }

  /**
   * Build the complete .docx Blob, automatically splitting into Portrait / Landscape
   * Word sections whenever PDF page orientation changes.
   */
  async function generateDocxBlob(pages, options) {
    const docx = global.docx;
    if (!docx || !docx.Document || !docx.Packer) {
      throw new Error("Thư viện tạo file Word (docx) chưa tải xong. Vui lòng kiểm tra kết nối mạng và tải lại trang.");
    }

    const fontFamily = options.fontFamily || "Times New Roman";
    const baseSizePt = Number(options.fontSizePt) || 12;
    const insertPageBreaks = options.pageBreak !== false;

    // Group consecutive pages with identical orientation into Word sections
    const groups = [];
    for (const page of pages) {
      const orient = page.orientation === "landscape" ? "landscape" : "portrait";
      const last = groups[groups.length - 1];
      if (last && last.orientation === orient) {
        last.pages.push(page);
      } else {
        groups.push({ orientation: orient, pages: [page] });
      }
    }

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
        children.push(...buildPageChildren(docx, page, options, isLandscape));
      });

      return {
        properties: {
          page: {
            size: {
              width: 11906,
              height: 16838,
              orientation: isLandscape ? docx.PageOrientation.LANDSCAPE : docx.PageOrientation.PORTRAIT,
            },
            margin: isLandscape
              ? { top: 850, bottom: 850, left: 850, right: 850 } // 1.5 cm compact margins for wide tables
              : { top: 1134, bottom: 1134, left: 1417, right: 1134 }, // standard Vietnamese A4 margins
          },
        },
        footers: {
          default: buildFooter(docx, fontFamily),
        },
        children,
      };
    });

    const doc = new docx.Document({
      creator: "PDF2Word OCR",
      title: sanitizeXmlText(options.title || "Converted Document"),
      description: "Converted from PDF to Word (.docx) locally in browser with Table & OCR support",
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
    });

    return docx.Packer.toBlob(doc);
  }

  global.DocxBuilder = {
    generateDocxBlob,
  };
})(window);
