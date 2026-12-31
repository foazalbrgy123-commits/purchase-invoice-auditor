// Unified In-Memory Search Index + Arabic Phonetic Matching + Natural Date Parser
// Searches ALL store sources together: sales, purchases, customers, suppliers, items, debts, reports, settings.
import {
  arabicSimilarity,
  normalizeArabic,
  normalizeDigits,
  normalizeUnit,
  roundMoney,
  todayISO,
  toNumber,
} from './utils.js';

export const SEARCH_CONTEXT_TTL_MS = 30 * 60 * 1000;

/**
 * Strips leading Arabic definite article "ال" from each word longer than 3 chars.
 */
export function stripLeadingAlTokens(text) {
  return String(text || '')
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => (tok.startsWith('ال') && tok.length > 3 ? tok.slice(2) : tok))
    .join(' ');
}

/**
 * Cleans Arabic text for matching: unifies hamzas, ة/ه, ى/ي, removes diacritics/punctuation, converts digits.
 */
export function normalizeForSearch(raw) {
  return normalizeArabic(String(raw ?? ''))
    .replace(/[؟?!.,،:؛"'()[\]{}\/\\|_#\-+*~`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Phonetic Arabic skeleton to catch real-world Yemeni/Arabic spelling variations:
 * - دحان <-> دهان (ح -> ه)
 * - الصايدي <-> الصيدي (medial long vowels ا/و/ي dropped in skeleton)
 * - ذ/ز/ض/ظ normalized, ص/س collapsed only slightly via fuzzy fallback
 * - duplicate consecutive letters collapsed (محمد <-> مححمد)
 */
export function arabicPhoneticSkeleton(rawToken) {
  let s = stripLeadingAlTokens(normalizeForSearch(rawToken));
  if (!s) return '';
  s = s
    .replace(/ح/g, 'ه')
    .replace(/خ/g, 'ه')
    .replace(/[ظذ]/g, 'ز')
    .replace(/ض/g, 'د')
    .replace(/ط/g, 'ت')
    .replace(/ق/g, 'ك')
    .replace(/[اوي]/g, '')
    .replace(/(.)\1+/g, '$1');
  return s;
}

function collapseElongation(text) {
  return String(text || '').replace(/(.)\1{2,}/g, '$1');
}

const PURE_GREETING_RE =
  /^(?:الو|الوا|ألو|هلو|هاي|هلا|ياهلا|يا\s*هلا|اهلا|اهلين|اهلا\s*وسهلا|مرحبا|مراحب|السلام\s*عليكم(?:\s*ورحمه\s*الله(?:\s*وبركاته)?)?|سلام\s*عليكم|سلام|صباح\s*الخير|صباح\s*النور|مساء\s*الخير|مساء\s*النور|كيف\s*حالك|كيفك|شلونك|اخبارك|وش\s*اخبارك|ايش\s*اخبارك|hello|hi|hey|good\s*morning|good\s*evening|yo)(?:\s+(?:الو|هلا|يا\s*هلا|مرحبا|عليكم|اخي|صاحبي|يا\s*غالي|يا\s*معلم|بصديقي))*$/;

const LEADING_GREETING_RE =
  /^(?:(?:الو|هلو|هاي|هلا|ياهلا|يا\s*هلا|اهلا\s*وسهلا|اهلا|اهلين|مرحبا|مراحب|السلام\s*عليكم(?:\s*ورحمه\s*الله(?:\s*وبركاته)?)?|سلام\s*عليكم|سلام|صباح\s*الخير|مساء\s*الخير|hello|hi|hey)\s+)+/u;

const THANKS_OR_ACK_RE =
  /^(?:شكرا(?:\s*لك|\s*جزيلا)?|مشكور|تسلم|الله\s*يعطيك\s*العافيه|يعطيك\s*العافيه|بارك\s*الله\s*فيك|جزاك\s*الله\s*خير|تمام|اوك|اوكي|ممتاز|طيب|ماشي|حاضر|يعطيك\s*العافيه|thanks|thank\s*you|ok|okay)$/;

const HELP_INTENT_RE =
  /^(?:مساعده|المساعده|ايش\s*تقدر(?:\s*تسوي|\s*تعمل)?|وش\s*تقدر(?:\s*تسوي|\s*تعمل)?|شو\s*تقدر(?:\s*تسوي|\s*تعمل)?|ماذا\s*تستطيع|كيف\s*استخدمك|كيف\s*تشتغل|من\s*انت|وش\s*وظيفتك|ايش\s*وظيفتك|الاوامر|اوامر|help)$/;

/**
 * Detects pure conversational messages (greetings like "الو", "السلام عليكم", "مرحبا",
 * thanks/acknowledgements, or help requests) so they NEVER trigger invoice searches.
 * If a greeting precedes a real query ("السلام عليكم فاتورة أحمد"), returns kind:null with strippedQuery.
 */
export function detectConversationalIntent(rawText) {
  const norm = collapseElongation(normalizeForSearch(rawText)).trim();
  if (!norm) return { kind: 'empty', strippedQuery: '' };

  if (PURE_GREETING_RE.test(norm)) {
    return { kind: 'greeting', strippedQuery: '' };
  }
  if (THANKS_OR_ACK_RE.test(norm)) {
    return { kind: 'thanks', strippedQuery: '' };
  }
  if (HELP_INTENT_RE.test(norm)) {
    return { kind: 'help', strippedQuery: '' };
  }

  const stripped = norm.replace(LEADING_GREETING_RE, '').trim();
  if (stripped && stripped !== norm) {
    if (PURE_GREETING_RE.test(stripped)) return { kind: 'greeting', strippedQuery: '' };
    if (THANKS_OR_ACK_RE.test(stripped)) return { kind: 'thanks', strippedQuery: '' };
    if (HELP_INTENT_RE.test(stripped)) return { kind: 'help', strippedQuery: '' };
    // Strip leading greeting from original rawText while preserving punctuation/digits
    const rawClean = String(rawText || '').trim();
    const rawStripped = rawClean.replace(
      /^(?:(?:[أاإآ]?ل+و+|ه+ل+ا+|يا\s*ه+ل+ا+|أ?هلاً?(?:\s*وسهلاً?)?|أهلين|مرحب[اً]?|مراحب|السلام\s*عليكم(?:\s*ورحم[ةه]\s*الله(?:\s*وبركاته)?)?|سلام\s*عليكم|سلام|صباح\s*الخير|مساء\s*الخير|hello|hi|hey)[\s,،!؟?!:.\-]*)+/iu,
      ''
    ).trim();
    return { kind: null, strippedQuery: rawStripped || rawClean };
  }

  return { kind: null, strippedQuery: String(rawText || '').trim() };
}

function tokenPairScore(qTok, qSkel, tTok, tSkel) {
  if (!qTok || !tTok) return { score: 0, type: 'none' };
  if (qTok === tTok) return { score: 30, type: 'exact' };
  const minLen = Math.min(qTok.length, tTok.length);
  const maxLen = Math.max(qTok.length, tTok.length);
  const lenRatio = maxLen > 0 ? minLen / maxLen : 0;

  // Prevent short 2-3 char fragments (like "الو") from false-matching long unrelated words
  if (minLen >= 3 && lenRatio >= 0.45 && (tTok.startsWith(qTok) || qTok.startsWith(tTok))) {
    return { score: 20, type: 'contains' };
  }
  if (minLen >= 3 && lenRatio >= 0.5 && (tTok.includes(qTok) || qTok.includes(tTok))) {
    return { score: 17, type: 'contains' };
  }
  if (qSkel.length >= 2 && tSkel.length >= 2 && qTok.length >= 3 && tTok.length >= 3) {
    if (qSkel === tSkel && Math.abs(qTok.length - tTok.length) <= 2) {
      return { score: 22, type: 'phonetic' };
    }
    if (qSkel.length >= 3 && tSkel.length >= 3 && arabicSimilarity(qSkel, tSkel) >= 0.78) {
      return { score: 14, type: 'phonetic' };
    }
  }
  if (qTok.length >= 3 && tTok.length >= 3) {
    const sim = arabicSimilarity(qTok, tTok);
    if (sim >= 0.78) return { score: Math.round(sim * 20), type: 'fuzzy' };
    if (sim >= 0.72 && qTok.length >= 4 && tTok.length >= 4) {
      return { score: Math.round(sim * 13), type: 'fuzzy' };
    }
  }
  return { score: 0, type: 'none' };
}

/**
 * Scores how well a query matches target Arabic text (supports multi-word names, hamzas, phonetic variants).
 */
export function scoreArabicQueryMatch(rawQuery, rawTarget) {
  const qNorm = normalizeForSearch(rawQuery);
  const tNorm = normalizeForSearch(rawTarget);
  if (!qNorm || !tNorm) return { score: 0, matchType: 'none', hitRatio: 0 };

  const qBare = stripLeadingAlTokens(qNorm);
  const tBare = stripLeadingAlTokens(tNorm);

  if (qNorm === tNorm || qBare === tBare) {
    return { score: 120, matchType: 'exact', hitRatio: 1 };
  }

  const qTokens = qBare.split(/\s+/).filter((t) => t.length >= 2);
  const tTokens = tBare.split(/\s+/).filter((t) => t.length >= 2);
  if (!qTokens.length || !tTokens.length) return { score: 0, matchType: 'none', hitRatio: 0 };

  let total = 0;
  let hits = 0;
  let bestType = 'none';
  const typeRank = { none: 0, fuzzy: 1, phonetic: 2, contains: 3, exact: 4 };

  for (const qt of qTokens) {
    const qs = arabicPhoneticSkeleton(qt);
    let bestTok = { score: 0, type: 'none' };
    for (const tt of tTokens) {
      const ts = arabicPhoneticSkeleton(tt);
      const res = tokenPairScore(qt, qs, tt, ts);
      if (res.score > bestTok.score) bestTok = res;
    }
    if (bestTok.score > 0) {
      hits += 1;
      total += bestTok.score;
      if (typeRank[bestTok.type] > typeRank[bestType]) bestType = bestTok.type;
    }
  }

  const hitRatio = hits / qTokens.length;
  if (hits === 0) {
    // Fallback full-phrase similarity for compound typos
    const fullSim = arabicSimilarity(qBare, tBare);
    if (qBare.length >= 4 && fullSim >= 0.7) {
      return { score: Math.round(fullSim * 45), matchType: 'fuzzy', hitRatio: fullSim };
    }
    return { score: 0, matchType: 'none', hitRatio: 0 };
  }

  // Substring bonus when entire query appears verbatim
  if (qBare.length >= 3 && tBare.includes(qBare)) {
    total += 35;
    if (typeRank.contains > typeRank[bestType]) bestType = 'contains';
  } else if (tBare.length >= 4 && qBare.includes(tBare)) {
    total += 18;
  }

  // All tokens matched bonus (prevents partial single-word collision outranking full name)
  if (qTokens.length > 1 && hits === qTokens.length) {
    total += 35;
  } else if (qTokens.length > 1 && hitRatio < 0.5) {
    // Weak single-word hit in a long name gets dampened
    total = Math.round(total * 0.55);
  }

  return { score: total, matchType: bestType, hitRatio };
}

function addDaysISO(baseIso, deltaDays) {
  const parts = String(baseIso || todayISO()).slice(0, 10).split('-').map(Number);
  const d = new Date(Date.UTC(parts[0] || 2026, (parts[1] || 1) - 1, parts[2] || 1));
  d.setUTCDate(d.getUTCDate() + deltaDays);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatISODate(y, m, day) {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Parses natural Arabic date expressions into `{ from, to, label, matchedText }` or null.
 * Understands: اليوم، أمس، البارحة، أول أمس، قبل يومين، قبل أسبوع، آخر N أيام، هذا الأسبوع،
 * بداية الشهر / هذا الشهر، الشهر الماضي، وتواريخ YYYY-MM-DD / DD/MM/YYYY.
 */
export function parseNaturalDateRange(rawText, refTodayIso = todayISO()) {
  const clean = normalizeDigits(String(rawText || '')).trim();
  const norm = normalizeForSearch(clean);
  if (!norm) return null;

  const baseParts = String(refTodayIso).slice(0, 10).split('-').map(Number);
  const by = baseParts[0] || 2026;
  const bm = baseParts[1] || 1;
  const bd = baseParts[2] || 1;

  // 1. Explicit ISO date (YYYY-MM-DD or YYYY/MM/DD)
  const isoMatch = clean.match(/\b(20\d{2})[-\/](0?[1-9]|1[0-2])[-\/](0?[1-9]|[12]\d|3[01])\b/);
  if (isoMatch) {
    const iso = formatISODate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
    return { from: iso, to: iso, label: iso, matchedText: isoMatch[0] };
  }

  // 2. Explicit DD/MM/YYYY
  const dmyMatch = clean.match(/\b(0?[1-9]|[12]\d|3[01])[-\/](0?[1-9]|1[0-2])[-\/](20\d{2})\b/);
  if (dmyMatch) {
    const iso = formatISODate(Number(dmyMatch[3]), Number(dmyMatch[2]), Number(dmyMatch[1]));
    return { from: iso, to: iso, label: iso, matchedText: dmyMatch[0] };
  }

  // 3. Before N days / last N days
  const daysMatch = norm.match(/(?:قبل|اخر|خلال|منذ)\s*(\d+)\s*(?:ايام|يوم)/);
  if (daysMatch) {
    const n = Math.max(1, Math.min(365, parseInt(daysMatch[1], 10) || 1));
    return {
      from: addDaysISO(refTodayIso, -n),
      to: refTodayIso,
      label: n === 1 ? 'أمس' : `آخر ${n} أيام`,
      matchedText: daysMatch[0],
    };
  }

  // 4. First yesterday / two days ago
  if (/(?:اول\s*امس|قبل\s*امس|قبل\s*يومين|قبل\s*البارحه)/.test(norm)) {
    const target = addDaysISO(refTodayIso, -2);
    return { from: target, to: target, label: 'قبل يومين', matchedText: 'اول امس' };
  }

  // 5. Yesterday
  const yestMatch = norm.match(/(?:^|\s)(?:من\s*)?(امس|الامس|البارحه|مبارح|امبارح)(?=$|\s)/);
  if (yestMatch) {
    const y = addDaysISO(refTodayIso, -1);
    return { from: y, to: y, label: 'أمس', matchedText: yestMatch[1] };
  }

  // 6. Today
  const todayMatch = norm.match(/(?:^|\s)(?:من\s*)?(اليوم|النهارده|تاريخ\s*اليوم)(?=$|\s)/);
  if (todayMatch) {
    return { from: refTodayIso, to: refTodayIso, label: 'اليوم', matchedText: todayMatch[1] };
  }

  // 7. Week expressions
  if (/(?:قبل\s*اسبوع|اخر\s*اسبوع|خلال\s*اسبوع|الاسبوع\s*الماضي|الاسبوع\s*اللي\s*فات|اسبوع\s*فات)/.test(norm)) {
    return {
      from: addDaysISO(refTodayIso, -7),
      to: refTodayIso,
      label: 'آخر أسبوع',
      matchedText: 'قبل اسبوع',
    };
  }
  if (/(?:هذا\s*الاسبوع|الاسبوع\s*الحالي|بدايه\s*الاسبوع)/.test(norm)) {
    const d = new Date(Date.UTC(by, bm - 1, bd));
    // Yemen week starts Saturday (getUTCDay(): Sat=6, Sun=0, ...)
    const dayOfWeek = d.getUTCDay();
    const diffFromSat = (dayOfWeek + 1) % 7;
    return {
      from: addDaysISO(refTodayIso, -diffFromSat),
      to: refTodayIso,
      label: 'هذا الأسبوع',
      matchedText: 'هذا الاسبوع',
    };
  }

  // 8. Month expressions
  if (/(?:الشهر\s*الماضي|الشهر\s*اللي\s*فات|شهر\s*فات)/.test(norm)) {
    const prevEnd = new Date(Date.UTC(by, bm - 1, 0));
    const py = prevEnd.getUTCFullYear();
    const pm = prevEnd.getUTCMonth() + 1;
    const lastDay = prevEnd.getUTCDate();
    return {
      from: formatISODate(py, pm, 1),
      to: formatISODate(py, pm, lastDay),
      label: 'الشهر الماضي',
      matchedText: 'الشهر الماضي',
    };
  }
  if (/(?:بدايه\s*الشهر|اول\s*الشهر|هذا\s*الشهر|الشهر\s*الحالي|خلال\s*الشهر)/.test(norm)) {
    return {
      from: formatISODate(by, bm, 1),
      to: refTodayIso,
      label: 'من بداية الشهر',
      matchedText: 'بداية الشهر',
    };
  }

  return null;
}

const QUERY_STOP_TOKENS = new Set([
  'فاتوره', 'فاتورت', 'فواتير', 'سند', 'وصل', 'ايصال', 'كشف', 'تقرير', 'ملخص', 'بيان',
  'مبيعات', 'مشتريات', 'بيع', 'شراء', 'البيع', 'الشراء', 'مبيع', 'مشتري',
  'كاشير', 'تدقيق', 'مدققه', 'مدقق',
  'نقدي', 'نقديه', 'نقد', 'كاش', 'اجل', 'اجله', 'دين', 'ديون', 'الاجل', 'الديون', 'على', 'حساب', 'رصيد', 'ارصده', 'ذمم', 'ذمه',
  'مورد', 'موردين', 'عميل', 'عملاء', 'زبون', 'زبائن', 'تاجر', 'شخص',
  'صنف', 'اصناف', 'منتج', 'منتجات', 'بضاعه', 'سعر', 'اسعار',
  'كم', 'هل', 'ما', 'هو', 'هي', 'هم', 'هن', 'في', 'من', 'عن', 'الي', 'اللي', 'هذا', 'هذه', 'ذلك', 'تلك',
  'اريد', 'ابغى', 'ابغا', 'بدي', 'عايز', 'هات', 'اعطني', 'اعطيني', 'عطني', 'وريني', 'شوف', 'ابحث', 'دور', 'عرض', 'اعرض', 'اذكر', 'اذكرلي', 'قول', 'قلي', 'قل',
  'لي', 'لنا', 'له', 'لها', 'لهم', 'عليه', 'عليها', 'تبع', 'حق', 'مال', 'بتاع', 'باسم', 'اسم', 'رقم', 'برقم', 'بتاريخ', 'تاريخ', 'يوم', 'ايام',
  'اليوم', 'امس', 'الامس', 'البارحه', 'مبارح', 'امبارح', 'اول', 'قبل', 'اسبوع', 'الاسبوع', 'شهر', 'الشهر', 'بدايه', 'الماضي', 'الحالي', 'اللي', 'فات', 'خلال', 'اخر', 'احدث', 'جديد', 'جديده', 'كل', 'جميع',
  'تفاصيل', 'بنود', 'محتوى', 'معلومات', 'ممكن', 'لو', 'سمحت', 'طيب', 'نعم', 'اوكي', 'يعني', 'قصدك', 'قصدي', 'اقصد', 'كانت', 'كان', 'موجوده', 'موجود', 'نفسه', 'نفسها', 'النهارده', 'منذ', 'مع', 'عند', 'عندي',
  'اعدادات', 'الاعدادات', 'اعداد', 'ضريبه', 'الضريبه', 'عمله', 'العمله', 'متجر', 'المتجر', 'منشاه', 'المنشاه',
  'زياده', 'زيادات', 'ارتفاع', 'تنبيه', 'تنبيهات', 'فروقات', 'فرق', 'فارق', 'مقارنه', 'وين', 'ايش', 'وش', 'شو', 'كيف', 'اي',
  'الو', 'الوا', 'الوو', 'هلو', 'هاي', 'هلا', 'ياهلا', 'اهلا', 'اهلين', 'مرحبا', 'مراحب', 'سلام', 'السلام', 'عليكم',
  'صباح', 'مساء', 'الخير', 'النور', 'كيفك', 'حالك', 'اخبارك', 'شلونك', 'شكرا', 'مشكور', 'تسلم', 'تمام', 'اوك', 'اوكي',
  'hello', 'hi', 'hey', 'ok', 'okay', 'thanks', 'help',
]);

function isFilterStopToken(tok) {
  if (!tok || tok.length < 2) return true;
  if (QUERY_STOP_TOKENS.has(tok)) return true;
  const bare = stripLeadingAlTokens(tok);
  if (QUERY_STOP_TOKENS.has(bare)) return true;
  if (tok.startsWith('و') && tok.length > 3) {
    const noW = tok.slice(1);
    if (QUERY_STOP_TOKENS.has(noW) || QUERY_STOP_TOKENS.has(stripLeadingAlTokens(noW))) return true;
  }
  return false;
}

/**
 * Extracts explicit filters (date, paymentType, scope, invoiceNumber, entityQuery)
 * and merges short follow-up clarifications with previous `lastSearch` context.
 */
export function parseSearchQueryFilters(rawQuestion, prevSearch = null, refTodayIso = todayISO()) {
  const conv = detectConversationalIntent(rawQuestion);
  const effectiveRaw = conv.kind ? '' : (conv.strippedQuery || String(rawQuestion || ''));
  const clean = normalizeDigits(effectiveRaw).trim();
  const norm = normalizeForSearch(clean);

  // 1. Date range
  const dateRange = parseNaturalDateRange(clean, refTodayIso);

  // 2. Payment type
  let paymentType = '';
  const hasCash = /(?:^|\s)(?:نقدي|نقديه|نقد|كاش|النقدي|النقديه|بالكاش)(?=$|\s)/.test(norm);
  const hasCredit = /(?:^|\s)(?:اجل|اجله|الاجل|الاجله|دين|بالدين|على الحساب|الذمه)(?=$|\s)/.test(norm);
  if (hasCash && !hasCredit) paymentType = 'cash';
  else if (hasCredit && !hasCash) paymentType = 'credit';

  // 3. Explicit scope (NEVER assume purchase vs sales unless explicitly stated!)
  const mentionsSales = /(?:مبيعات|بيع|البيع|كاشير|عميل|عملاء|زبون|زبائن)/.test(norm);
  const mentionsPurchases = /(?:مشتريات|شراء|الشراء|مورد|موردين|تدقيق|مدقق)/.test(norm);
  const mentionsDebts = /(?:^|\s)(?:دين|ديون|الديون|ذمم|ذمه|ارصده|رصيد)(?=$|\s)|اجمالي\s*الاجل|من\s*عليه|كم\s*عليه|عليه\s*كم/.test(norm);
  const mentionsItems = /(?:اصناف|الاصناف|صنف|منتج|منتجات|كم\s*سعر|اخر\s*سعر|سعر\s+|اسعار)/.test(norm);
  const mentionsSettings = /(?:اعدادات|الاعدادات|الضريبه\s*الافتراضيه|العمله\s*الافتراضيه|اسم\s*المنشاه|اسم\s*المتجر|هامش\s*التقريب|وضع\s*الذكاء)/.test(norm);

  let scope = 'all';
  if (mentionsSettings && !mentionsSales && !mentionsPurchases) scope = 'settings';
  // Queries like "آخر سعر شراء [صنف]" ask about item price AND purchase history -> keep scope 'all'!
  else if (mentionsItems && mentionsPurchases) scope = 'all';
  else if (mentionsSales && !mentionsPurchases) scope = 'sales';
  else if (mentionsPurchases && !mentionsSales) scope = 'purchases';
  else if (mentionsDebts && !mentionsSales && !mentionsPurchases) scope = 'debts';
  else if (mentionsItems && !mentionsSales && !mentionsPurchases) scope = 'items';

  // 4. Explicit invoice number (#123 or "رقم 123" or "فاتورة 123")
  let invoiceNumberRef = '';
  const noMatch = clean.match(/(?:#|رقم\s+|فاتور[ةه]\s*(?:رقم\s*)?)([A-Za-z0-9\-_]{1,18})/i);
  if (noMatch && /\d/.test(noMatch[1])) {
    invoiceNumberRef = normalizeDigits(noMatch[1]).replace(/^#+/, '').toLowerCase();
  }

  // 5. Remaining entity query tokens
  let withoutDates = norm;
  if (dateRange?.matchedText) {
    withoutDates = withoutDates.replace(normalizeForSearch(dateRange.matchedText), ' ');
  }
  withoutDates = withoutDates
    .replace(/(?:قبل|اخر|خلال|منذ)\s*\d+\s*(?:ايام|يوم)/g, ' ')
    .replace(/(?:اول\s*امس|قبل\s*امس|قبل\s*يومين|قبل\s*البارحه|قبل\s*اسبوع|اخر\s*اسبوع|الاسبوع\s*الماضي|الاسبوع\s*اللي\s*فات|هذا\s*الاسبوع|الاسبوع\s*الحالي|الشهر\s*الماضي|الشهر\s*اللي\s*فات|بدايه\s*الشهر|اول\s*الشهر|هذا\s*الشهر|الشهر\s*الحالي)/g, ' ');

  if (invoiceNumberRef) {
    withoutDates = withoutDates.replace(new RegExp(`\\b${invoiceNumberRef.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), ' ');
  }

  const entityTokens = withoutDates
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !/^\d+$/.test(t) && !isFilterStopToken(t));

  let entityQuery = entityTokens.join(' ').trim();

  // 6. Check if this is a short follow-up clarification on the previous search!
  const prevFresh =
    prevSearch &&
    typeof prevSearch === 'object' &&
    (prevSearch.entityQuery || prevSearch.invoiceNumberRef || prevSearch.dateRange) &&
    (!prevSearch.updatedAt || Date.now() - prevSearch.updatedAt <= SEARCH_CONTEXT_TTL_MS);

  const isBroadPluralQuery = /(?:^|\s)(?:فواتير|كل|جميع|اخر|احدث)(?=$|\s)/.test(norm) &&
    !/(?:^|\s)(?:هي|هو|نفسها|نفسه|له|لها|تبعها|تبعه)(?=$|\s)/.test(norm);

  const hasRefinementSignal = Boolean(
    dateRange ||
      paymentType ||
      scope !== 'all' ||
      /(?:^|\s)(?:هي|هو|نفسها|نفسه|تفاصيل|بنود|الاصناف|المزيد|اقرب|اعطني\s*تفاصيلها)(?=$|\s)/.test(norm)
  );

  let mergedFromContext = false;
  let effectiveDateRange = dateRange;
  let effectivePaymentType = paymentType;
  let effectiveScope = scope;
  let effectiveInvNo = invoiceNumberRef;

  if (prevFresh && !entityQuery && !invoiceNumberRef && hasRefinementSignal && scope !== 'settings' && !isBroadPluralQuery) {
    mergedFromContext = true;
    entityQuery = prevSearch.entityQuery || '';
    effectiveInvNo = prevSearch.invoiceNumberRef || '';
    effectiveDateRange = dateRange || prevSearch.dateRange || null;
    effectivePaymentType = paymentType || prevSearch.paymentType || '';
    effectiveScope = scope !== 'all' ? scope : (prevSearch.scope || 'all');
  }

  const isInvoiceLookupIntent = Boolean(
    /(?:فاتوره|فواتير|سند|وصل|ايصال)/.test(norm) ||
      invoiceNumberRef ||
      mergedFromContext
  );

  return {
    rawQuestion: clean,
    normQuestion: norm,
    entityQuery,
    invoiceNumberRef: effectiveInvNo,
    dateRange: effectiveDateRange,
    paymentType: effectivePaymentType,
    scope: effectiveScope,
    isInvoiceLookupIntent,
    mergedFromContext,
    isSettingsQuery: scope === 'settings',
  };
}

// ============================================================================
// Fast Cached In-Memory Search Index
// ============================================================================

let cachedIndex = null;
let cachedRefs = null;
let cachedSig = '';

function computeQuickSig(invoices, sales, salePrices, customItems, customSuppliers, itemPacks, knownItems, settings, currency) {
  const invLast = invoices.length ? `${invoices[invoices.length - 1]?.id || ''}:${invoices[invoices.length - 1]?.updatedAt || 0}:${invoices[0]?.id || ''}` : '0';
  const saleLast = sales.length ? `${sales[sales.length - 1]?.id || ''}:${sales[sales.length - 1]?.updatedAt || 0}:${sales[0]?.id || ''}` : '0';
  const spLast = salePrices.length ? `${salePrices[salePrices.length - 1]?.key || ''}:${salePrices[salePrices.length - 1]?.updatedAt || 0}` : '0';
  return `${invoices.length}|${invLast}#${sales.length}|${saleLast}#${spLast}:${salePrices.length}#${customItems.length}#${customSuppliers.length}#${itemPacks.length}#${knownItems.length}#${currency}#${settings?.storeName || ''}#${settings?.defaultTaxRate ?? ''}#${settings?.roundingTolerance ?? ''}#${settings?.priceSpikePct ?? ''}#${settings?.aiMode || ''}`;
}

export function buildStoreSearchIndex({
  invoices = [],
  sales = [],
  salePrices = [],
  customItems = [],
  customSuppliers = [],
  itemPacks = [],
  supplierGroups = [],
  unresolvedAlerts = [],
  knownItems = [],
  settings = {},
  currency = 'YER',
} = {}) {
  const safeInv = Array.isArray(invoices) ? invoices : [];
  const safeSales = Array.isArray(sales) ? sales : [];
  const safeSp = Array.isArray(salePrices) ? salePrices : [];
  const safeCi = Array.isArray(customItems) ? customItems : [];
  const safeCs = Array.isArray(customSuppliers) ? customSuppliers : [];
  const safePacks = Array.isArray(itemPacks) ? itemPacks : [];
  const safeKnown = Array.isArray(knownItems) ? knownItems : [];
  const cur = currency || settings?.defaultCurrency || 'YER';

  const sig = computeQuickSig(safeInv, safeSales, safeSp, safeCi, safeCs, safePacks, safeKnown, settings, cur);
  if (
    cachedIndex &&
    cachedRefs &&
    cachedSig === sig &&
    cachedRefs.invoices === safeInv &&
    cachedRefs.sales === safeSales &&
    cachedRefs.salePrices === safeSp
  ) {
    return cachedIndex;
  }

  // Sales docs (cash + credit) with FULL items list
  const salesDocs = safeSales.map((s) => {
    const partyName = String(s.customerName || 'عميل نقدي').trim() || 'عميل نقدي';
    const isCredit = s.paymentType === 'credit' || s.paymentType === 'آجل';
    const items = Array.isArray(s.items)
      ? s.items.map((it) => {
          const qty = roundMoney(toNumber(it.qty, 0), 3);
          const unitPrice = roundMoney(toNumber(it.unitPrice, 0), 2);
          return {
            name: String(it.name || '').trim(),
            unit: String(it.unit || 'حبة').trim() || 'حبة',
            qty,
            unitPrice,
            lineTotal: roundMoney(toNumber(it.lineTotal, qty * unitPrice), 2),
          };
        })
      : [];
    const date = String(s.date || '').slice(0, 10);
    const itemsSearchText = items.map((it) => it.name).join(' ');
    const invNo = String(s.invoiceNumber || '').trim();
    return {
      kind: 'sale',
      id: s.id || '',
      invoiceNumber: invNo,
      invNoRef: normalizeDigits(invNo).replace(/^#+/, '').toLowerCase(),
      partyName,
      normParty: normalizeForSearch(partyName),
      date,
      paymentType: isCredit ? 'credit' : 'cash',
      paymentLabel: isCredit ? 'آجل' : 'نقدي',
      status: isCredit ? 'آجل' : 'نقدي',
      currency: s.currency || cur,
      subtotal: roundMoney(toNumber(s.subtotal, toNumber(s.total, 0)), 2),
      discount: roundMoney(toNumber(s.discount, 0), 2),
      total: roundMoney(toNumber(s.total, 0), 2),
      previousBalance: roundMoney(toNumber(s.previousBalance, 0), 2),
      notes: String(s.notes || '').trim(),
      normItems: normalizeForSearch(itemsSearchText),
      items,
      ts: Number(s.updatedAt || s.createdAt || 0),
    };
  });

  // Purchase docs with FULL items list
  const purchaseDocs = safeInv.map((inv) => {
    const partyName = String(inv.supplierName || 'مورد غير محدد').trim() || 'مورد غير محدد';
    const items = Array.isArray(inv.items)
      ? inv.items.map((it) => {
          const qty = roundMoney(toNumber(it.qty, 0), 3);
          const unitPrice = roundMoney(toNumber(it.unitPrice, 0), 2);
          return {
            name: String(it.name || '').trim(),
            unit: String(it.unit || 'حبة').trim() || 'حبة',
            qty,
            unitPrice,
            lineTotal: roundMoney(toNumber(it.lineTotal, qty * unitPrice), 2),
          };
        })
      : [];
    const status = inv.alertsResolved
      ? 'معالجة'
      : inv.audit?.status === 'discrepancy'
        ? 'فرق حسابي'
        : inv.audit?.status === 'warning'
          ? 'تنبيه'
          : 'سليمة';
    const invNo = String(inv.invoiceNumber || '').trim();
    const date = String(inv.date || '').slice(0, 10);
    const total = roundMoney(
      inv.audit?.correctedTotal ?? toNumber(inv.statedTotal, 0),
      2
    );
    return {
      kind: 'purchase',
      id: inv.id || '',
      invoiceNumber: invNo,
      invNoRef: normalizeDigits(invNo).replace(/^#+/, '').toLowerCase(),
      partyName,
      normParty: normalizeForSearch(partyName),
      date,
      paymentType: 'purchase',
      paymentLabel: 'مشتريات',
      status,
      currency: inv.currency || cur,
      subtotal: roundMoney(toNumber(inv.audit?.computedSubtotal, total), 2),
      discount: roundMoney(toNumber(inv.discount, 0), 2),
      total,
      statedTotal: inv.statedTotal === null || inv.statedTotal === undefined ? null : roundMoney(toNumber(inv.statedTotal, 0), 2),
      previousBalance: 0,
      notes: String(inv.notes || '').trim(),
      normItems: normalizeForSearch(items.map((it) => it.name).join(' ')),
      items,
      ts: Number(inv.updatedAt || inv.createdAt || 0),
    };
  });

  // Unified Customers index (ALL sales customers: cash + credit!)
  const customerMap = new Map();
  for (const s of salesDocs) {
    const key = s.normParty || 'عميل نقدي';
    const existing = customerMap.get(key) || {
      customerName: s.partyName,
      normName: key,
      invoicesCount: 0,
      cashCount: 0,
      creditCount: 0,
      cashTotal: 0,
      creditTotal: 0,
      latestBalanceDue: 0,
      latestDate: '',
      latestTs: 0,
      currency: s.currency,
    };
    existing.invoicesCount += 1;
    if (s.paymentType === 'credit') {
      existing.creditCount += 1;
      existing.creditTotal = roundMoney(existing.creditTotal + s.total, 2);
    } else {
      existing.cashCount += 1;
      existing.cashTotal = roundMoney(existing.cashTotal + s.total, 2);
    }
    if (s.ts >= existing.latestTs) {
      existing.latestTs = s.ts;
      existing.latestDate = s.date || existing.latestDate;
      if (s.previousBalance > 0) {
        existing.latestBalanceDue = roundMoney(
          s.paymentType === 'credit' ? s.previousBalance + s.total : s.previousBalance,
          2
        );
      }
    }
    customerMap.set(key, existing);
  }
  const customerDocs = Array.from(customerMap.values()).sort(
    (a, b) => b.latestTs - a.latestTs || (b.creditTotal + b.cashTotal) - (a.creditTotal + a.cashTotal)
  );

  // Suppliers docs
  const supMap = new Map();
  for (const g of supplierGroups || []) {
    const key = normalizeForSearch(g.name);
    if (!key) continue;
    supMap.set(key, {
      name: g.name,
      normName: key,
      invoiceCount: g.invoiceCount || 0,
      totalSpend: roundMoney(g.totalSpend || 0, 2),
      currency: g.currency || cur,
      latestDate: g.latestDate || '',
      unresolvedAlerts: Array.isArray(g.unresolvedAlerts) ? g.unresolvedAlerts.length : 0,
    });
  }
  for (const cs of safeCs) {
    const key = normalizeForSearch(cs.name);
    if (key && !supMap.has(key)) {
      supMap.set(key, {
        name: cs.name,
        normName: key,
        invoiceCount: 0,
        totalSpend: 0,
        currency: cur,
        latestDate: '',
        unresolvedAlerts: 0,
      });
    }
  }
  const supplierDocs = Array.from(supMap.values());

  // Items docs (pre-normalized)
  const itemDocs = (knownItems || []).map((it) => ({
    ...it,
    normName: it.normName || normalizeForSearch(it.name),
    canonicalUnit: it.canonicalUnit || normalizeUnit(it.unit || 'حبة'),
  }));

  const priceSpikes = (unresolvedAlerts || [])
    .filter((a) => a.category === 'price_spike')
    .map((a) => ({
      supplierName: a.supplierName || '',
      invoiceNumber: a.invoiceNumber || '',
      date: String(a.date || '').slice(0, 10),
      currency: a.currency || cur,
      itemName: a.issue?.itemName || '',
      prevPrice: a.issue?.prevPrice ?? null,
      newPrice: a.issue?.newPrice ?? null,
      message: a.issue?.message || '',
    }));

  const settingsSummary = {
    storeName: settings?.storeName || 'تموينات التعاون',
    defaultCurrency: cur,
    defaultTaxRate: settings?.defaultTaxRate ?? 0,
    taxInclusive: Boolean(settings?.taxInclusive),
    roundingTolerance: settings?.roundingTolerance ?? 5,
    priceSpikePct: settings?.priceSpikePct ?? 10,
    aiMode: settings?.aiMode || 'auto',
  };

  cachedIndex = {
    builtAt: Date.now(),
    currency: cur,
    salesDocs,
    purchaseDocs,
    customerDocs,
    supplierDocs,
    itemDocs,
    priceSpikes,
    settingsSummary,
    totalDocs: salesDocs.length + purchaseDocs.length + itemDocs.length + supplierDocs.length,
  };
  cachedRefs = { invoices: safeInv, sales: safeSales, salePrices: safeSp, knownItems };
  cachedSig = sig;
  return cachedIndex;
}

export function clearStoreSearchIndexCache() {
  cachedIndex = null;
  cachedRefs = null;
  cachedSig = '';
}

function inDateRange(dateStr, dateRange) {
  if (!dateRange || !dateRange.from || !dateRange.to) return true;
  const d = String(dateStr || '').slice(0, 10);
  if (!d) return false;
  return d >= dateRange.from && d <= dateRange.to;
}

function matchInvoiceDoc(doc, filters) {
  const { entityQuery, invoiceNumberRef, dateRange, paymentType } = filters;

  if (dateRange && !inDateRange(doc.date, dateRange)) return { matched: false, score: 0 };
  if (paymentType) {
    if (doc.kind !== 'sale') return { matched: false, score: 0 };
    if (doc.paymentType !== paymentType) return { matched: false, score: 0 };
  }

  let score = 0;
  let hasQueryFilter = false;

  if (invoiceNumberRef) {
    hasQueryFilter = true;
    if (doc.invNoRef === invoiceNumberRef) score += 150;
    else if (doc.invNoRef && doc.invNoRef.includes(invoiceNumberRef)) score += 90;
    else return { matched: false, score: 0 };
  }

  if (entityQuery) {
    hasQueryFilter = true;
    const partyMatch = scoreArabicQueryMatch(entityQuery, doc.partyName);
    const itemsMatch = doc.normItems ? scoreArabicQueryMatch(entityQuery, doc.normItems) : { score: 0 };
    const notesMatch = doc.notes ? scoreArabicQueryMatch(entityQuery, doc.notes) : { score: 0 };

    const bestScore = Math.max(
      partyMatch.score * 1.25,
      itemsMatch.score * 0.85,
      notesMatch.score * 0.7
    );
    // Avoid weak partial collisions (e.g. unrelated names sharing only 1 short fuzzy char)
    const minScore = entityQuery.split(/\s+/).length > 1 ? 22 : 18;
    if (bestScore < minScore) return { matched: false, score: 0 };
    score += Math.round(bestScore);
  }

  if (!hasQueryFilter) {
    // Pure date/payment/scope query (e.g. "فواتير أمس", "مبيعات نقدية")
    if (!dateRange && !paymentType) return { matched: false, score: 0 };
    score = 10;
  }

  return { matched: true, score };
}

function toInvoiceCard(doc) {
  return {
    kind: doc.kind,
    id: doc.id,
    invoiceNumber: doc.invoiceNumber || 'بدون رقم',
    partyName: doc.partyName,
    date: doc.date || '',
    paymentType: doc.paymentType,
    paymentLabel: doc.paymentLabel,
    status: doc.status,
    currency: doc.currency,
    subtotal: doc.subtotal,
    discount: doc.discount,
    total: doc.total,
    previousBalance: doc.previousBalance || 0,
    items: (doc.items || []).slice(0, 25),
    itemsTotalCount: (doc.items || []).length,
  };
}

/**
 * Runs a comprehensive search across ALL store sources simultaneously.
 * Never assumes purchases vs sales. Returns grouped matches, invoiceCards, near suggestions, and fallback date hints.
 */
export function runUnifiedStoreSearch(index, filters) {
  const scope = filters.scope || 'all';
  const searchSales = scope === 'all' || scope === 'sales' || scope === 'debts';
  const searchPurchases = scope === 'all' || scope === 'purchases';
  const searchCustomers = scope === 'all' || scope === 'sales' || scope === 'debts';
  const searchSuppliers = scope === 'all' || scope === 'purchases';
  const searchItems = scope === 'all' || scope === 'items';

  const sortByScoreThenNewest = (a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const d = String(b.doc.date || '').localeCompare(String(a.doc.date || ''));
    if (d !== 0) return d;
    return (b.doc.ts || 0) - (a.doc.ts || 0);
  };

  // 1. Sales invoices
  const matchedSales = [];
  if (searchSales) {
    for (const doc of index.salesDocs) {
      if (scope === 'debts' && doc.paymentType !== 'credit') continue;
      const m = matchInvoiceDoc(doc, filters);
      if (m.matched) matchedSales.push({ doc, score: m.score });
    }
    matchedSales.sort(sortByScoreThenNewest);
  }

  // 2. Purchase invoices
  const matchedPurchases = [];
  if (searchPurchases) {
    for (const doc of index.purchaseDocs) {
      const m = matchInvoiceDoc(doc, filters);
      if (m.matched) matchedPurchases.push({ doc, score: m.score });
    }
    matchedPurchases.sort(sortByScoreThenNewest);
  }

  // 3. Customers (all cash + credit)
  const matchedCustomers = [];
  if (searchCustomers && filters.entityQuery) {
    for (const c of index.customerDocs) {
      const m = scoreArabicQueryMatch(filters.entityQuery, c.customerName);
      if (m.score >= 20) matchedCustomers.push({ customer: c, score: m.score });
    }
    matchedCustomers.sort((a, b) => b.score - a.score);
  }

  // 4. Suppliers
  const matchedSuppliers = [];
  if (searchSuppliers && filters.entityQuery) {
    for (const s of index.supplierDocs) {
      const m = scoreArabicQueryMatch(filters.entityQuery, s.name);
      if (m.score >= 20) matchedSuppliers.push({ supplier: s, score: m.score });
    }
    matchedSuppliers.sort((a, b) => b.score - a.score);
  }

  // 5. Items
  const matchedItems = [];
  if (searchItems && filters.entityQuery) {
    const seen = new Set();
    for (const it of index.itemDocs) {
      const m = scoreArabicQueryMatch(filters.entityQuery, it.name);
      if (m.score >= 20) {
        const key = `${it.normName}__${it.canonicalUnit}`;
        if (seen.has(key)) continue;
        seen.add(key);
        matchedItems.push({ item: it, score: m.score });
      }
    }
    matchedItems.sort((a, b) => b.score - a.score);
  }

  // 6. If date/payment filter gave 0 invoice matches for a known entity, find SAME entity without date/payment
  // so we can give a genuinely helpful answer ("لا توجد بأمس، لكن توجد بتاريخ كذا")!
  let alternateDateMatches = [];
  if (
    filters.entityQuery &&
    (filters.dateRange || filters.paymentType) &&
    matchedSales.length === 0 &&
    matchedPurchases.length === 0
  ) {
    const relaxedFilters = {
      ...filters,
      dateRange: null,
      paymentType: '',
      scope: 'all',
    };
    for (const doc of [...index.salesDocs, ...index.purchaseDocs]) {
      const m = matchInvoiceDoc(doc, relaxedFilters);
      if (m.matched) alternateDateMatches.push({ doc, score: m.score });
    }
    alternateDateMatches.sort(sortByScoreThenNewest);
  }

  // 7. Close fuzzy "Did you mean?" suggestions (ONLY genuinely close names from ALL sources, never random!)
  let suggestions = [];
  const totalFound =
    matchedSales.length +
    matchedPurchases.length +
    matchedCustomers.length +
    matchedSuppliers.length +
    matchedItems.length;

  if (totalFound === 0 && filters.entityQuery) {
    const qBare = stripLeadingAlTokens(normalizeForSearch(filters.entityQuery));
    const qSkel = arabicPhoneticSkeleton(filters.entityQuery);
    const pool = [];
    for (const c of index.customerDocs) {
      pool.push({ label: c.customerName, kind: 'عميل', kindKey: 'customer' });
    }
    for (const s of index.supplierDocs) {
      pool.push({ label: s.name, kind: 'مورد', kindKey: 'supplier' });
    }
    const seenItems = new Set();
    for (const it of index.itemDocs) {
      if (seenItems.has(it.normName)) continue;
      seenItems.add(it.normName);
      pool.push({ label: it.name, kind: 'صنف', kindKey: 'item' });
    }
    const seenSug = new Set();
    const scored = [];
    for (const entry of pool) {
      const norm = stripLeadingAlTokens(normalizeForSearch(entry.label));
      if (!norm || seenSug.has(`${entry.kindKey}:${norm}`)) continue;
      seenSug.add(`${entry.kindKey}:${norm}`);
      const sim = arabicSimilarity(qBare, norm);
      const skelSim =
        qSkel.length >= 2 ? arabicSimilarity(qSkel, arabicPhoneticSkeleton(entry.label)) : 0;
      const best = Math.max(sim, skelSim * 0.95);
      // Strict threshold >= 0.52 so unrelated suppliers are NEVER suggested!
      if (best >= 0.52) {
        scored.push({ ...entry, score: best });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    suggestions = scored.slice(0, 5);
  }

  // Merge invoice cards prioritizing highest score, showing up to 5 full cards
  const allMatchedInvoices = [
    ...matchedSales.map((x) => ({ ...x, priority: 1 })),
    ...matchedPurchases.map((x) => ({ ...x, priority: 0 })),
  ].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const d = String(b.doc.date || '').localeCompare(String(a.doc.date || ''));
    if (d !== 0) return d;
    return b.doc.ts - a.doc.ts;
  });

  const invoiceCards = allMatchedInvoices.slice(0, 5).map(({ doc }) => toInvoiceCard(doc));

  return {
    filters,
    matchedSales: matchedSales.map((x) => x.doc),
    matchedPurchases: matchedPurchases.map((x) => x.doc),
    matchedCustomers: matchedCustomers.map((x) => x.customer),
    matchedSuppliers: matchedSuppliers.map((x) => x.supplier),
    matchedItems: matchedItems.map((x) => x.item),
    invoiceCards,
    alternateDateMatches: alternateDateMatches.slice(0, 3).map((x) => x.doc),
    suggestions,
    totalFound,
  };
}
