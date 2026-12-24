// Realistic sample Arabic purchase invoices for instant demo & onboarding
import { auditInvoice } from './auditor.js';

export function buildSeedInvoices(settings) {
  const baseRaw = [
    {
      id: 'seed_inv_001',
      invoiceNumber: 'INV-2026-1041',
      supplierName: 'شركة الروضة لتوزيع المواد الغذائية',
      date: '2026-12-08',
      currency: 'YER',
      discount: 0,
      taxRate: 0,
      taxInclusive: false,
      statedTotal: 142000,
      source: 'ai_gemini',
      notes: 'توريد أسبوعي — تم الاستلام في المخزن الرئيسي',
      items: [
        { name: 'أرز بسمتي 10 كيلو', qty: 10, unit: 'كيس', unitPrice: 8200, discount: 0, lineTotal: 82000 },
        { name: 'زيت طبخ 4 لتر', qty: 12, unit: 'جالون', unitPrice: 3500, discount: 0, lineTotal: 42000 },
        { name: 'سكر أبيض 5 كيلو', qty: 6, unit: 'كيس', unitPrice: 3000, discount: 0, lineTotal: 18000 },
      ],
    },
    {
      id: 'seed_inv_002',
      invoiceNumber: 'INV-2026-1089',
      supplierName: 'مؤسسة السعيد للتجارة والاستيراد',
      date: '2026-12-14',
      currency: 'YER',
      discount: 2000,
      taxRate: 0,
      taxInclusive: false,
      statedTotal: 98500,
      source: 'manual',
      notes: 'فاتورة دفعة البهارات والمعلبات',
      items: [
        { name: 'معجون طماطم كرتون', qty: 8, unit: 'كرتون', unitPrice: 5400, discount: 0, lineTotal: 43200 },
        { name: 'تونة قطع كرتون', qty: 5, unit: 'كرتون', unitPrice: 9800, discount: 0, lineTotal: 49000 },
        { name: 'شاي أسود 500 جم', qty: 4, unit: 'علبة', unitPrice: 2075, discount: 0, lineTotal: 8300 },
      ],
    },
    {
      id: 'seed_inv_003',
      invoiceNumber: 'INV-2026-1124',
      supplierName: 'شركة الروضة لتوزيع المواد الغذائية',
      date: '2026-12-19',
      currency: 'YER',
      discount: 0,
      taxRate: 0,
      taxInclusive: false,
      // Deliberate overcharge (+4,500 YER in line math / grand total) + price spike on rice!
      statedTotal: 158500,
      source: 'ai_gemini',
      notes: 'مراجعة عاجلة مع المندوب قبل السداد النهائي',
      items: [
        { name: 'أرز بسمتي 10 كيلو', qty: 10, unit: 'كيس', unitPrice: 9400, discount: 0, lineTotal: 94000 }, // +14.6% spike!
        { name: 'زيت طبخ 4 لتر', qty: 10, unit: 'جالون', unitPrice: 3600, discount: 0, lineTotal: 39500 }, // Math error: should be 36,000 (+3,500)
        { name: 'سكر أبيض 5 كيلو', qty: 8, unit: 'كيس', unitPrice: 3000, discount: 0, lineTotal: 24000 },
      ],
    },
    {
      id: 'seed_inv_004',
      invoiceNumber: 'WH-8842',
      supplierName: 'مخازن النخيل للجملة',
      date: '2026-12-22',
      currency: 'YER',
      discount: 1500,
      taxRate: 5,
      taxInclusive: false,
      statedTax: 4800, // Math error on 5% tax
      statedTotal: 84300,
      source: 'smart_text',
      notes: 'طلبية مشروبات ومستلزمات تنظيف',
      items: [
        { name: 'مسحوق غسيل 3 كيلو', qty: 15, unit: 'كيس', unitPrice: 2800, discount: 0, lineTotal: 42000 },
        { name: 'صابون سائل كرتون', qty: 6, unit: 'كرتون', unitPrice: 4500, discount: 0, lineTotal: 27000 },
        { name: 'مناديل ورقية كرتون', qty: 4, unit: 'كرتون', unitPrice: 2400, discount: 0, lineTotal: 9600 },
      ],
    },
    {
      id: 'seed_inv_005',
      invoiceNumber: 'M-5521',
      supplierName: 'مؤسسة الفجر للمستلزمات المكتبية',
      date: '2026-12-23',
      currency: 'YER',
      discount: 0,
      taxRate: 0,
      taxInclusive: false,
      statedTotal: 31500,
      source: 'manual',
      notes: 'ورق طباعة ودفاتر فواتير',
      items: [
        { name: 'ورق طباعة A4 كرتون', qty: 2, unit: 'كرتون', unitPrice: 12000, discount: 0, lineTotal: 24000 },
        { name: 'أقلام حبر علبة', qty: 5, unit: 'علبة', unitPrice: 1500, discount: 0, lineTotal: 7500 },
      ],
    },
  ];

  // Sequentially audit so later invoices compare prices against earlier ones!
  const results = [];
  const baseTs = 1796688000000; // Deterministic base timestamp (ascending order)
  for (let i = 0; i < baseRaw.length; i++) {
    const inv = { ...baseRaw[i], createdAt: baseTs + i * 60000, updatedAt: baseTs + i * 60000 };
    const audit = auditInvoice(inv, results, settings);
    results.push({
      ...inv,
      audit,
    });
  }
  return results;
}
