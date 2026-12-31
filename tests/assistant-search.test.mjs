import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arabicPhoneticSkeleton,
  buildStoreSearchIndex,
  clearStoreSearchIndexCache,
  detectConversationalIntent,
  parseNaturalDateRange,
  parseSearchQueryFilters,
  runUnifiedStoreSearch,
  scoreArabicQueryMatch,
} from '../src/core/assistantSearch.js';
import {
  renderAssistantMarkdown,
  stripMarkdownForShare,
} from '../src/core/assistantMarkdown.js';

const REF_TODAY = '2026-12-31';

function buildFixture() {
  const sales = [
    {
      id: 'sale_dahan_1',
      invoiceNumber: 'S-104',
      customerName: 'دحان الصايدي',
      date: '2026-12-30',
      paymentType: 'cash',
      currency: 'YER',
      subtotal: 17400,
      discount: 0,
      total: 17400,
      previousBalance: 0,
      items: [
        { name: 'ماء شملان', unit: 'كرتون', qty: 6, unitPrice: 1450, lineTotal: 8700 },
        { name: 'زيت الجبل', unit: 'دبة', qty: 2, unitPrice: 4350, lineTotal: 8700 },
      ],
      createdAt: 1767090000000,
      updatedAt: 1767090000000,
    },
    {
      id: 'sale_amal_credit',
      invoiceNumber: 'S-105',
      customerName: 'بقالة الأمل',
      date: '2026-12-31',
      paymentType: 'credit',
      currency: 'YER',
      subtotal: 9500,
      discount: 0,
      total: 9500,
      previousBalance: 5000,
      items: [
        { name: 'سكر السعيد', unit: 'كيس', qty: 1, unitPrice: 9500, lineTotal: 9500 },
      ],
      createdAt: 1767170000000,
      updatedAt: 1767170000000,
    },
  ];

  const invoices = [
    {
      id: 'buy_nukhba_1',
      invoiceNumber: 'P-88',
      supplierName: 'مخازن النخبة للجملة',
      date: '2026-12-29',
      currency: 'YER',
      statedTotal: 80955,
      items: [
        { name: 'ماء شملان', unit: 'كرتون', qty: 20, unitPrice: 1300, lineTotal: 26000 },
      ],
      audit: { status: 'ok', computedSubtotal: 26000, correctedTotal: 80955 },
      createdAt: 1767000000000,
      updatedAt: 1767000000000,
    },
    {
      id: 'buy_khair_1',
      invoiceNumber: 'P-89',
      supplierName: 'شركة الخير التجارية',
      date: '2026-12-30',
      currency: 'YER',
      statedTotal: 31500,
      items: [
        { name: 'أرز بسمتي', unit: 'كيس', qty: 3, unitPrice: 10500, lineTotal: 31500 },
      ],
      audit: { status: 'discrepancy', computedSubtotal: 31500, correctedTotal: 31500 },
      createdAt: 1767091000000,
      updatedAt: 1767091000000,
    },
  ];

  const knownItems = [
    {
      key: 'ماء شملان__كرتون',
      name: 'ماء شملان',
      normName: 'ماء شملان',
      unit: 'كرتون',
      canonicalUnit: 'كرتون',
      lastSalePrice: 1450,
      lastPurchasePrice: 1300,
      lastSupplierName: 'مخازن النخبة للجملة',
      currency: 'YER',
    },
  ];

  const supplierGroups = [
    { name: 'مخازن النخبة للجملة', invoiceCount: 1, totalSpend: 80955, currency: 'YER', latestDate: '2026-12-29', unresolvedAlerts: [] },
    { name: 'شركة الخير التجارية', invoiceCount: 1, totalSpend: 31500, currency: 'YER', latestDate: '2026-12-30', unresolvedAlerts: [{}] },
  ];

  clearStoreSearchIndexCache();
  return {
    invoices,
    sales,
    knownItems,
    supplierGroups,
    salePrices: [],
    customItems: [],
    customSuppliers: [],
    itemPacks: [],
    unresolvedAlerts: [],
    settings: { storeName: 'تموينات التعاون', defaultCurrency: 'YER', defaultTaxRate: 0 },
    currency: 'YER',
  };
}

