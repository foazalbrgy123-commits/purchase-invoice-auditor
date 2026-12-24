// Netlify Serverless Function: AI Invoice Extraction via Gemini API
// Environment variable required on Netlify: GEMINI_API_KEY
// Endpoint: /.netlify/functions/audit-invoice

const GEMINI_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-2.5-flash',
];
const GEMINI_ENDPOINT_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const EXTRACTION_PROMPT = `أنت مدقق فواتير مشتريات خبير ومختص في قراءة الفواتير العربية والإنجليزية المطبوعة والحرارية الطويلة والمكتوبة بخط اليد.
استخرج جميع البيانات الظاهرة بدقة حرفية كما هي مطبوعة في الصورة أو النص (دون تصحيح الأخطاء الحسابية للمورد، لأن نظامنا سيتولى كشف الفروقات!).
مهم جداً:
- انقل الإجمالي النهائي المطبوع كما هو في الحقل statedTotal (إن ظهر في هذا الجزء فقط، وإلا اتركه null).
- انقل إجمالي كل سطر كما هو مطبوع في الحقل lineTotal.
- انقل وحدة الشراء لكل بند في الحقل unit (مثل: كرتون، شدة، حبة، كيس، جالون، علبة، درزن).
- انقل الضريبة المطبوعة كما هي في الحقل statedTax إن وجدت.
- إذا كان التاريخ غير واضح فاتركه نصاً فارغاً.
- استخرج العملة كأحد الرموز: YER, SAR, USD, AED.
- العملة هي الريال اليمني (YER). في الفواتير الحرارية اليمنية، الفاصلة (,) أو النقطة (.) في الأرقام مثل 1,610 أو 12.280 هي فاصلة آلاف وليست كسوراً عشرية. أرجِع جميع الأسعار والإجماليات كأعداد صحيحة كاملة بدون فواصل آلاف (مثلاً 80500 وليس 80.5، و 1610 وليس 1.61).
- انقل جميع البنود الظاهرة بالترتيب، ولا تحذف بنداً مطبوعاً مرتين داخل الصورة نفسها.
أرجع JSON مطابق للمخطط المطلوب فقط.`;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    supplierName: { type: 'STRING' },
    invoiceNumber: { type: 'STRING' },
    date: { type: 'STRING', description: 'YYYY-MM-DD' },
    currency: { type: 'STRING', description: 'YER, SAR, USD, or AED' },
    statedSubtotal: { type: 'NUMBER' },
    discount: { type: 'NUMBER' },
    taxRate: { type: 'NUMBER' },
    statedTax: { type: 'NUMBER' },
    statedTotal: { type: 'NUMBER' },
    aiSummary: { type: 'STRING', description: 'Brief Arabic summary or notes about visual clarity / hidden fees' },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          qty: { type: 'NUMBER' },
          unit: { type: 'STRING' },
          unitPrice: { type: 'NUMBER' },
          discount: { type: 'NUMBER' },
          lineTotal: { type: 'NUMBER' },
        },
        required: ['name', 'qty', 'unitPrice'],
      },
    },
  },
  required: ['items'],
};

const CORS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function extractGoogleErrorMessage(rawText) {
  try {
    const parsed = JSON.parse(rawText);
    return parsed?.error?.message || parsed?.message || rawText;
  } catch {
    return rawText || 'Unknown error';
  }
}

function scoreModelForInvoice(name) {
  const n = name.toLowerCase();
  if (/embed|tts|image|imagen|veo|audio|aqa|robotics|live|computer-use|bison|gecko/.test(n)) {
    return -100;
  }
  let score = 0;
  if (n.includes('gemini')) score += 50;
  if (n.includes('flash')) score += 30;
  if (n.includes('flash-lite')) score += 10;
  if (n.includes('pro')) score += 15;
  const verMatch = n.match(/gemini-(\d+(?:\.\d+)?)/);
  if (verMatch) score += parseFloat(verMatch[1]) * 10;
  if (n.includes('preview') || n.includes('exp')) score -= 5;
  return score;
}

async function discoverAvailableModels(apiKey, alreadyTried) {
  try {
    const res = await fetch(GEMINI_ENDPOINT_BASE, {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
    });
    if (!res.ok) return [];
    const data = await res.json();
    const models = Array.isArray(data?.models) ? data.models : [];
    return models
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((id) => id && !alreadyTried.has(id) && scoreModelForInvoice(id) > 0)
      .sort((a, b) => scoreModelForInvoice(b) - scoreModelForInvoice(a))
      .slice(0, 4);
  } catch {
    return [];
  }
}

async function callSingleModel({ apiKey, model, parts, useSchema = true }) {
  const url = `${GEMINI_ENDPOINT_BASE}/${model}:generateContent`;
  const generationConfig = {
    temperature: 0.1,
    responseMimeType: 'application/json',
  };
  if (useSchema) {
    generationConfig.responseSchema = RESPONSE_SCHEMA;
  }

  return fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig,
    }),
  });
}

