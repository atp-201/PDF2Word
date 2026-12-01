/**
 * docx-builder.js
 * Generates clean, Word-compatible .docx files from extracted/OCR'd page structures
 * using docx v9 (window.docx).
 */

(function (global) {
  "use strict";

  // Remove XML 1.0 illegal control characters so Microsoft Word never reports a corrupt document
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

  /**
   * Build paragraphs from user-edited plain text (preserves paragraph breaks and single line breaks)
   */
  function buildParagraphsFromPlainText(docx, text, fontFamily, baseSizePt) {
    const clean = sanitizeXmlText(text).replace(/\r\n/g, "\n").trim();
    if (!clean) {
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

  /**
   * Build paragraphs from structured layout blocks (from PDF.js or Tesseract OCR)
   */
  function buildParagraphsFromStructured(docx, paragraphs, fontFamily, baseSizePt) {
    if (!paragraphs || paragraphs.length === 0) {
      return buildParagraphsFromPlainText(docx, "", fontFamily, baseSizePt);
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
              // Clamp extreme PDF font scales to sane Word sizes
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
            before: para.heading ? 200 : 0,
            after: para.heading ? 120 : 140,
            line: 276,
          },
        })
      );
    }

    if (children.length === 0) {
      return buildParagraphsFromPlainText(docx, "", fontFamily, baseSizePt);
    }

    return children;
  }

  /**
   * Build the complete .docx Blob from converted pages
   */
  async function generateDocxBlob(pages, options) {
    const docx = global.docx;
    if (!docx || !docx.Document || !docx.Packer) {
      throw new Error("Thư viện tạo file Word (docx) chưa tải xong. Vui lòng kiểm tra kết nối mạng và tải lại trang.");
    }

    const fontFamily = options.fontFamily || "Times New Roman";
    const baseSizePt = Number(options.fontSizePt) || 12;
    const insertPageBreaks = options.pageBreak !== false;
    const includeImage = Boolean(options.includeImage);

    const docChildren = [];

    pages.forEach((page, index) => {
      if (index > 0 && insertPageBreaks) {
        docChildren.push(
          new docx.Paragraph({
            children: [new docx.PageBreak()],
          })
        );
      }

      // Optional original PDF page image for visual cross-checking
      if (includeImage && page.imageBytes && page.imageWidth && page.imageHeight) {
        const maxDisplayWidth = 540; // fits cleanly inside A4 margins
        const ratio = Math.min(1, maxDisplayWidth / page.imageWidth);
        const targetWidth = Math.round(page.imageWidth * ratio);
        const targetHeight = Math.round(page.imageHeight * ratio);

        docChildren.push(
          new docx.Paragraph({
            alignment: docx.AlignmentType.CENTER,
            spacing: { after: 180 },
            children: [
              new docx.ImageRun({
                type: "jpg",
                data: page.imageBytes,
                transformation: {
                  width: targetWidth,
                  height: targetHeight,
                },
              }),
            ],
          })
        );
      }

      const pageParagraphs = page.isEdited
        ? buildParagraphsFromPlainText(docx, page.editedText, fontFamily, baseSizePt)
        : buildParagraphsFromStructured(docx, page.paragraphs, fontFamily, baseSizePt);

      docChildren.push(...pageParagraphs);
    });

    const doc = new docx.Document({
      creator: "PDF2Word OCR",
      title: sanitizeXmlText(options.title || "Converted Document"),
      description: "Converted from PDF to Word (.docx) locally in browser",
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
      sections: [
        {
          properties: {
            page: {
              size: {
                // Standard A4 in twips (210mm x 297mm)
                width: 11906,
                height: 16838,
              },
              margin: {
                top: 1134,    // 2.0 cm
                bottom: 1134, // 2.0 cm
                left: 1417,   // 2.5 cm
                right: 1134,  // 2.0 cm
              },
            },
          },
          footers: {
            default: new docx.Footer({
              children: [
                new docx.Paragraph({
                  alignment: docx.AlignmentType.RIGHT,
                  children: [
                    new docx.TextRun({
                      text: "Trang ",
                      font: fontFamily,
                      size: 18,
                      color: "666666",
                    }),
                    new docx.TextRun({
                      children: [docx.PageNumber.CURRENT],
                      font: fontFamily,
                      size: 18,
                      color: "666666",
                    }),
                    new docx.TextRun({
                      text: " / ",
                      font: fontFamily,
                      size: 18,
                      color: "666666",
                    }),
                    new docx.TextRun({
                      children: [docx.PageNumber.TOTAL_PAGES],
                      font: fontFamily,
                      size: 18,
                      color: "666666",
                    }),
                  ],
                }),
              ],
            }),
          },
          children: docChildren,
        },
      ],
    });

    return docx.Packer.toBlob(doc);
  }

  global.DocxBuilder = {
    generateDocxBlob,
  };
})(window);