test('screenshot scenario: "فاتوره دحان الصايدي" finds cash sale invoice directly with items', () => {
  const fixture = buildFixture();
  const idx = buildStoreSearchIndex(fixture);
  const filters = parseSearchQueryFilters('فاتوره دحان الصايدي', null, REF_TODAY);
  assert.equal(filters.scope, 'all');
  const res = runUnifiedStoreSearch(idx, filters);
  assert.equal(res.matchedSales.length, 1);
  assert.equal(res.matchedPurchases.length, 0);
  assert.equal(res.invoiceCards.length, 1);
  assert.equal(res.invoiceCards[0].kind, 'sale');
  assert.equal(res.invoiceCards[0].paymentType, 'cash');
  assert.equal(res.invoiceCards[0].invoiceNumber, 'S-104');
  assert.equal(res.invoiceCards[0].items.length, 2);
});

test('follow-up context: "هي فاتوره من امس" and "فاتوره مبيعات نقديه" narrow previous search', () => {
  const fixture = buildFixture();
  const idx = buildStoreSearchIndex(fixture);

  const f1 = parseSearchQueryFilters('فاتوره دحان الصايدي', null, REF_TODAY);
  const prev1 = {
    entityQuery: f1.entityQuery,
    invoiceNumberRef: f1.invoiceNumberRef,
    scope: f1.scope,
    paymentType: f1.paymentType,
    dateRange: f1.dateRange,
    updatedAt: Date.now(),
  };

  const f2 = parseSearchQueryFilters('هي فاتوره من امس', prev1, REF_TODAY);
  assert.equal(f2.mergedFromContext, true);
  assert.equal(f2.entityQuery, 'دحان الصايدي');
  assert.deepEqual(f2.dateRange, { from: '2026-12-30', to: '2026-12-30', label: 'أمس', matchedText: 'امس' });

  const r2 = runUnifiedStoreSearch(idx, f2);
  assert.equal(r2.invoiceCards.length, 1);
  assert.equal(r2.invoiceCards[0].id, 'sale_dahan_1');

  const prev2 = { ...f2, updatedAt: Date.now() };
  const f3 = parseSearchQueryFilters('فاتوره مبيعات نقديه', prev2, REF_TODAY);
  assert.equal(f3.mergedFromContext, true);
  assert.equal(f3.entityQuery, 'دحان الصايدي');
  assert.equal(f3.scope, 'sales');
  assert.equal(f3.paymentType, 'cash');
  assert.equal(f3.dateRange.from, '2026-12-30');
  const r3 = runUnifiedStoreSearch(idx, f3);
  assert.equal(r3.invoiceCards.length, 1);
  assert.equal(r3.invoiceCards[0].id, 'sale_dahan_1');
});

test('broad plural query "فواتير أمس" does NOT get narrowed to previous entity name', () => {
  const prev = { entityQuery: 'دحان الصايدي', scope: 'all', updatedAt: Date.now() };
  const f = parseSearchQueryFilters('فواتير أمس', prev, REF_TODAY);
  assert.equal(f.mergedFromContext, false);
  assert.equal(f.entityQuery, '');
  assert.equal(f.dateRange.from, '2026-12-30');

  const idx = buildStoreSearchIndex(buildFixture());
  const r = runUnifiedStoreSearch(idx, f);
  assert.equal(r.matchedSales.length, 1);
  assert.equal(r.matchedPurchases.length, 1);
});

test('Arabic phonetic and hamza normalization matches spelling variants (دحان/دهان، الصايدي/الصيدي، الأمل/الامل)', () => {
  assert.equal(arabicPhoneticSkeleton('دحان'), arabicPhoneticSkeleton('دهان'));
  assert.equal(arabicPhoneticSkeleton('الصايدي'), arabicPhoneticSkeleton('الصيدي'));
  assert.ok(scoreArabicQueryMatch('دهان الصيدي', 'دحان الصايدي').score >= 40);
  assert.ok(scoreArabicQueryMatch('الامل', 'بقالة الأمل').score >= 30);

  const idx = buildStoreSearchIndex(buildFixture());
  const f = parseSearchQueryFilters('فاتورة دهان الصيدي', null, REF_TODAY);
  const res = runUnifiedStoreSearch(idx, f);
  assert.equal(res.invoiceCards.length, 1);
  assert.equal(res.invoiceCards[0].partyName, 'دحان الصايدي');
});

test('unrelated missing name returns zero matches and does NOT suggest random suppliers', () => {
  const idx = buildStoreSearchIndex(buildFixture());
  const f = parseSearchQueryFilters('فاتورة زخرفون كوكبي', null, REF_TODAY);
  const res = runUnifiedStoreSearch(idx, f);
  assert.equal(res.totalFound, 0);
  assert.equal(res.suggestions.length, 0);
});

