'use strict';

// Zero-dependency heuristic language detector for the five gateway languages.
// It combines script (Hangul/Han/Cyrillic/Latin), Vietnamese diacritics and
// function words, and English stopwords. When evidence is thin or mixed it
// reports needsConfirmation instead of guessing.

const SUPPORTED_LANGUAGES = ['vi', 'ko', 'en', 'zh', 'ru'];
const CONFIRM_THRESHOLD = 0.7;
const MIN_MARGIN = 0.15;

const VIETNAMESE_WORDS = new Set([
  'tôi', 'toi', 'tớ', 'mình', 'bạn', 'ban', 'anh', 'chị', 'chi', 'em', 'ông', 'ong', 'bà', 'ba',
  'không', 'khong', 'có', 'co', 'được', 'duoc', 'của', 'cua', 'và', 'va', 'là', 'la', 'một', 'mot',
  'những', 'nhung', 'các', 'cac', 'người', 'nguoi', 'hôm', 'hom', 'nay', 'xin', 'chào', 'chao',
  'cảm', 'cam', 'ơn', 'on', 'vâng', 'vang', 'dạ', 'da', 'nhé', 'nhe', 'nha', 'đang', 'dang',
  'sẽ', 'se', 'đã', 'da', 'với', 'voi', 'cho', 'này', 'nay', 'đó', 'do', 'gì', 'gi', 'sao',
  'thế', 'the', 'nào', 'nao', 'tại', 'tai', 'vì', 'vi', 'nhưng', 'nhung', 'rất', 'rat', 'lắm', 'lam',
  'quá', 'qua', 'muốn', 'muon', 'cần', 'can', 'phải', 'phai', 'đi', 'di', 'đến', 'den', 'về', 've',
  'làm', 'lam', 'nói', 'noi', 'nghe', 'hiểu', 'hieu', 'tiếng', 'tieng', 'việt', 'viet', 'nam',
  'tên', 'ten', 'hãy', 'hay', 'đây', 'day', 'ở', 'o', 'khi', 'nếu', 'neu', 'thì', 'thi',
  'mà', 'ma', 'để', 'de', 'ra', 'vào', 'vao', 'lên', 'len', 'xuống', 'xuong', 'tốt', 'tot',
  'khỏe', 'khoe', 'bao', 'nhiêu', 'nhieu', 'thời', 'thoi', 'gian', 'mai', 'qua'
]);

const ENGLISH_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'is', 'are', 'am', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me',
  'him', 'her', 'us', 'them', 'my', 'your', 'his', 'its', 'our', 'their', 'this', 'that', 'these',
  'those', 'what', 'where', 'when', 'who', 'whom', 'how', 'why', 'which', 'not', 'no', 'yes',
  'ok', 'okay', 'hello', 'hi', 'hey', 'thanks', 'thank', 'please', 'good', 'morning', 'afternoon',
  'evening', 'night', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'about', 'into',
  'can', 'will', 'would', 'should', 'could', 'may', 'might', 'must', 'there', 'here', 'want',
  'need', 'like', 'know', 'think', 'say', 'said', 'tell', 'see', 'look', 'come', 'go', 'get',
  'make', 'take', 'give', 'help', 'sorry', 'welcome', 'name', 'today', 'tomorrow', 'yesterday',
  'world', 'speak', 'language', 'english', 'slowly', 'love', 'water', 'station',
  'time', 'much', 'many', 'very', 'just', 'now', 'then', 'also', 'too', 'so', 'if', 'because'
]);

const SCRIPT_PATTERNS = {
  hangul: /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/g,
  han: /[\u3400-\u4DBF\u4E00-\u9FFF]/g,
  cyrillic: /[\u0400-\u04FF]/g,
  latin: /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/g
};
const VI_STRONG = /[ăâđơưĂÂĐƠƯ]/g;
const VI_MARKED = /[ăâđêôơưĂÂĐÊÔƠƯàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/g;
const LATIN_WORD_RE = /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]+/g;