async function requestGeminiWithFallback({ apiKey, parts, preferredModel = '' }) {
  const queue = [];
  if (preferredModel) queue.push(preferredModel);
  for (const m of GEMINI_FALLBACK_MODELS) {
    if (!queue.includes(m)) queue.push(m);
  }

  const tried = new Set();
  const attempts = [];
  let discovered = false;

  while (queue.length > 0) {
    const model = queue.shift();
    if (!model || tried.has(model)) continue;
    tried.add(model);

    let response = await callSingleModel({ apiKey, model, parts, useSchema: true });

    // If a model rejects responseSchema specifically, retry once with plain JSON mime type
    if (response.status === 400) {
      const firstErr = await response.text();
      if (/schema|response_schema|responseSchema/i.test(firstErr)) {
        response = await callSingleModel({ apiKey, model, parts, useSchema: false });
      } else {
        const googleMessage = extractGoogleErrorMessage(firstErr);
        attempts.push({ model, status: 400, message: googleMessage });
        return { ok: false, status: 400, model, googleMessage, attempts };
      }
    }

    if (response.ok) {
      const result = await response.json();
      return { ok: true, model, result };
    }

    const errBody = await response.text();
    const googleMessage = extractGoogleErrorMessage(errBody);
    attempts.push({ model, status: response.status, message: googleMessage });

    // Only continue fallback loop automatically on HTTP 404 (model not found / deprecated)
    if (response.status !== 404) {
      return {
        ok: false,
        status: response.status,
        model,
        googleMessage,
        attempts,
      };
    }

    // If static list exhausted with 404, query ListModels once to auto-discover working models!
    if (queue.length === 0 && !discovered) {
      discovered = true;
      const autoModels = await discoverAvailableModels(apiKey, tried);
      queue.push(...autoModels);
    }
  }

  const last = attempts[attempts.length - 1];
  return {
    ok: false,
    status: last?.status || 404,
    model: last?.model || GEMINI_FALLBACK_MODELS[0],
    googleMessage: attempts.map((a) => `[${a.model}: ${a.status}] ${a.message}`).join('\n'),
    attempts,
  };
}

export async function handler(event) {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      headers: CORS_HEADERS,
      body: JSON.stringify({ error: 'Method not allowed' }),
    };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      statusCode: 503,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        code: 'MISSING_API_KEY',
        error: 'لم يتم ضبط متغير البيئة GEMINI_API_KEY على Netlify بعد.',
      }),
    };
  }

  try {
    const body = JSON.parse(event.body || '{}');
    const {
      imageBase64,
      mimeType = 'image/jpeg',
      rawText = '',
      defaultCurrency = 'YER',
      partIndex = null,
      totalParts = null,
      preferredModel = '',
    } = body;

    if (!imageBase64 && !rawText.trim()) {
      return {
        statusCode: 400,
        headers: CORS_HEADERS,
        body: JSON.stringify({ error: 'يرجى إرسال صورة فاتورة أو نص للتحليل.' }),
      };
    }

    const partHint =
      partIndex && totalParts && totalParts > 1
        ? `\nملاحظة: هذه الصورة هي الجزء رقم (${partIndex}) من أصل (${totalParts}) أجزاء لفاتورة حرارية طويلة. استخرج فقط ما يظهر فعلياً في هذا الجزء ولا تخترع إجمالياً نهائياً إذا لم يكن مطبوعاً في هذا الجزء.`
        : '';

    const parts = [
      { text: `${EXTRACTION_PROMPT}\nالعملة الافتراضية عند عدم وضوحها: ${defaultCurrency}${partHint}` },
    ];
    if (rawText.trim()) {
      parts.push({ text: `نص الفاتورة:\n${rawText.trim()}` });
    }
    if (imageBase64) {
      parts.push({
        inline_data: {
          mime_type: mimeType,
          data: imageBase64,
        },
      });
    }

    const outcome = await requestGeminiWithFallback({ apiKey, parts, preferredModel });

    if (!outcome.ok) {
      return {
        statusCode: outcome.status,
        headers: CORS_HEADERS,
        body: JSON.stringify({
          model: outcome.model,
          status: outcome.status,
          errorMessage: outcome.googleMessage,
          error: `فشل الاتصال بنموذج Gemini (${outcome.model}) [HTTP ${outcome.status}]: ${outcome.googleMessage}`,
          detail: outcome.googleMessage,
          attempts: outcome.attempts,
        }),
      };
    }

    const jsonText = outcome.result?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!jsonText) {
      return {
        statusCode: 502,
        headers: CORS_HEADERS,
        body: JSON.stringify({
          model: outcome.model,
          error: `النموذج (${outcome.model}) لم يُرجع بيانات JSON قابلة للقراءة.`,
        }),
      };
    }

    const invoice = JSON.parse(jsonText);
    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        source: 'ai_gemini_netlify',
        model: outcome.model,
        invoice,
      }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        error: 'حدث خطأ داخلي أثناء تحليل الفاتورة.',
        detail: String(err?.message || err),
      }),
    };
  }
}
