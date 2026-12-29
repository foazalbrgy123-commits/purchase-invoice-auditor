import assert from 'node:assert/strict';
import test from 'node:test';

import {
  extractInvoice,
  isEmptyExtraction,
  mergeInvoiceParts,
  normalizeExtracted,
  parseInvoiceTextLocally,
  parseLocalMoney,
} from '../src/core/ai.js';

test('merge: currency starts empty and adopts first extracted currency', () => {
  const { invoice } = mergeInvoiceParts(
    [
      { supplierName: 'مورد', items: [{ name: 'أ', qty: 1, unitPrice: 10 }] },
      { currency: 'SAR', items: [{ name: 'ب', qty: 1, unitPrice: 20 }], statedTotal: 30 },
    ],
    'YER'
  );
  assert.equal(invoice.currency, 'SAR');

  const firstWins = mergeInvoiceParts(
    [
      { currency: 'USD', items: [{ name: 'أ', qty: 1, unitPrice: 10 }] },
      { currency: 'SAR', items: [{ name: 'ب', qty: 1, unitPrice: 20 }] },
    ],
    'YER'
  );
  assert.equal(firstWins.invoice.currency, 'USD');

  const fallback = mergeInvoiceParts([{ items: [{ name: 'أ', qty: 1, unitPrice: 10 }] }], 'AED');
  assert.equal(fallback.invoice.currency, 'AED');
});

test('empty extraction is a failure, never a success', async () => {
  assert.equal(isEmptyExtraction({}), true);
  assert.equal(isEmptyExtraction({ items: [] }), true);
  assert.equal(isEmptyExtraction({ items: [{ name: 'سكر', unitPrice: 0 }] }), false);

  const empty = await extractInvoice({ rawText: 'كلام بلا بنود منظمة', settings: { aiMode: 'local' } });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /لم يتم التعرف على أي بنود/);

  const ok = await extractInvoice({ rawText: 'سكر 3 1000 3000', settings: { aiMode: 'local' } });
  assert.equal(ok.ok, true);
  assert.equal(ok.invoice.items.length, 1);
});

test('normalizeExtracted preserves unknown stated values as empty', () => {
  const inv = normalizeExtracted({ currency: 'SAR', statedTotal: null, items: [] }, 'YER');
  assert.equal(inv.currency, 'SAR');
  assert.equal(inv.statedTotal, '');
});

test('local parser: كرسي does not yield SAR (word-boundary currency)', () => {
  const inv = parseInvoiceTextLocally('كرسي بلاستيك 10 500 5000', 'YER');
  assert.equal(inv.currency, 'YER');
  assert.equal(inv.items[0].name, 'كرسي بلاستيك');

  const sar = parseInvoiceTextLocally('سكر 3 1000 3000 ر.س', 'YER');
  assert.equal(sar.currency, 'SAR');
  const sarWord = parseInvoiceTextLocally('الإجمالي: 3000 ريال سعودي\nسكر 3 1000 3000', 'YER');
  assert.equal(sarWord.currency, 'SAR');
});

test('local parser: supplier only from line-start patterns', () => {
  const midLine = parseInvoiceTextLocally('اشترينا من السوق سكر 3 1000 3000', 'YER');
  assert.equal(midLine.supplierName, '');

  const labeled = parseInvoiceTextLocally('المورد: مؤسسة البركة\nسكر 3 1000 3000', 'YER');
  assert.equal(labeled.supplierName, 'مؤسسة البركة');

  const orgStart = parseInvoiceTextLocally('مؤسسة البركة للجملة\nسكر 3 1000 3000', 'YER');
  assert.equal(orgStart.supplierName, 'مؤسسة البركة للجملة');
});

test('local parser: thousands dot in money context', () => {
  assert.equal(parseLocalMoney('12.280', 'YER'), 12280);
  assert.equal(parseLocalMoney('1,610', 'YER'), 1610);
  const inv = parseInvoiceTextLocally('زيت 2 12.280 24.560\nالإجمالي: 24.560', 'YER');
  assert.equal(inv.items[0].unitPrice, 12280);
  assert.equal(inv.items[0].lineTotal, 24560);
  assert.equal(inv.statedTotal, 24560);
});

test('local parser: item sizes stay in the name, qty stays sane', () => {
  const inv = parseInvoiceTextLocally(
    'المورد: مؤسسة البركة\nأرز بسمتي 10 كيلو 5 9200 46000\nزيت طبخ 4 لتر | 2 | 3500 | 7000\nسكر 5 كيلو 3 × 3000 = 9000',
    'YER'
  );
  assert.equal(inv.items.length, 3);
  assert.deepEqual(
    inv.items.map((i) => [i.name, i.qty, i.unitPrice]),
    [
      ['أرز بسمتي 10 كيلو', 5, 9200],
      ['زيت طبخ 4 لتر', 2, 3500],
      ['سكر 5 كيلو', 3, 3000],
    ]
  );
});
