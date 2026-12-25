// Quick Cashier Order Parser — WhatsApp Text & Handwritten Order Sheet AI + Offline Arabic Parser
import { runGeminiJsonPrompt } from './ai.js';
import { normalizeArabic, toNumber } from './utils.js';

const SALES_ORDER_PROMPT = `أنت مساعد كاشير محترف في تموينات التعاون للمواد الغذائية والبهارات.
استخرج طلب العميل من النص أو صورة ورقة الطلبات إلى قائمة أصناف منظمة فقط (بدون اختراع أسعار).
مهم جداً:
- التزم بأسماء الأصناف والوحدات كما كتبها العميل.
- إذا ذُكر اسم العميل في أعلى الرسالة/الورقة استخرجه، وإلا اتركه فارغاً "".
- حوّل الأرقام العربية (٠١٢٣٤٥٦٧٨٩) إلى أرقام عادية.
- الوحدة الشائعة: كرتون، شدة، كيس، تنك، دبة، علبة، حبة، شنطة، درزن، باكت، عروسة، كيلو (إذا لم تُذكر اجعلها "حبة").
- إذا لم تُذكر الكمية اجعلها 1.
أرجع JSON فقط بهذا الشكل:
{
  "customerName": "",
  "items": [
    { "name": "اسم الصنف", "unit": "وحدة", "qty": 1 }
  ]
}`;

// Ordered longest-first so compound words match accurately
const UNIT_PATTERNS = [
  { regex: /^(?:كراتين|كرتونة|كرتونه|كرتون|كر|ctn|carton)$/i, label: 'كرتون' },
  { regex: /^(?:شدات|شدة|شده|شد|ربطة|ربطه|bundle)$/i, label: 'شدة' },
  { regex: /^(?:أكياس|اكياس|كيس|شوال|bag)$/i, label: 'كيس' },
  { regex: /^(?:تنكات|تنكة|تنكه|تنك|tin)$/i, label: 'تنك' },
  { regex: /^(?:دبات|دبة|دبه|جالون|غالون|gallon)$/i, label: 'دبة' },
  { regex: /^(?:عرايس|عروسة|عروسه|رباط)$/i, label: 'عروسة' },
  { regex: /^(?:علب|علبة|علبه|قارورة|قاروره|can)$/i, label: 'علبة' },
  { regex: /^(?:شنط|شنطة|شنطه)$/i, label: 'شنطة' },
  { regex: /^(?:درازن|درزن|دستة|دسته|در|dozen|dz)$/i, label: 'درزن' },
  { regex: /^(?:باكيتات|باكيت|باكت|بكت|عبوة|عبوه|pack|pkt)$/i, label: 'باكت' },
  { regex: /^(?:حبات|حبة|حبه|حب|قطع|قطعة|قطعه|مفرد|pcs?|piece)$/i, label: 'حبة' },
  { regex: /^(?:كيلوجرام|كيلوغرام|كيلو|كجم|kg)$/i, label: 'كيلو' },
];

const GREETING_NOISE_RE =
  /^(?:السلام\s+عليكم|وعليكم\s+السلام|صباح\s+الخير|مساء\s+الخير|اهلا|أهلاً|مرحبا|مرحباً|لو\s+سمحت|تكرم|ارسل\s+لي|أرسل\s+لي|نرجو\s+ارسال|الطلبات|الطلب|المطلوب|شكراً|شكرا|جزاك\s+الله|تحياتي|بارك\s+الله|يعطيك\s+العافية|الله\s+يعطيك)/i;

const CUSTOMER_LINE_RE = /^(?:العميل|اسم\s+العميل|المحل|البقالة|بقالة|الزبون|الأخ|الاخ|من)\s*[:：\-]\s*(.+)$/i;

function canonicalDisplayUnit(token) {
  const clean = normalizeArabic(token || '').replace(/[^\p{L}\p{N}]+/gu, '');
  if (!clean) return null;
  for (const p of UNIT_PATTERNS) {
    if (p.regex.test(clean) || p.regex.test(String(token || '').trim())) {
      return p.label;
    }
  }
  return null;
}

