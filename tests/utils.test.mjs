import assert from 'node:assert/strict';
import test from 'node:test';

import {
  formatDateArabic,
  formatItemsCount,
  formatMoney,
  formatMoneyPlain,
  normalizeArabic,
  roundMoney,
  toLatinDigits,
  toNumber,
} from '../src/core/utils.js';

test('toNumber: comma decimal vs thousands', () => {
  assert.equal(toNumber('12,50'), 12.5);
  assert.equal(toNumber('1,234.56'), 1234.56);
  assert.equal(toNumber('1.234,56'), 1234.56);
  assert.equal(toNumber('1,610'), 1610); // single comma + 3 digits = thousands
  assert.equal(toNumber('1,234,567'), 1234567);
  assert.equal(toNumber('0,500'), 0.5);
});

test('toNumber: exponent, pure dot decimal, signs', () => {
  assert.equal(toNumber('1e3'), 1000);
  assert.equal(toNumber('12.280'), 12.28); // pure parser: dot is decimal
  assert.equal(toNumber('-2,5'), -2.5);
  assert.equal(toNumber('+42'), 42);
});

test('toNumber: Arabic-Indic and Persian digits', () => {
  assert.equal(toNumber('١٢٣'), 123);
  assert.equal(toNumber('۱۲۳'), 123);
  assert.equal(toNumber('١٢٫٥'), 12.5);
  assert.equal(normalizeArabic('فاتورة ۱۲۳'), 'فاتوره 123');
});

test('toNumber: non-numeric returns fallback', () => {
  assert.equal(toNumber('abc', null), null);
  assert.equal(toNumber('', null), null);
  assert.equal(toNumber(null, null), null);
  assert.equal(toNumber(undefined, 7), 7);
  assert.equal(toNumber(NaN, 7), 7);
  assert.equal(toNumber(Infinity, 7), 7);
  assert.equal(toNumber(12.5), 12.5);
});

test('roundMoney is symmetric for negatives', () => {
  assert.equal(roundMoney(1.005), 1.01);
  assert.equal(roundMoney(-1.005), -1.01);
  assert.equal(roundMoney(-2.675), -2.68);
  assert.equal(roundMoney('12.505'), 12.51);
  assert.equal(roundMoney(NaN), 0);
});

test('formatMoney handles numeric strings and unknown values', () => {
  assert.match(formatMoney('1234.5', 'SAR'), /1,234\.50/);
  assert.equal(formatMoney(Infinity), '—');
  assert.equal(formatMoney(NaN), '—');
  assert.equal(formatMoney(null), '—');
  assert.equal(formatMoney(''), '—');
  assert.equal(formatMoney('abc'), '—');
  assert.match(formatMoney(0), />0</);
  assert.equal(formatMoneyPlain(null), '—');
  assert.match(formatMoneyPlain('2500', 'YER'), /2,500/);
});

test('formatItemsCount handles Arabic plural rules correctly', () => {
  assert.equal(formatItemsCount(0), 'لا توجد أصناف');
  assert.equal(formatItemsCount(1), 'صنف واحد');
  assert.equal(formatItemsCount(2), 'صنفان');
  assert.equal(formatItemsCount(3), '3 أصناف');
  assert.equal(formatItemsCount(10), '10 أصناف');
  assert.equal(formatItemsCount(11), '11 صنف');
  assert.equal(formatItemsCount(25), '25 صنف');
});

test('toLatinDigits and formatDateArabic output unified English digits', () => {
  assert.equal(toLatinDigits('٢٠٢٦/١٢/٣٠ الساعة ٠٨:٤٥'), '2026/12/30 الساعة 08:45');
  assert.equal(toLatinDigits('۱۲۳۴۵۶'), '123456');
  const formatted = formatDateArabic('2026-12-30');
  assert.match(formatted, /2026/);
  assert.match(formatted, /30/);
  assert.doesNotMatch(formatted, /[٠-٩]/);
});

