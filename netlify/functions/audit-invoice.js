// Netlify Serverless Function: AI Invoice Extraction via Gemini 2.5 Flash
// Environment variable required on Netlify: GEMINI_API_KEY
// Endpoint: /.netlify/functions/audit-invoice

const GEMINI_MODEL = 'gemini-2.5-flash';

const EXTRACTION_PROMPT = `أنت مدقق فواتير مشتريات خبير ومختص في قراءة الفواتير العربية والإنجليزية المطبوعة والمكتوبة بخط اليد.
استخرج جميع البيانات الظاهرة بدقة حرفية كما هي مطبوعة في الفاتورة (دون تصحيح الأخطاء الحسابية للمورد، لأن نظامنا سيتولى كشف الفروقات!).
مهم جداً:
- انقل الإجمالي النهائي المطبوع كما هو في الحقل statedTotal.
- انقل إجمالي كل سطر كما هو مطبوع في الحقل lineTotal.
- انقل الضريبة المطبوعة كما هي في الحقل statedTax إن وجدت.
- إذا كان التاريخ غير واضح فاتركه نصاً فارغاً.
- استخرج العملة كأحد الرموز: YER, SAR, USD, AED.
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
  required: ['supplierName', 'items'],
};

const CORS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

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
    const { imageBase64, mimeType = 'image/jpeg', rawText = '', defaultCurrency = 'YER' } = body;

    if (!imageBase64 && !rawText.trim()) {
      return {
        statusCode: 400,
        headers: CORS_HEADERS,
        body: JSON.stringify({ error: 'يرجى إرسال صورة فاتورة أو نص للتحليل.' }),
      };
    }

    const parts = [{ text: `${EXTRACTION_PROMPT}\nالعملة الافتراضية عند عدم وضوحها: ${defaultCurrency}` }];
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

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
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

    if (!response.ok) {
      const errText = await response.text();
      return {
        statusCode: response.status,
        headers: CORS_HEADERS,
        body: JSON.stringify({
          error: 'فشل الاتصال بخدمة الذكاء الاصطناعي.',
          detail: errText.slice(0, 300),
        }),
      };
    }

    const result = await response.json();
    const jsonText = result?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!jsonText) {
      return {
        statusCode: 502,
        headers: CORS_HEADERS,
        body: JSON.stringify({ error: 'لم تُرجع خدمة الذكاء الاصطناعي بيانات قابلة للقراءة.' }),
      };
    }

    const invoice = JSON.parse(jsonText);
    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        source: 'ai_gemini_netlify',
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
