// AI Vision & Smart Local Receipt Parsing Engine
import { todayISO, toNumber } from './utils.js';

const GEMINI_MODEL = 'gemini-2.5-flash';

const DIRECT_PROMPT = `أنت مدقق فواتير مشتريات محترف. استخرج البيانات كما هي مطبوعة حرفياً دون تصحيح الأخطاء الحسابية للمورد.
أعد كائن JSON فقط بالحقول التالية:
{
  "supplierName": "اسم المورد",
  "invoiceNumber": "رقم الفاتورة",
  "date": "YYYY-MM-DD",
  "currency": "YER أو SAR أو USD أو AED",
  "statedSubtotal": number أو null,
  "discount": number,
  "taxRate": number,
  "statedTax": number أو null,
  "statedTotal": number,
  "aiSummary": "ملاحظة مختصرة بالعربية عن وضوح الفاتورة أو أي رسوم إضافية",
  "items": [
    { "name": "اسم الصنف", "qty": number, "unit": "وحدة", "unitPrice": number, "discount": number, "lineTotal": number }
  ]
}`;

/**
 * Offline-first Smart Arabic/English Invoice Text Parser.
 * Works immediately with zero API keys on WhatsApp/SMS/copied OCR invoice text.
 */
export function parseInvoiceTextLocally(rawText, defaultCurrency = 'YER') {
  const text = String(rawText || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/٫/g, '.');

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let supplierName = '';
  let invoiceNumber = '';
  let date = '';
  let currency = defaultCurrency;
  let statedTotal = '';
  let statedSubtotal = '';
  let discount = 0;
  let taxRate = 0;
  let statedTax = '';
  const items = [];

  if (/ر\.?\s*س|SAR|ريال\s*سعودي/i.test(text)) currency = 'SAR';
  else if (/د\.?\s*إ|AED|درهم/i.test(text)) currency = 'AED';
  else if (/\$|USD|دولار/i.test(text)) currency = 'USD';
  else if (/ر\.?\s*ي|YER|ريال\s*يمني/i.test(text)) currency = 'YER';

  for (const line of lines) {
    // Supplier detection
    const supMatch = line.match(/(?:المورد|الشركة|مؤسسة|من|متجر)\s*[:\-]?\s*(.+)/i);
    if (supMatch && !supplierName && !/(?:فاتورة|اجمالي|مجموع|تاريخ)/.test(supMatch[1])) {
      supplierName = supMatch[1].trim();
      continue;
    }

    // Invoice number
    const numMatch = line.match(/(?:رقم\s*الفاتورة|فاتورة\s*رقم|رقم|INV|NO\.?)\s*[:\-#]?\s*([A-Z0-9\-\/]{2,20})/i);
    if (numMatch && !invoiceNumber) {
      invoiceNumber = numMatch[1].trim();
      continue;
    }

    // Date (YYYY-MM-DD or DD/MM/YYYY)
    const isoDate = line.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    const dmyDate = line.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
    if (!date && isoDate) {
      date = `${isoDate[1]}-${isoDate[2].padStart(2, '0')}-${isoDate[3].padStart(2, '0')}`;
      continue;
    } else if (!date && dmyDate) {
      date = `${dmyDate[3]}-${dmyDate[2].padStart(2, '0')}-${dmyDate[1].padStart(2, '0')}`;
      continue;
    }

    // Grand total
    if (/(?:الإجمالي|الاجمالي|المجموع النهائي|الصافي|المطلوب|Total)/i.test(line)) {
      const nums = line.match(/\d[\d,]*(?:\.\d+)?/g);
      if (nums && nums.length) {
        statedTotal = toNumber(nums[nums.length - 1]);
      }
      continue;
    }

    // Subtotal
    if (/(?:المجموع الفرعي|قبل الضريبة|Subtotal)/i.test(line)) {
      const nums = line.match(/\d[\d,]*(?:\.\d+)?/g);
      if (nums && nums.length) statedSubtotal = toNumber(nums[nums.length - 1]);
      continue;
    }

    // Discount
    if (/(?:الخصم|خصم|تخفيض|Discount)/i.test(line)) {
      const nums = line.match(/\d[\d,]*(?:\.\d+)?/g);
      if (nums && nums.length) discount = toNumber(nums[nums.length - 1]);
      continue;
    }

    // Tax
    if (/(?:الضريبة|ضريبة|قيمة مضافة|VAT|Tax)/i.test(line)) {
      const pctMatch = line.match(/(\d+(?:\.\d+)?)\s*%/);
      if (pctMatch) taxRate = toNumber(pctMatch[1]);
      const nums = line.replace(/\d+(?:\.\d+)?\s*%/, '').match(/\d[\d,]*(?:\.\d+)?/g);
      if (nums && nums.length) statedTax = toNumber(nums[nums.length - 1]);
      continue;
    }

    // Try matching item line formats:
    // e.g. "أرز بسمتي | 10 | 8200 | 82000" or "زيت طبخ 5 × 3500 = 18000" or "سكر 4 3000 12000"
    const cleanLine = line.replace(/^[\-\*•\d]+[.)]\s*/, '');
    if (cleanLine.includes('|')) {
      const cols = cleanLine.split('|').map((c) => c.trim()).filter(Boolean);
      if (cols.length >= 3) {
        const name = cols[0];
        const qty = toNumber(cols[1], 1);
        const unitPrice = toNumber(cols[2], 0);
        const lineTotal = cols[3] !== undefined ? toNumber(cols[3], qty * unitPrice) : '';
        if (name && unitPrice > 0) {
          items.push({ name, qty, unit: 'وحدة', unitPrice, discount: 0, lineTotal });
          continue;
        }
      }
    }

    const eqMatch = cleanLine.match(/^(.+?)\s+(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d[\d,]*(?:\.\d+)?)\s*(?:=\s*(\d[\d,]*(?:\.\d+)?))?/);
    if (eqMatch) {
      const name = eqMatch[1].replace(/[:\-]+$/, '').trim();
      const qty = toNumber(eqMatch[2], 1);
      const unitPrice = toNumber(eqMatch[3], 0);
      const lineTotal = eqMatch[4] ? toNumber(eqMatch[4]) : '';
      if (name && unitPrice > 0) {
        items.push({ name, qty, unit: 'وحدة', unitPrice, discount: 0, lineTotal });
        continue;
      }
    }

    const looseNums = [...cleanLine.matchAll(/(\d[\d,]*(?:\.\d+)?)/g)];
    if (looseNums.length >= 2) {
      const firstIdx = looseNums[0].index;
      const name = cleanLine.slice(0, firstIdx).replace(/[:\-—]+$/, '').trim();
      if (name.length >= 2) {
        const nums = looseNums.map((m) => toNumber(m[1]));
        const qty = nums[0] > 0 && nums[0] < 10000 ? nums[0] : 1;
        const unitPrice = nums[1] || 0;
        const lineTotal = nums[2] !== undefined ? nums[2] : '';
        if (unitPrice > 0) {
          items.push({ name, qty, unit: 'وحدة', unitPrice, discount: 0, lineTotal });
        }
      }
    }
  }

  if (!supplierName && lines.length > 0 && !items.length) {
    supplierName = lines[0].slice(0, 60);
  }

  return {
    supplierName: supplierName || 'مورد غير محدد',
    invoiceNumber,
    date: date || todayISO(),
    currency,
    statedSubtotal,
    discount,
    taxRate,
    statedTax,
    statedTotal,
    items,
    aiSummary:
      items.length > 0
        ? `تم استخراج ${items.length} بنود محلياً باستخدام المحلل الذكي دون اتصال بالإنترنت. يرجى مراجعة الأرقام قبل الحفظ.`
        : 'تعذر التعرف على بنود منظمة تلقائياً. جرب التنسيق: "اسم الصنف 5 × 2000 = 10000" أو فعّل Gemini AI.',
  };
}

function normalizeExtracted(raw, defaultCurrency) {
  const allowedCurrencies = ['YER', 'SAR', 'USD', 'AED'];
  const currency = allowedCurrencies.includes(raw?.currency) ? raw.currency : defaultCurrency;
  const items = Array.isArray(raw?.items)
    ? raw.items
        .map((it) => ({
          name: String(it?.name || '').trim(),
          qty: toNumber(it?.qty, 1),
          unit: String(it?.unit || 'وحدة').trim() || 'وحدة',
          unitPrice: toNumber(it?.unitPrice, 0),
          discount: Math.max(0, toNumber(it?.discount, 0)),
          lineTotal: it?.lineTotal !== undefined && it?.lineTotal !== null ? toNumber(it.lineTotal) : '',
        }))
        .filter((it) => it.name || it.unitPrice > 0)
    : [];

  return {
    supplierName: String(raw?.supplierName || '').trim(),
    invoiceNumber: String(raw?.invoiceNumber || '').trim(),
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.date || '')) ? raw.date : todayISO(),
    currency,
    statedSubtotal:
      raw?.statedSubtotal !== undefined && raw?.statedSubtotal !== null && raw?.statedSubtotal !== ''
        ? toNumber(raw.statedSubtotal)
        : '',
    discount: Math.max(0, toNumber(raw?.discount, 0)),
    taxRate: Math.max(0, toNumber(raw?.taxRate, 0)),
    statedTax:
      raw?.statedTax !== undefined && raw?.statedTax !== null && raw?.statedTax !== ''
        ? toNumber(raw.statedTax)
        : '',
    statedTotal:
      raw?.statedTotal !== undefined && raw?.statedTotal !== null && raw?.statedTotal !== ''
        ? toNumber(raw.statedTotal)
        : '',
    items,
    aiSummary: String(raw?.aiSummary || '').trim(),
  };
}