function countMatches(text, pattern) {
  const matches = text.match(pattern);
  return matches ? matches.length : 0;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function buildAlternatives(scores) {
  return Object.keys(scores)
    .map((language) => ({ language, score: round2(scores[language]) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.language.localeCompare(b.language))
    .slice(0, 3);
}

function detectLanguage(rawText) {
  const text = typeof rawText === 'string' ? rawText.trim().normalize('NFC').toLowerCase() : '';
  if (!text) {
    return {
      language: null,
      confidence: 0,
      alternatives: [],
      reason: 'empty_text',
      needsConfirmation: true
    };
  }

  const hangul = countMatches(text, SCRIPT_PATTERNS.hangul);
  const han = countMatches(text, SCRIPT_PATTERNS.han);
  const cyrillic = countMatches(text, SCRIPT_PATTERNS.cyrillic);
  const latin = countMatches(text, SCRIPT_PATTERNS.latin);
  const totalScript = hangul + han + cyrillic + latin;

  if (totalScript === 0) {
    return {
      language: null,
      confidence: 0,
      alternatives: [],
      reason: 'no_language_signal',
      needsConfirmation: true
    };
  }

  const tokens = (text.match(LATIN_WORD_RE) || []).filter(Boolean);
  const viStrong = countMatches(text, VI_STRONG);
  const viMarked = countMatches(text, VI_MARKED);
  let viWordHits = 0;
  let enWordHits = 0;
  let shared = 0;
  for (const token of tokens) {
    if (VIETNAMESE_WORDS.has(token) && ENGLISH_WORDS.has(token)) shared += 1;
    else if (VIETNAMESE_WORDS.has(token)) viWordHits += 1;
    else if (ENGLISH_WORDS.has(token)) enWordHits += 1;
  }

  // 'the', 'on', 'can' and 'do' are ambiguous without surrounding words.
  if (viWordHits || viMarked) viWordHits += shared;
  else if (enWordHits) enWordHits += shared;

  const viEvidence = viStrong * 2.5 + Math.max(0, viMarked - viStrong) * 0.8 + viWordHits;
  const enEvidence = enWordHits;

  const scores = { vi: 0, en: 0, ko: 0, zh: 0, ru: 0 };
  const latinShare = latin / totalScript;
  if (hangul) scores.ko = hangul / totalScript;
  if (han) scores.zh = han / totalScript;
  if (cyrillic) scores.ru = cyrillic / totalScript;
  if (latin) {
    if (viEvidence === 0 && enEvidence === 0) {
      scores.vi = latinShare * 0.35;
      scores.en = latinShare * 0.35;
    } else {
      const sum = viEvidence + enEvidence;
      scores.vi = latinShare * (viEvidence / sum);
      scores.en = latinShare * (enEvidence / sum);
    }
  }

  const singleLatinToken = tokens.length === 1 && hangul === 0 && han === 0 && cyrillic === 0;
  if (singleLatinToken) {
    // One short Latin token ("ok", a name) is inherently ambiguous: keep both
    // candidates available so a hint can resolve it, but never high confidence.
    scores.vi = Math.max(scores.vi, 0.3);
    scores.en = Math.max(scores.en, 0.3);
  }

  const ranked = Object.keys(scores)
    .map((language) => ({ language, score: scores[language] }))
    .sort((a, b) => b.score - a.score || a.language.localeCompare(b.language));
  const top = ranked[0];
  let confidence = top.score;

  // Hanja can occur inside a Korean sentence. Other script mixtures require confirmation.
  const minorHanja = hangul && han && !cyrillic && !latin && han / totalScript < 0.25;
  const mixedScripts = !minorHanja && [latin, hangul, han, cyrillic].filter(Boolean).length > 1;
  const mixedLatin = viWordHits > 0 && enWordHits > 0;
  // Do not infer zh from embedded kanji if the rest is e.g. Japanese kana.
  const unsupported = /(?!(?:\p{Script=Latin}|\p{Script=Hangul}|\p{Script=Han}|\p{Script=Cyrillic}))\p{L}/u.test(text);
  const weakLatin = latin === totalScript && (
    new Set(tokens).size < 2 || (viWordHits + viMarked < 2 && enWordHits < 2) ||
    tokens.every(t => ['ok', 'okay', 'hi', 'hey'].includes(t))
  );
  const weakSignal = unsupported || totalScript < 2 || weakLatin;

  if (latin > 0 && (top.language === 'vi' || top.language === 'en')) {
    const evidence = top.language === 'vi' ? viEvidence : enEvidence;
    if (evidence >= 2) confidence = Math.min(0.94, top.score * 0.94 + 0.08);
    else if (evidence >= 1) confidence = Math.min(0.85, top.score * 0.85);
    else confidence = top.score * 0.55;
  } else if (top.language === 'ko' || top.language === 'zh' || top.language === 'ru') {
    const scriptCount = top.language === 'ko' ? hangul : top.language === 'zh' ? han : cyrillic;
    confidence = Math.min(0.98, 0.88 + Math.min(0.1, scriptCount / 80));
  }

  if (singleLatinToken) confidence = Math.min(confidence, 0.45);
  if (mixedScripts || mixedLatin || weakSignal) confidence = Math.min(confidence, 0.6);

  const second = ranked[1] || { language: null, score: 0 };
  const margin = top.score - second.score;
  const needsConfirmation =
    !top.language ||
    confidence < CONFIRM_THRESHOLD ||
    margin < MIN_MARGIN ||
    mixedScripts;

  let reason;
  if (unsupported) {
    reason = 'unsupported_script';
  } else if (mixedScripts) {
    reason = 'mixed_scripts';
  } else if (mixedLatin) {
    reason = 'mixed_languages';
  } else if (singleLatinToken) {
    reason = 'single_short_latin';
  } else if (weakSignal || confidence < CONFIRM_THRESHOLD) {
    reason = 'low_confidence';
  } else if (margin < MIN_MARGIN) {
    reason = 'small_margin';
  } else if (top.language === 'ko') {
    reason = 'hangul_script';
  } else if (top.language === 'zh') {
    reason = 'han_script';
  } else if (top.language === 'ru') {
    reason = 'cyrillic_script';
  } else if (top.language === 'vi' && (viStrong > 0 || viMarked > 0 || viWordHits > 0)) {
    reason = viMarked > 0 || viStrong > 0 ? 'vietnamese_diacritics' : 'vietnamese_function_words';
  } else if (top.language === 'en' && enWordHits > 0) {
    reason = 'english_stopwords';
  } else {
    reason = 'latin_letters';
  }

  return {
    language: top.language,
    confidence: round2(confidence),
    alternatives: buildAlternatives(scores),
    reason,
    needsConfirmation
  };
}

module.exports = {
  SUPPORTED_LANGUAGES,
  CONFIRM_THRESHOLD,
  MIN_MARGIN,
  detectLanguage
};
