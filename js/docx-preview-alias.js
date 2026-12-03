// Preserve docx-preview global before docx v9 (word generator) defines window.docx
window.DocxPreview = window.docx;
try {
  delete window.docx;
} catch (_) {
  window.docx = undefined;
}