function parseArabicQuantityToken(token) {
  const t = normalizeArabic(token || '').trim();
  if (!t) return null;
  if (t === 'نصف' || t === 'نص') return 0.5;
  if (t === 'ربع') return 0.25;
  if (/^\d+(?:\.\d+)?$/.test(t)) {
    const n = parseFloat(t);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

function cleanOrderLine(rawLine) {
  return String(rawLine || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/٫/g, '.')
    // Strip leading bullets, dashes, emojis, numbering like "1)" "1." "1-"
    .replace(/^[\s•●▪︎◦·\-–—*✓✔✅🔹🔸➡️👈\u200f\u200e]+/, '')
    .replace(/^\d+\s*[).:\-–—]\s*/, '')
    .replace(/[\u200f\u200e]/g, '')
    .trim();
}

/**
 * Deterministic offline Arabic WhatsApp order parser.
 * Extracts customer name (if stated) and [{ name, unit, qty }] from free-form lines.
 */
export function parseSalesOrderTextLocally(rawText) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!text) return { customerName: '', items: [] };

  let customerName = '';
  const items = [];

  for (const origLine of text.split('\n')) {
    const trimmedOrig = origLine.replace(/[\u200f\u200e]/g, '').trim();
    if (!trimmedOrig) continue;

    // Customer name detection
    const custMatch = trimmedOrig.match(CUSTOMER_LINE_RE);
    if (custMatch && custMatch[1]) {
      customerName = custMatch[1].trim();
      continue;
    }

    const line = cleanOrderLine(trimmedOrig);
    if (!line || line.length < 2) continue;

    // Skip standalone greeting / closing lines without numbers
    if (GREETING_NOISE_RE.test(line) && !/\d/.test(line) && !canonicalDisplayUnit(line.split(/\s+/)[0])) {
      continue;
    }

    // Handle pipe-separated lines: "اسم الصنف | وحدة | كمية" OR "اسم الصنف | كمية"
    if (line.includes('|')) {
      const cols = line.split('|').map((c) => c.trim()).filter(Boolean);
      if (cols.length >= 2) {
        let name = cols[0];
        let unit = 'حبة';
        let qty = 1;
        if (cols.length >= 3) {
          const maybeUnit1 = canonicalDisplayUnit(cols[1]);
          const maybeQty1 = parseArabicQuantityToken(cols[1]);
          const maybeUnit2 = canonicalDisplayUnit(cols[2]);
          const maybeQty2 = parseArabicQuantityToken(cols[2]);
          if (maybeUnit1) {
            unit = maybeUnit1;
            qty = maybeQty2 ?? 1;
          } else if (maybeQty1 !== null) {
            qty = maybeQty1;
            unit = maybeUnit2 || cols[2] || 'حبة';
          } else {
            unit = cols[1] || 'حبة';
            qty = toNumber(cols[2], 1) || 1;
          }
        } else {
          const maybeQty = parseArabicQuantityToken(cols[1]);
          if (maybeQty !== null) {
            qty = maybeQty;
          } else {
            unit = canonicalDisplayUnit(cols[1]) || cols[1];
          }
        }
        if (name) items.push({ name: name.trim(), unit, qty });
        continue;
      }
    }

    // Split into tokens for flexible Arabic order patterns:
    // e.g. "2 كرتون ماء شملان", "ماء شملان 2 كرتون", "ماء شملان × 3 شدة", "نص كرتون سكر"
    const normalized = line.replace(/[×xX*]/g, ' × ').replace(/[,،]+/g, ' ').replace(/\s+/g, ' ').trim();
    const tokens = normalized.split(' ').filter(Boolean);
    const WEIGHT_SIZE_RE = /^(?:كيلو|كيلوجرام|كيلوغرام|كجم|جم|جرام|غرام|مل|ملي|لتر|ليتر|kg|g|ml|l)$/i;
    const hasContainerUnit = tokens.some((t) => {
      const u = canonicalDisplayUnit(t);
      return Boolean(u && u !== 'كيلو');
    });

    let qty = null;
    let unit = null;
    const keepTokens = [];

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === '×' || tok === '-' || tok === '–' || tok === '—' || tok === ':') {
        continue;
      }

      // Check inline qty+unit like "2كرتون" or "3حبات"
      const joined = tok.match(/^(\d+(?:\.\d+)?)([\u0600-\u06FFa-zA-Z]+)$/);
      if (joined) {
        const jQty = parseFloat(joined[1]);
        const jUnit = canonicalDisplayUnit(joined[2]);
        if (jUnit && jUnit !== 'كيلو' && qty === null && unit === null) {
          qty = jQty;
          unit = jUnit;
          continue;
        }
      }

      // Keep size/weight pair inside product name (e.g. "أرز بسمتي 10 كيلو كيس 2")
      const nextRawTok = i + 1 < tokens.length ? normalizeArabic(tokens[i + 1]) : '';
      const isSizeNumber =
        parseArabicQuantityToken(tok) !== null &&
        WEIGHT_SIZE_RE.test(nextRawTok) &&
        (hasContainerUnit || i > 0);
      if (isSizeNumber && hasContainerUnit) {
        keepTokens.push(tok, tokens[i + 1]);
        i += 1;
        continue;
      }

      // Check if token is a unit word
      const detectedUnit = canonicalDisplayUnit(tok);
      const isWeightSuffixAfterProduct =
        detectedUnit === 'كيلو' &&
        i > 1 &&
        parseArabicQuantityToken(tokens[i - 1]) !== null &&
        keepTokens.length > 0;

      // Capture qty + unit pair at start of line: "2 كرتون ..."
      if (qty === null && i === 0) {
        const q = parseArabicQuantityToken(tok);
        if (q !== null) {
          qty = q;
          if (i + 1 < tokens.length) {
            const nextUnit = canonicalDisplayUnit(tokens[i + 1]);
            if (nextUnit) {
              unit = nextUnit;
              i += 1;
            }
          }
          continue;
        }
      }

      // Capture standalone unit right at start without qty: "كرتون ماء شملان"
      if (unit === null && i === 0 && detectedUnit) {
        unit = detectedUnit;
        continue;
      }

      // Capture trailing qty + unit or unit + qty (e.g. "ماء شملان كرتون 2" or "ماء شملان 2 كرتون")
      if (qty === null && !isWeightSuffixAfterProduct) {
        const q = parseArabicQuantityToken(tok);
        if (q !== null) {
          const nextUnit = i + 1 < tokens.length ? canonicalDisplayUnit(tokens[i + 1]) : null;
          const prevTok = i > 0 ? tokens[i - 1] : '';
          const afterSep = prevTok === '×' || prevTok === '-' || prevTok === ':';
          const isLastToken = i === tokens.length - 1;
          if (nextUnit || isLastToken || afterSep) {
            qty = q;
            if (nextUnit && nextUnit !== 'كيلو') {
              unit = unit || nextUnit;
              i += 1;
            } else if (nextUnit === 'كيلو' && unit === null && !afterSep && keepTokens.length === 0) {
              unit = nextUnit;
              i += 1;
            } else if (nextUnit === 'كيلو' && i + 1 === tokens.length - 1 && unit === null) {
              unit = nextUnit;
              i += 1;
            }
            continue;
          }
        }
      }

      if (unit === null && detectedUnit && !isWeightSuffixAfterProduct) {
        const isLast = i === tokens.length - 1;
        const nextIsQty = i + 1 < tokens.length && parseArabicQuantityToken(tokens[i + 1]) !== null;
        if (isLast || nextIsQty) {
          unit = detectedUnit;
          continue;
        }
      }

      keepTokens.push(tok);
    }

    const name = keepTokens.join(' ').replace(/^[-–—:،,\s]+|[-–—:،,\s]+$/g, '').trim();
    if (name && name.length >= 2) {
      items.push({
        name,
        unit: unit || 'حبة',
        qty: qty && qty > 0 ? qty : 1,
      });
    }
  }

  return { customerName, items };
}

