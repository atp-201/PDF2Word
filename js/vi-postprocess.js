/**
 * vi-postprocess.js
 * Lightweight, high-precision Vietnamese OCR post-processor.
 * Fixes common Tesseract diacritic, descender-clipping, and border-artifact errors
 * without corrupting valid Vietnamese words.
 */

(function (global) {
  "use strict";

  function preserveCase(match, replacement) {
    if (!match) return replacement;
    if (match === match.toUpperCase() && match !== match.toLowerCase()) {
      return replacement.toUpperCase();
    }
    if (match[0] === match[0].toUpperCase() && match[0] !== match[0].toLowerCase()) {
      return replacement[0].toUpperCase() + replacement.slice(1);
    }
    return replacement;
  }

  // Contextual phrase-level Vietnamese OCR diacritic & typo fixes
  const PHRASE_RULES = [
    // Common descender-clipped endings (q->a, y->v)
    [/\bngàv\b/gi, "ngày"],
    [/\bđâv\b/gi, "đây"],
    [/\bnàv\b/gi, "này"],
    [/\bvậv\b/gi, "vậy"],
    [/\bhãv\b/gi, "hãy"],
    [/\bthấv\b/gi, "thấy"],
    [/\b(auv|quv)\s+trình\b/gi, "quy trình"],
    [/\b(auv|quv)\s+định\b/gi, "quy định"],
    [/\b(auv|quv)\s+chuẩn\b/gi, "quy chuẩn"],
    [/\b(auv|quv)\s+hoạch\b/gi, "quy hoạch"],

    // High-confidence administrative & general Vietnamese OCR confusions
    [/\bbồ sung\b/gi, "bổ sung"],
    [/\bđối chiều\b/gi, "đối chiếu"],
    [/\bTÓ CHỨC\b/g, "TỔ CHỨC"],
    [/\btó chức\b/gi, "tổ chức"],
    [/\bảnh hướng\b/gi, "ảnh hưởng"],
    [/\b(thẳm|thâm)\s+quy[ềê]n\b/gi, "thẩm quyền"],
    [/\bthẩm\s+quyên\b/gi, "thẩm quyền"],
    [/\btiền độ\b/gi, "tiến độ"],
    [/\bTĩnh ủy\b/g, "Tỉnh ủy"],
    [/\btĩnh ủy\b/gi, "tỉnh ủy"],
    [/\bđứng đâu\b/gi, "đứng đầu"],
    [/\bngười đứng đâu\b/gi, "người đứng đầu"],
    [/\bthực tiên\b/gi, "thực tiễn"],
    [/\bChỉ đao\b/g, "Chỉ đạo"],
    [/\bchỉ đao\b/gi, "chỉ đạo"],
    [/\blãnh đao\b/gi, "lãnh đạo"],
    [/\bcâp có\b/gi, "cấp có"],
    [/\bcâp xã\b/gi, "cấp xã"],
    [/\bcâp tỉnh\b/gi, "cấp tỉnh"],
    [/\bcâp huyện\b/gi, "cấp huyện"],
    [/\bnâng câp\b/gi, "nâng cấp"],
    [/\bphân câp\b/gi, "phân cấp"],
    [/\bChương trình sô\b/gi, "Chương trình số"],
    [/\bKế hoạch sô\b/gi, "Kế hoạch số"],
    [/\bThông báo sô\b/gi, "Thông báo số"],
    [/\bNghị quyết sô\b/gi, "Nghị quyết số"],
    [/\bsô hóa\b/gi, "số hóa"],
    [/\bhướng dân\b/gi, "hướng dẫn"],
    [/\bphát triên\b/gi, "phát triển"],
    [/\bkinh tê\b/gi, "kinh tế"],
    [/\bdữ liêu\b/gi, "dữ liệu"],
    [/\btài liêu\b/gi, "tài liệu"],
    [/\bsử dun[gø]\b/gi, "sử dụng"],
    [/\b(kết|kêt)\s+(nôi|nồi)\b/gi, "kết nối"],
    [/\bkêt nối\b/gi, "kết nối"],
    [/\bchuyền đổi\b/gi, "chuyển đổi"],
    [/\bchuyên đổi\b/gi, "chuyển đổi"],
    [/\bĐường truyên\b/g, "Đường truyền"],
    [/\bđường truyên\b/gi, "đường truyền"],
    [/\btuyên truyên\b/gi, "tuyên truyền"],
    [/\bhô sơ\b/gi, "hồ sơ"],
    [/\bôn định\b/gi, "ổn định"],
    [/\btôi thiểu\b/gi, "tối thiểu"],
    [/\bthông nhât\b/gi, "thông nhất"],
    [/\bđông bộ\b/gi, "đồng bộ"],
    [/\bcông nghê\b/gi, "công nghệ"],
    [/\bnhiệm vu\b/gi, "nhiệm vụ"],
    [/\bphục vu\b/gi, "phục vụ"],
    [/\bđơn vi\b/gi, "đơn vị"],
    [/\bcơ sờ\b/gi, "cơ sở"],
    [/\bphương tiện\b/gi, "phương tiện"],
    [/\btiêu chuân\b/gi, "tiêu chuẩn"],
    [/\bquy chuân\b/gi, "quy chuẩn"],
    [/\bchính s[áa]ch\b/g, "chính sách"],
    [/\bmôi trưòng\b/gi, "môi trường"],
    [/\bđiện từ\b/gi, "điện tử"],
    [/\bchữ k[ýy]\s+sô\b/gi, "chữ ký số"],
    [/\bký sô\b/gi, "ký số"],
    [/\bBCĐTVW\b/g, "BCĐTW"],
    [/\bBCĐTV\b/g, "BCĐTW"],
  ];

  // Contextual "đề" -> "để" when clearly functioning as Vietnamese purpose conjunction
  const DE_VERB_REGEX =
    /\b(đề)(\s+(?:phù hợp|thống nhất|xác định|bảo đảm|đảm bảo|tiếp tục|hoàn thiện|tạo|nâng cao|thực hiện|làm|phục vụ|đáp ứng|tăng cường|kiểm tra|theo dõi|đánh giá|triển khai|thúc đẩy|góp phần|hỗ trợ|phát triển|xây dựng|giải quyết|sử dụng|kết nối))\b/gi;

  function cleanVietnameseText(text, isTableCell = false) {
    if (!text) return "";
    let out = String(text);

    // 1. Remove stray border pipe characters at edges or isolated inside table cells
    if (isTableCell) {
      out = out
        .replace(/^\s*[\|\\\/]+\s*/gm, "")
        .replace(/\s*[\|\\]+\s*$/gm, "")
        .replace(/\s+\|\s+/g, " ");
    }

    // 2. Replace non-Vietnamese symbol noise that Tesseract sometimes emits in `vie`
    out = out.replace(/ø/g, "g").replace(/Ø/g, "G");

    // 3. Fix missing hyphens in Vietnamese administrative document codes (e.g. 22KH/TU -> 22-KH/TU, 17TB/ -> 17-TB/)
    out = out.replace(/\b(\d{1,4})(KH\/TU|NQ\/TW|TB\/[A-ZĐ]+|CTr\/[A-ZĐ]+|QĐ\/[A-ZĐ]+|CV\/[A-ZĐ]+)\b/g, "$1-$2");

    // 4. Contextual "đề <verb>" -> "để <verb>"
    out = out.replace(DE_VERB_REGEX, (_, w, rest) => preserveCase(w, "để") + rest);

    // 5. Apply curated phrase rules with case preservation
    for (const [pattern, replacement] of PHRASE_RULES) {
      out = out.replace(pattern, (match) => preserveCase(match, replacement));
    }

    // 6. Clean minor punctuation spacing artifacts without breaking line breaks
    out = out
      .replace(/[ \t]+([,.;:!?])/g, "$1")
      .replace(/[ \t]{2,}/g, " ")
      .trim();

    return out;
  }

  /**
   * Detect words that look suspicious in Vietnamese OCR output even if Tesseract
   * reported moderate/high confidence (e.g. stray symbols, merged words, broken glyphs,
   * non-Vietnamese letter pairs).
   */
  function findSuspiciousWords(text, expectVietnamese = true) {
    if (!text) return [];
    const tokens = String(text).split(/\s+/).filter(Boolean);
    const flagged = [];
    const seen = new Set();

    for (const raw of tokens) {
      const cleaned = raw.replace(/^[("'«„\-–—•▪*]+|[.,;:!?)}"'»]+$/g, "");
      if (!cleaned || cleaned.length < 2) continue;

      // Skip standard dates, numbers, percentages, URLs, and Vietnamese admin doc codes
      if (/^\d+([.,:/-]\d+)*%?$/.test(cleaned)) continue;
      if (/^(https?:\/\/|www\.)/i.test(cleaned) || /\.(vn|com|org|net|gov|edu)\b/i.test(cleaned)) continue;
      if (/^\d{1,4}-[A-ZĐ]{1,6}\/[A-ZĐ0-9]{2,12}$/.test(cleaned)) continue;
      if (/^[A-ZĐ]{2,10}$/.test(cleaned)) continue; // acronyms like UBND, HĐND, MTTQ, KHCN, ĐMST, CĐS, KPI

      let reason = "";

      // 1. Strange punctuation/symbols embedded inside a word (e.g. "số41⁄{", "h9'p", "c%1", "k&")
      if (/[⁄{}\[\]|~`^£¥§¦¬@#$%&_\\]/.test(cleaned)) {
        reason = "Ký tự lạ trong từ";
      }
      // 2. Digits glued directly to Vietnamese letters (not valid doc codes)
      else if (/[a-zà-ỹ]\d|\d[a-zà-ỹ]/i.test(cleaned) && !/^\d+[a-z]?$/i.test(cleaned)) {
        reason = "Chữ dính số";
      }
      // 3. Mid-word unexpected uppercase inside a lowercase word (e.g. "trInh", "cOng")
      else if (/^[a-zà-ỹ]{1,5}[A-ZĐ][a-zà-ỹ]{1,5}$/.test(cleaned)) {
        reason = "Chữ hoa bất thường giữa từ";
      }
      // 4. Vietnamese-specific impossible patterns
      else if (expectVietnamese) {
        if (/[üäöçñïëÿåøß]/i.test(cleaned)) {
          reason = "Dấu không thuộc tiếng Việt";
        } else if (/[aàáảãạăằắẳẵặâầấẩẫậeèéẻẽẹêềếểễệiìíỉĩịoòóỏõọôồốổỗộơờớởỡợuùúủũụưừứửữựyỳýỷỹỵ]v$/i.test(cleaned) && !/^(tv|cv|sv|hv|bv|dv)$/i.test(cleaned)) {
          // Vietnamese words never end with vowel + "v" (classic descender clip of "y": ngàv, đâv, auv)
          reason = "Nghi ngờ mất nét chữ y/q";
        } else if (/[bcdfghjklmnpqrstvwxz]{4,}/i.test(cleaned) && !/^ngh/i.test(cleaned)) {
          reason = "Cụm phụ âm bất thường";
        } else if (cleaned.length >= 10 && /[a-zà-ỹ]{10,}/i.test(cleaned)) {
          // Vietnamese words are single-syllable (max ~7 letters like "nghiêng", "chuyển"); >=10 letters means glued words!
          reason = "Nghi ngờ dính chữ / thiếu dấu cách";
        }
      }

      if (reason) {
        const key = cleaned.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          flagged.push({ word: cleaned, reason });
        }
      }
    }

    return flagged;
  }

  global.ViPostProcess = {
    cleanVietnameseText,
    findSuspiciousWords,
  };
})(window);
