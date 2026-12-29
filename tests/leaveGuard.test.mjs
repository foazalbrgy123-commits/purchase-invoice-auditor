import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clearDraftFromStorage,
  isCashierDirty,
  isInvoiceDirty,
  loadDraftFromStorage,
  parseStoredDraft,
  saveDraftToStorage,
  serializeInvoiceDraft,
  snapshotInvoice,
  snapshotSale,
} from '../src/core/leaveGuard.js';

const settings = { defaultCurrency: 'YER', defaultTaxRate: 0 };

const emptyInvoice = () => ({
  id: 'inv-1',
  isEditing: false,
  supplierName: '',
  invoiceNumber: '',
  date: '2026-12-29',
  currency: 'YER',
  discount: 0,
  taxRate: 0,
  statedTotal: '',
  notes: '',
  imageUrl: '',
  imageParts: [],
  items: [{ name: '', qty: 1, unit: 'حبة', unitPrice: '', discount: 0, lineTotal: '' }],
});

const emptySale = () => ({
  id: 'sale-1',
  isEditing: false,
  customerName: '',
  paymentType: 'cash',
  previousBalance: '',
  discount: 0,
  items: [{ name: '', unit: 'حبة', qty: 1, unitPrice: '' }],
});

test('empty invoice draft is not dirty; meaningful content is', () => {
  assert.equal(isInvoiceDirty(emptyInvoice(), { settings }), false);
  assert.equal(isInvoiceDirty(null, { settings }), false);

  const withSupplier = emptyInvoice();
  withSupplier.supplierName = 'شركة الروضة';
  assert.equal(isInvoiceDirty(withSupplier, { settings }), true);

  const withItem = emptyInvoice();
  withItem.items[0].name = 'أرز';
  assert.equal(isInvoiceDirty(withItem, { settings }), true);

  const withPriceOnly = emptyInvoice();
  withPriceOnly.items[0].unitPrice = '500';
  assert.equal(isInvoiceDirty(withPriceOnly, { settings }), true);

  const withImage = emptyInvoice();
  withImage.imageParts = [{ dataUrl: 'data:image/jpeg;base64,AAA' }];
  assert.equal(isInvoiceDirty(withImage, { settings }), true);
});

test('default tax rate from settings does not make an empty draft dirty', () => {
  const draft = emptyInvoice();
  draft.taxRate = 5;
  assert.equal(isInvoiceDirty(draft, { settings: { ...settings, defaultTaxRate: 5 } }), false);
  assert.equal(isInvoiceDirty(draft, { settings }), true);
});

test('invoice edit baseline: unchanged is clean, changed is dirty', () => {
  const draft = emptyInvoice();
  draft.isEditing = true;
  draft.supplierName = 'مورد';
  draft.items = [{ name: 'سكر', qty: 2, unit: 'كيس', unitPrice: 100, discount: 0, lineTotal: 200 }];
  draft._baseline = snapshotInvoice(draft);
  assert.equal(isInvoiceDirty(draft, { settings }), false);
  draft.items[0].unitPrice = 110;
  assert.equal(isInvoiceDirty(draft, { settings }), true);
});

test('empty sale draft is not dirty; customer/items/discount are', () => {
  assert.equal(isCashierDirty(emptySale()), false);
  assert.equal(isCashierDirty(null), false);

  const creditOnly = emptySale();
  creditOnly.paymentType = 'credit';
  assert.equal(isCashierDirty(creditOnly), false);

  const withCustomer = emptySale();
  withCustomer.customerName = 'أبو أحمد';
  assert.equal(isCashierDirty(withCustomer), true);

  const withItem = emptySale();
  withItem.items[0] = { name: 'زيت', unit: 'حبة', qty: 1, unitPrice: '' };
  assert.equal(isCashierDirty(withItem), true);
});

test('sale edit baseline comparison', () => {
  const draft = emptySale();
  draft.isEditing = true;
  draft.customerName = 'عميل';
  draft.items = [{ name: 'أرز', unit: 'كيس', qty: 1, unitPrice: 9000 }];
  draft._baseline = snapshotSale(draft);
  assert.equal(isCashierDirty(draft), false);
  draft.discount = 100;
  assert.equal(isCashierDirty(draft), true);
});

test('serializeInvoiceDraft drops oversized images but keeps text/items', () => {
  const draft = emptyInvoice();
  draft.supplierName = 'مورد';
  draft.items[0].name = 'أرز';
  draft.imageUrl = `data:image/jpeg;base64,${'A'.repeat(2_000_000)}`;
  draft.imageParts = [{ id: 'p1', dataUrl: draft.imageUrl, file: { name: 'x.jpg' } }];
  const out = serializeInvoiceDraft(draft);
  assert.equal(out.supplierName, 'مورد');
  assert.equal(out.items[0].name, 'أرز');
  assert.equal(out.imageUrl, '');
  assert.deepEqual(out.imageParts, []);
  assert.equal(out._imagesDroppedForAutosave, true);
});

test('serializeInvoiceDraft keeps small images without File objects', () => {
  const draft = emptyInvoice();
  draft.imageParts = [
    { id: 'p1', dataUrl: 'data:image/jpeg;base64,AAA', base64: 'AAA', file: { name: 'x.jpg' } },
  ];
  const out = serializeInvoiceDraft(draft);
  assert.equal(out.imageParts.length, 1);
  assert.equal(out.imageParts[0].file, null);
  assert.equal(out.imageParts[0].dataUrl, 'data:image/jpeg;base64,AAA');
});

test('parseStoredDraft guards against corrupt JSON and bad shapes', () => {
  assert.equal(parseStoredDraft('{not json'), null);
  assert.equal(parseStoredDraft(''), null);
  assert.equal(parseStoredDraft(null), null);
  assert.equal(parseStoredDraft('[1,2]'), null);
  assert.equal(parseStoredDraft('{"supplierName":"x"}'), null); // no items array
  assert.deepEqual(parseStoredDraft('{"items":[]}'), { items: [] });
});

test('storage round-trip and quota fallback without images', () => {
  const map = new Map();
  const storage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  };
  const serialized = serializeInvoiceDraft({ ...emptyInvoice(), supplierName: 'مورد' });
  assert.equal(saveDraftToStorage('k', serialized, storage), true);
  assert.equal(loadDraftFromStorage('k', storage).supplierName, 'مورد');
  clearDraftFromStorage('k', storage);
  assert.equal(loadDraftFromStorage('k', storage), null);

  // Quota: first write throws, slim retry (no images) succeeds.
  let calls = 0;
  const quotaStorage = {
    getItem: () => null,
    setItem: (k, v) => {
      calls += 1;
      if (calls === 1) throw new Error('QuotaExceededError');
      map.set(k, v);
    },
    removeItem: () => {},
  };
  const withImage = { ...serialized, imageUrl: 'data:image/jpeg;base64,AAA' };
  assert.equal(saveDraftToStorage('k2', withImage, quotaStorage), true);
  assert.equal(JSON.parse(map.get('k2')).imageUrl, '');

  // Total failure is silent.
  const deadStorage = {
    getItem: () => { throw new Error('nope'); },
    setItem: () => { throw new Error('nope'); },
    removeItem: () => { throw new Error('nope'); },
  };
  assert.equal(saveDraftToStorage('k3', serialized, deadStorage), false);
  assert.equal(loadDraftFromStorage('k3', deadStorage), null);
});