test('alternateDateMatches shows matching invoice from another date if requested date had 0', () => {
  const idx = buildStoreSearchIndex(buildFixture());
  const f = parseSearchQueryFilters('فاتورة دحان الصايدي اليوم', null, REF_TODAY);
  const res = runUnifiedStoreSearch(idx, f);
  assert.equal(res.invoiceCards.length, 0);
  assert.equal(res.alternateDateMatches.length, 1);
  assert.equal(res.alternateDateMatches[0].date, '2026-12-30');
});

test('natural Arabic date parser covers today, yesterday, two days ago, week, month, and explicit dates', () => {
  assert.equal(parseNaturalDateRange('اليوم', REF_TODAY).from, '2026-12-31');
  assert.equal(parseNaturalDateRange('امس', REF_TODAY).from, '2026-12-30');
  assert.equal(parseNaturalDateRange('أول أمس', REF_TODAY).from, '2026-12-29');
  assert.equal(parseNaturalDateRange('قبل اسبوع', REF_TODAY).from, '2026-12-24');
  assert.equal(parseNaturalDateRange('بداية الشهر', REF_TODAY).from, '2026-12-01');
  assert.equal(parseNaturalDateRange('الشهر الماضي', REF_TODAY).from, '2026-11-01');
  assert.equal(parseNaturalDateRange('الشهر الماضي', REF_TODAY).to, '2026-11-30');
  assert.equal(parseNaturalDateRange('بتاريخ 2026-12-25', REF_TODAY).from, '2026-12-25');
  assert.equal(parseNaturalDateRange('30/12/2026', REF_TODAY).from, '2026-12-30');
});

test('in-memory search index hits cache on repeat calls with unchanged data', () => {
  const fixture = buildFixture();
  const idx1 = buildStoreSearchIndex(fixture);
  const idx2 = buildStoreSearchIndex(fixture);
  assert.equal(idx1, idx2);
});

test('Markdown formatter converts **bold**, headings, lists, and tables, removes orphan **, and escapes XSS', () => {
  const raw = [
    '### ملخص الفاتورة',
    'العميل: **دحان الصايدي** بإجمالي **17,400 ر.ي**',
    'نص فيه علامة يتيمة ** لا يجب أن تظهر',
    '- بند أول',
    '- بند ثاني',
    '| الصنف | السعر |',
    '| --- | --- |',
    '| ماء شملان | 1450 |',
    '<script>alert(1)</script>',
  ].join('\n');

  const html = renderAssistantMarkdown(raw);
  assert.ok(!html.includes('**'), 'raw ** must never remain in rendered HTML');
  assert.ok(html.includes('<strong>دحان الصايدي</strong>'));
  assert.ok(html.includes('pia-md-h'));
  assert.ok(html.includes('<ul class="pia-md-list">'));
  assert.ok(html.includes('<table class="pia-md-table">'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));

  const plain = stripMarkdownForShare(raw);
  assert.ok(!plain.includes('**'));
  assert.ok(!plain.includes('###'));
  assert.ok(plain.includes('دحان الصايدي'));
});

test('greetings, thanks, and help are classified properly and never trigger invoice search', () => {
  for (const g of ['الو', 'الوووو', 'ألو', 'السلام عليكم', 'مرحبا', 'هلا', 'صباح الخير', 'مساء الخير', 'كيف حالك', 'hi', 'hello']) {
    assert.equal(detectConversationalIntent(g).kind, 'greeting', `expected greeting for: ${g}`);
  }
  for (const t of ['شكرا', 'تسلم', 'مشكور', 'تمام', 'اوكي', 'يعطيك العافية']) {
    assert.equal(detectConversationalIntent(t).kind, 'thanks', `expected thanks for: ${t}`);
  }
  for (const h of ['مساعدة', 'ايش تقدر تسوي', 'من انت', 'help']) {
    assert.equal(detectConversationalIntent(h).kind, 'help', `expected help for: ${h}`);
  }

  // Greeting followed by a real request strips the greeting and proceeds normally
  const mixed = detectConversationalIntent('السلام عليكم فاتورة سالم العتيبي');
  assert.equal(mixed.kind, null);
  assert.equal(mixed.strippedQuery, 'فاتورة سالم العتيبي');

  // Even against suppliers/items starting with "الو", typing "الو" returns ZERO results!
  clearStoreSearchIndexCache();
  const idx = buildStoreSearchIndex({
    invoices: [
      { id: 'p1', invoiceNumber: '101', supplierName: 'الوطنية للتوريد', date: '2026-12-30', statedTotal: 50000, items: [{ name: 'الورق الفاخر', unit: 'كرتون', qty: 2, unitPrice: 25000 }] },
      { id: 'p2', invoiceNumber: '102', supplierName: 'الوفاء للتجارة', date: '2026-12-30', statedTotal: 12000, items: [] },
    ],
    sales: [],
    knownItems: [
      { key: 'الورق الفاخر__كرتون', name: 'الورق الفاخر', normName: 'الورق الفاخر', unit: 'كرتون', canonicalUnit: 'كرتون', lastPurchasePrice: 25000 },
    ],
    supplierGroups: [
      { name: 'الوطنية للتوريد', invoiceCount: 1, totalSpend: 50000, currency: 'YER', unresolvedAlerts: [] },
      { name: 'الوفاء للتجارة', invoiceCount: 1, totalSpend: 12000, currency: 'YER', unresolvedAlerts: [] },
    ],
    currency: 'YER',
  });
  const aloFilters = parseSearchQueryFilters('الو', null, REF_TODAY);
  assert.equal(aloFilters.entityQuery, '');
  const aloRes = runUnifiedStoreSearch(idx, aloFilters);
  assert.equal(aloRes.totalFound, 0);
  assert.equal(aloRes.invoiceCards.length, 0);
  assert.equal(aloRes.suggestions.length, 0);
});