async function callDirectGemini({ apiKey, imageBase64, mimeType, rawText, defaultCurrency }) {
  const parts = [{ text: `${DIRECT_PROMPT}\nالعملة الافتراضية: ${defaultCurrency}` }];
  if (rawText?.trim()) parts.push({ text: `نص الفاتورة:\n${rawText.trim()}` });
  if (imageBase64) parts.push({ inline_data: { mime_type: mimeType || 'image/jpeg', data: imageBase64 } });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`خطأ من Gemini API (${res.status})`);
  }
  const data = await res.json();
  const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const cleaned = txt.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  return JSON.parse(cleaned);
}

/**
 * Extracts invoice fields using configured mode:
 * - auto: uses direct BYOK key if present, else tries Netlify serverless fn, else local smart parser (for text).
 * - netlify: calls /.netlify/functions/audit-invoice
 * - direct: calls Gemini API directly using user's local key
 * - local: offline deterministic text parser
 */
export async function extractInvoice({ imageBase64 = '', mimeType = 'image/jpeg', rawText = '', settings = {} }) {
  const defaultCurrency = settings.defaultCurrency || 'YER';
  const mode = settings.aiMode || 'auto';
  const hasKey = Boolean(settings.geminiApiKey && settings.geminiApiKey.trim().length > 10);

  // Offline / Local mode
  if (mode === 'local') {
    if (!rawText.trim()) {
      return {
        ok: false,
        source: 'local',
        error: 'في الوضع المحلي بدون ذكاء اصطناعي يمكنك لصق نص الفاتورة أو الإدخال اليدوي.',
      };
    }
    return {
      ok: true,
      source: 'smart_text',
      invoice: parseInvoiceTextLocally(rawText, defaultCurrency),
    };
  }

  // Try Direct Gemini API key if mode is direct OR auto with key
  if ((mode === 'direct' || (mode === 'auto' && hasKey)) && navigator.onLine) {
    if (!hasKey) {
      return {
        ok: false,
        source: 'direct',
        error: 'أدخل مفتاح Gemini API في الإعدادات أولاً لتفعيل التحليل المباشر.',
      };
    }
    try {
      const raw = await callDirectGemini({
        apiKey: settings.geminiApiKey.trim(),
        imageBase64,
        mimeType,
        rawText,
        defaultCurrency,
      });
      return {
        ok: true,
        source: 'ai_gemini',
        invoice: normalizeExtracted(raw, defaultCurrency),
      };
    } catch (err) {
      if (mode === 'direct') {
        return {
          ok: false,
          source: 'direct',
          error: `تعذر التحليل عبر Gemini: ${err.message}`,
        };
      }
    }
  }

  // Try Netlify Serverless Function (skip auto-probe on localhost preview where functions aren't mounted)
  const isLocalHost =
    typeof window !== 'undefined' &&
    /^(localhost|127\.0\.0\.1|\:\:1)$/i.test(window.location.hostname);
  if ((mode === 'netlify' || (mode === 'auto' && !isLocalHost)) && navigator.onLine) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 28000);
      const res = await fetch('/.netlify/functions/audit-invoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64, mimeType, rawText, defaultCurrency }),
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.ok) {
        const data = await res.json();
        return {
          ok: true,
          source: 'ai_gemini_netlify',
          invoice: normalizeExtracted(data.invoice, defaultCurrency),
        };
      }
      if (mode === 'netlify') {
        const errData = await res.json().catch(() => ({}));
        return {
          ok: false,
          source: 'netlify',
          error: errData.error || 'خادم Netlify للذكاء الاصطناعي غير متاح حالياً.',
        };
      }
    } catch {
      if (mode === 'netlify') {
        return {
          ok: false,
          source: 'netlify',
          error: 'تعذر الوصول إلى دالة Netlify (/.netlify/functions/audit-invoice).',
        };
      }
    }
  }

  // Graceful fallback for text input
  if (rawText.trim()) {
    return {
      ok: true,
      source: 'smart_text',
      fallbackNotice: navigator.onLine
        ? 'تم التحليل بالمحلل المحلي الذكي لعدم توفر مفتاح Gemini API حالياً. يمكنك إضافة المفتاح في الإعدادات أو Netlify.'
        : 'أنت غير متصل بالإنترنت — تم التحليل محلياً بنجاح.',
      invoice: parseInvoiceTextLocally(rawText, defaultCurrency),
    };
  }

  return {
    ok: false,
    source: 'needs_ai_config',
    error: navigator.onLine
      ? 'لاستخراج البيانات تلقائياً من صورة الفاتورة، أضف مفتاح Gemini API في صفحة الإعدادات (أو كمتغير بيئة GEMINI_API_KEY على Netlify). يمكنك الآن الإدخال اليدوي أو لصق النص بينما تبقى الصورة مرفقة بالفاتورة.'
      : 'أنت غير متصل بالإنترنت حالياً. تم إرفاق الصورة محلياً ويمكنك إدخال البنود يدوياً أو إعادة التحليل بالذكاء الاصطناعي عند عودة الاتصال.',
  };
}