function normalizeAiOrderResult(raw) {
  const customerName = String(raw?.customerName || '').trim();
  const rawItems = Array.isArray(raw?.items) ? raw.items : [];
  const items = rawItems
    .map((it) => {
      const name = String(it?.name || '').trim();
      const unit = String(it?.unit || 'حبة').trim() || 'حبة';
      const qtyRaw = toNumber(it?.qty, 1);
      return {
        name,
        unit,
        qty: qtyRaw > 0 ? qtyRaw : 1,
      };
    })
    .filter((it) => it.name.length > 0);
  return { customerName, items };
}

/**
 * Parses a customer WhatsApp message or photographed order sheet using Gemini AI
 * (reusing the app's 404 fallback chain), with automatic offline local fallback for text.
 */
export async function parseSalesOrderWithAI({
  text = '',
  imageBase64 = '',
  mimeType = 'image/jpeg',
  settings = {},
}) {
  const hasText = Boolean(String(text || '').trim());
  const hasImage = Boolean(imageBase64);

  if (!hasText && !hasImage) {
    return { ok: false, error: 'أدخل نص الطلب أو اختر صورة ورقة الطلبات أولاً.' };
  }

  const aiRes = await runGeminiJsonPrompt({
    prompt: SALES_ORDER_PROMPT,
    rawText: hasText ? `رسالة طلب العميل:\n${text.trim()}` : '',
    imageBase64,
    mimeType,
    settings,
  });

  if (aiRes.ok) {
    const parsed = normalizeAiOrderResult(aiRes.data);
    if (parsed.items.length > 0) {
      return {
        ok: true,
        source: 'ai_gemini',
        model: aiRes.model,
        ...parsed,
      };
    }
  }

  // Graceful offline / no-key / error fallback for text orders
  if (hasText) {
    const localParsed = parseSalesOrderTextLocally(text);
    if (localParsed.items.length > 0) {
      return {
        ok: true,
        source: 'smart_local',
        fallbackNotice: aiRes.error
          ? `${aiRes.error} — تم استخراج الأصناف بالمحلل العربي المحلي.`
          : 'تم استخراج الأصناف بالمحلل العربي المحلي بنجاح.',
        ...localParsed,
      };
    }
  }

  return {
    ok: false,
    error:
      aiRes.error ||
      'تعذر استخراج أصناف واضحة. تأكد من وضوح النص أو الصورة أو أضف الأصناف يدوياً.',
  };
}