test('generic customer debt and last item purchase price queries work accurately across sources', () => {
  clearStoreSearchIndexCache();
  const idx = buildStoreSearchIndex({
    invoices: [
      {
        id: 'p_east',
        invoiceNumber: 'P-200',
        supplierName: 'مخازن الشرق',
        date: '2026-12-28',
        currency: 'YER',
        statedTotal: 42000,
        items: [{ name: 'أرز مزة هندي', unit: 'كيس', qty: 4, unitPrice: 10500, lineTotal: 42000 }],
        audit: { status: 'ok', computedSubtotal: 42000, correctedTotal: 42000 },
      },
    ],
    sales: [
      {
        id: 's_salem',
        invoiceNumber: 'S-301',
        customerName: 'سالم العتيبي',
        date: '2026-12-30',
        paymentType: 'credit',
        currency: 'YER',
        total: 15000,
        previousBalance: 8000,
        items: [{ name: 'سكر الأسرة', unit: 'كيس', qty: 1, unitPrice: 15000, lineTotal: 15000 }],
      },
    ],
    knownItems: [
      { key: 'ارز مزه هندي__كيس', name: 'أرز مزة هندي', normName: 'ارز مزه هندي', unit: 'كيس', canonicalUnit: 'كيس', lastPurchasePrice: 10500, lastSupplierName: 'مخازن الشرق', currency: 'YER' },
    ],
    supplierGroups: [
      { name: 'مخازن الشرق', invoiceCount: 1, totalSpend: 42000, currency: 'YER', unresolvedAlerts: [] },
    ],
    currency: 'YER',
  });

  // "آخر سعر شراء أرز مزة" must keep scope='all' so BOTH item price AND purchase invoice card appear!
  const fPrice = parseSearchQueryFilters('آخر سعر شراء أرز مزة', null, REF_TODAY);
  assert.equal(fPrice.scope, 'all');
  const rPrice = runUnifiedStoreSearch(idx, fPrice);
  assert.equal(rPrice.matchedItems.length, 1);
  assert.equal(rPrice.matchedItems[0].lastPurchasePrice, 10500);
  assert.equal(rPrice.matchedPurchases.length, 1);

  // "كم دين سالم العتيبي" sets scope='debts' and finds customer & credit invoice
  const fDebt = parseSearchQueryFilters('كم دين سالم العتيبي', null, REF_TODAY);
  assert.equal(fDebt.scope, 'debts');
  assert.equal(fDebt.entityQuery, 'سالم العتيبي');
  const rDebt = runUnifiedStoreSearch(idx, fDebt);
  assert.equal(rDebt.matchedCustomers.length, 1);
  assert.equal(rDebt.matchedCustomers[0].creditTotal, 15000);
  assert.equal(rDebt.matchedSales.length, 1);

  // Short random gibberish returns ZERO matches and ZERO unrelated suggestions
  const fNoise = parseSearchQueryFilters('همم', null, REF_TODAY);
  const rNoise = runUnifiedStoreSearch(idx, fNoise);
  assert.equal(rNoise.totalFound, 0);
  assert.equal(rNoise.suggestions.length, 0);
});

