// Netlify Serverless Function: AI Invoice Extraction via Gemini API
// Environment variable required on Netlify: GEMINI_API_KEY
// Endpoint: /.netlify/functions/audit-invoice

const GEMINI_FALLBACK_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];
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

async function requestGeminiWithFallback({ apiKey, parts }) {
  const attempts = [];

  for (const model of GEMINI_FALLBACK_MODELS) {
    const url = `${GEMINI_ENDPOINT_BASE}/${model}:generateContent`;
    const response = await fetch(url, {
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
          responseSchema: RESPONSE_SCHEMA,
        },
      }),
    });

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
  }

  const last = attempts[attempts.length - 1];
  return {
    ok: false,
    status: last?.status || 404,
    model: last?.model || GEMINI_FALLBACK_MODELS[0],
    googleMessage: attempts.map((a) => `[${a.model}: ${a.status}] ${a.message}`).join(' | '),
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

    const outcome = await requestGeminiWithFallback({ apiKey, parts });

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
