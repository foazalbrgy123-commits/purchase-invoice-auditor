import assert from 'node:assert/strict';
import test from 'node:test';

// Minimal in-memory localStorage fallback so db.js runs cleanly in Node tests
const memStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
  clear: () => memStorage.clear(),
};

const {
  getLatestSavedSalePriceSync,
  saveSale,
  saveSalePrice,
  saveSalePricesBulk,
  getAllSalePricesSync,
  getSalePriceSync,
} = await import('../src/core/db.js');

test('getLatestSavedSalePriceSync requires both item name and unit', async () => {
  await saveSalePrice('أرز بسمتي', 'كيس', 4500);
  assert.equal(getLatestSavedSalePriceSync('أرز بسمتي', ''), null);
  assert.equal(getLatestSavedSalePriceSync('', 'كيس'), null);
  assert.equal(getLatestSavedSalePriceSync('أرز بسمتي', 'كرتون'), null);

  const found = getLatestSavedSalePriceSync('ارز بسمتي', 'كيس');
  assert.ok(found);
  assert.equal(found.price, 4500);
  assert.equal(found.source, 'salePrices');
});

test('getLatestSavedSalePriceSync picks newest price across salePrices and saved sales', async () => {
  await saveSalePrice('زيت طبخ', 'حبة', 1000);
  await new Promise((r) => setTimeout(r, 15));

  await saveSale({
    id: 'sale_test_1',
    seq: 1,
    invoiceNumber: '0001',
    date: '2026-12-30',
    items: [{ name: 'زيت طبخ', unit: 'حبة', qty: 2, unitPrice: 1200 }],
  });

  const found = getLatestSavedSalePriceSync('زيت طبخ', 'حبة');
  assert.ok(found);
  assert.equal(found.price, 1200);
  assert.equal(found.source, 'sales');

  // New unit that only exists in saved sales
  await saveSale({
    id: 'sale_test_2',
    seq: 2,
    invoiceNumber: '0002',
    date: '2026-12-30',
    items: [{ name: 'زيت طبخ', unit: 'كرتون', qty: 1, unitPrice: 11500 }],
  });
  const carton = getLatestSavedSalePriceSync('زيت طبخ', 'كرتون');
  assert.ok(carton);
  assert.equal(carton.price, 11500);
  assert.equal(carton.source, 'sales');
});

test('saveSalePrice skips write when price is unchanged and updates when changed', async () => {
  const first = await saveSalePrice('سكر ناعم', 'كيلو', 700);
  assert.ok(first);
  const firstTs = first.updatedAt;

  await new Promise((r) => setTimeout(r, 15));
  const same = await saveSalePrice('سكر ناعم', 'كيلو', 700);
  assert.equal(same.updatedAt, firstTs, 'updatedAt must not change when price is identical');

  const changed = await saveSalePrice('سكر ناعم', 'كيلو', 750);
  assert.equal(changed.price, 750);
  assert.ok(changed.updatedAt >= firstTs);
  assert.equal(getSalePriceSync('سكر ناعم', 'كيلو')?.price, 750);
});

test('saveSalePricesBulk deduplicates batch and skips unchanged prices', async () => {
  const beforeCount = getAllSalePricesSync().length;
  const saved1 = await saveSalePricesBulk([
    { name: 'شاي أحمر', unit: 'علبة', price: 300 },
    { name: 'شاي أحمر', unit: 'علبة', price: 320 }, // same batch, newer price wins
    { name: 'شاي أحمر', unit: 'كرتون', price: 7200 },
  ]);
  assert.equal(saved1.length, 2);
  assert.equal(getAllSalePricesSync().length, beforeCount + 2);
  assert.equal(getSalePriceSync('شاي أحمر', 'علبة')?.price, 320);
  assert.equal(getSalePriceSync('شاي أحمر', 'كرتون')?.price, 7200);

  // Re-saving exact same prices returns empty array (no duplicate writes)
  const savedSame = await saveSalePricesBulk([
    { name: 'شاي احمر', unit: 'علبه', price: 320 },
    { name: 'شاي أحمر', unit: 'كرتون', price: 7200 },
  ]);
  assert.equal(savedSame.length, 0);

  // Saving one unchanged + one changed + one new unit writes only 2 records
  const savedMixed = await saveSalePricesBulk([
    { name: 'شاي أحمر', unit: 'علبة', price: 320 }, // unchanged -> skip
    { name: 'شاي أحمر', unit: 'كرتون', price: 7400 }, // changed -> update
    { name: 'شاي أحمر', unit: 'شدة', price: 1800 }, // new unit -> insert
  ]);
  assert.equal(savedMixed.length, 2);
  assert.equal(getSalePriceSync('شاي أحمر', 'كرتون')?.price, 7400);
  assert.equal(getSalePriceSync('شاي أحمر', 'شدة')?.price, 1800);
});
