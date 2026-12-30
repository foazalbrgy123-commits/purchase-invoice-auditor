import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import * as XLSX from 'xlsx';

import {
  buildItemsTemplateWorkbook,
  cleanBarcode,
  cleanImportName,
  cleanImportPrice,
  cleanImportUnit,
  detectColumnMapping,
  detectHeaderRow,
  exportItemsToExcelWorkbook,
  importParsedItemsToStore,
  parseExcelItemsBuffer,
} from '../src/core/itemsImport.js';
import {
  addCustomItem,
  clearAllCatalogItems,
  deleteCustomItem,
  getAllItemPacksSync,
  getAllSalePricesSync,
  getCustomItemSync,
  getCustomItemsSync,
  getInvoicesSync,
  replaceAllIndexedDBData,
  saveItemPack,
  saveSalePrice,
} from '../src/core/db.js';

const REAL_EXCEL_PATH =
  '/home/antigravity/upload/1fa4c295-3954-4596-9b85-f05056663b6b/قائمة_الأصناف.xlsx';

describe('itemsImport helpers', () => {
  it('cleans names, units, barcodes, and prices cleanly', () => {
    assert.equal(cleanImportName('تموينات التعاون\nسجاره كمران\r\n  باكت '), 'تموينات التعاون سجاره كمران باكت');
    assert.equal(cleanImportUnit('حبه'), 'حبة');
    assert.equal(cleanImportUnit('شده'), 'شدة');
    assert.equal(cleanImportUnit('دبه'), 'دبة');
    assert.equal(cleanImportUnit('علبه'), 'علبة');
    assert.equal(cleanImportUnit('كرتونه'), 'كرتون');
    assert.equal(cleanImportUnit('عروسه'), 'عروسة');
    assert.equal(cleanImportUnit('.'), 'حبة');
    assert.equal(cleanImportUnit(''), 'حبة');
    // Preserve authentic Yemeni units
    assert.equal(cleanImportUnit('قرطاس'), 'قرطاس');
    assert.equal(cleanImportUnit('وزن'), 'وزن');
    assert.equal(cleanImportUnit('قطمة'), 'قطمة');
    assert.equal(cleanImportUnit('سطل'), 'سطل');
    assert.equal(cleanImportUnit('نص كيس'), 'نص كيس');

    // Barcode validation
    assert.equal(cleanBarcode('6291102160103'), '6291102160103');
    assert.equal(cleanBarcode('225010411253090'), '225010411253090');
    assert.equal(cleanBarcode('54113794'), '54113794');
    assert.equal(cleanBarcode('حبة'), '');
    assert.equal(cleanBarcode('عليـــه'), '');
    assert.equal(cleanBarcode('0'), '');
    assert.equal(cleanBarcode(''), '');

    // Price parsing
    assert.equal(cleanImportPrice('1,640 '), 1640);
    assert.equal(cleanImportPrice('3,460 '), 3460);
    assert.equal(cleanImportPrice('966.66'), 966.66);
    assert.equal(cleanImportPrice('0'), 0);
    assert.equal(cleanImportPrice(''), 0);
    assert.equal(cleanImportPrice('١٬٢٥٠'), 1250);
  });

  it('detects Smart Accountant Pro header row with hamza («الأسم») past branding rows', () => {
    const rows = [
      ['تموينات التعاون للمواد الغذائية والبهارات', '', '', '', 'AL-TAAWUN'],
      ['العنوان: جولة مصعب', '', '', '', "Sana'a"],
      ['', '', '', '', ''],
      ['قائمة الأصناف', '', '', '', ''],
      ['الأسم', 'الباركود', 'الوحدة', 'سعر الشراء', 'سعر البيع'],
      ['حليب ممتاز 24×170 جم', '6291102160103', 'كرتون', '5,400 ', '5,800 '],
    ];
    const hIdx = detectHeaderRow(rows);
    assert.equal(hIdx, 4);
    const map = detectColumnMapping(rows[hIdx]);
    assert.deepEqual(map, {
      name: 0,
      barcode: 1,
      unit: 2,
      purchasePrice: 3,
      salePrice: 4,
      category: -1,
      packSize: -1,
    });
  });

  it('merges duplicates, skips junk ledger rows, flags below-cost warnings, and round-trips RTL workbooks', () => {
    const wb = XLSX.utils.book_new();
    const aoa = [
      ['اسم المحل', '', '', '', ''],
      ['الأسم', 'الباركود', 'الوحدة', 'سعر الشراء', 'سعر البيع'],
      ['لــــه', 'عليـــه', 'التفاصيــل', '0', '0'],
      ['54000', '0', 'مس', '0', '0'],
      ['جبنة اسيل', '', 'علبه', '0', '0'],
      ['جبنة أسيل ', '6291102160103', 'علبة', '1,500 ', '1,400 '],
      ['كريم كارميلا فوستر', 'حبة', 'نص', '330 ', '330 '],
      ['ماء شملان 6×1.5 لتر', '', 'شده', '1,200 ', '1,500 '],
      ['صنف بدون وحدة', '', '.', '0', '250'],
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet0');
    const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });

    const parsed = parseExcelItemsBuffer(buf);
    assert.equal(parsed.headerRowIndex, 1);
    assert.equal(parsed.stats.skippedCount, 2);
    assert.equal(parsed.stats.duplicateMergedCount, 1);
    assert.equal(parsed.stats.validCount, 4);
    assert.equal(parsed.stats.belowCostCount, 1);
    assert.equal(parsed.stats.withBarcodeCount, 1);
    assert.equal(parsed.stats.invalidBarcodeCount, 1);
    assert.equal(parsed.stats.extractedPackCount, 1);

    const water = parsed.items.find((i) => i.name.includes('شملان'));
    assert.equal(water.unit, 'شدة');
    assert.equal(water.packSize, 6);
    assert.equal(water.packSubUnit, 'قارورة');

    const cheese = parsed.items.find((i) => i.name.includes('اسيل') || i.name.includes('أسيل'));
    assert.equal(cheese.barcode, '6291102160103');
    assert.equal(cheese.purchasePrice, 1500);
    assert.equal(cheese.salePrice, 1400);

    const tpl = buildItemsTemplateWorkbook();
    assert.equal(tpl.SheetNames[0], 'الأصناف');
    assert.equal(tpl.Sheets['الأصناف']['!views'][0].rightToLeft, true);

    const exp = exportItemsToExcelWorkbook(parsed.items, 'تموينات التعاون');
    assert.equal(exp.SheetNames[0], 'الأصناف');
    assert.equal(exp.Sheets['الأصناف']['!views'][0].rightToLeft, true);
  });

  it('supports merge, fill_empty, and add_only import modes without overwriting manual pack sizes', async () => {
    await replaceAllIndexedDBData({});
    await saveItemPack('ماء شملان 6×1.5 لتر', 12, 'قارورة', { parentUnit: 'شدة', source: 'manual' });

    // First import: merge
    const res1 = await importParsedItemsToStore({
      items: [
        {
          name: 'ماء شملان 6×1.5 لتر',
          unit: 'شدة',
          purchasePrice: 1200,
          salePrice: 1500,
          barcode: '6291102160103',
          packSize: 6,
          packSubUnit: 'قارورة',
          packSource: 'extracted',
        },
        {
          name: 'صنف بدون سعر',
          unit: 'قرطاس',
          purchasePrice: 0,
          salePrice: 0,
          barcode: '',
        },
      ],
      mode: 'merge',
      defaultCurrency: 'YER',
    });

    assert.equal(res1.addedItems, 2);
    assert.equal(res1.savedSalePrices, 1);
    assert.equal(getAllSalePricesSync().length, 1); // zero price NOT saved to salePrices
    const pack = getAllItemPacksSync().find((p) => p.name.includes('شملان'));
    assert.equal(pack.packSize, 12); // manual pack preserved!
    assert.equal(pack.source, 'manual');

    // Second import: fill_empty should NOT overwrite existing salePrice 1500
    await importParsedItemsToStore({
      items: [
        { name: 'ماء شملان 6×1.5 لتر', unit: 'شدة', purchasePrice: 9999, salePrice: 9999 },
        { name: 'صنف بدون سعر', unit: 'قرطاس', purchasePrice: 100, salePrice: 150 },
      ],
      mode: 'fill_empty',
    });
    const waterSale = getAllSalePricesSync().find((sp) => sp.name.includes('شملان'));
    assert.equal(waterSale.price, 1500);
    const unpricedNow = getAllSalePricesSync().find((sp) => sp.name.includes('بدون سعر'));
    assert.equal(unpricedNow.price, 150);

    // Third import: add_only skips existing and adds only brand-new
    const res3 = await importParsedItemsToStore({
      items: [
        { name: 'ماء شملان 6×1.5 لتر', unit: 'شدة', salePrice: 2222 },
        { name: 'صنف جديد كلياً', unit: 'حبة', salePrice: 300 },
      ],
      mode: 'add_only',
    });
    assert.equal(res3.addedItems, 1);
    assert.equal(res3.skippedExisting, 1);
    assert.equal(getCustomItemsSync().length, 3);
  });

  it(
    'parses the real uploaded Smart Accountant Pro file (قائمة_الأصناف.xlsx) cleanly',
    { skip: !fs.existsSync(REAL_EXCEL_PATH) },
    () => {
      const buf = fs.readFileSync(REAL_EXCEL_PATH);
      const parsed = parseExcelItemsBuffer(new Uint8Array(buf));

      assert.equal(parsed.sheetName, 'Sheet0');
      assert.equal(parsed.headerRowIndex, 4);
      assert.equal(parsed.mapping.name, 0);
      assert.equal(parsed.mapping.barcode, 1);
      assert.equal(parsed.mapping.unit, 2);
      assert.equal(parsed.mapping.purchasePrice, 3);
      assert.equal(parsed.mapping.salePrice, 4);

      assert.equal(parsed.stats.totalRawRows, 978);
      assert.ok(parsed.stats.skippedCount >= 2, 'should skip ledger header & numeric junk rows');
      assert.ok(parsed.stats.duplicateMergedCount >= 6, 'should merge normalized duplicate groups');
      assert.ok(parsed.stats.withSalePriceCount >= 265, 'should keep real non-zero sale prices');
      assert.ok(parsed.stats.withPurchasePriceCount >= 265, 'should keep real non-zero purchase prices');
      assert.ok(parsed.stats.withBarcodeCount >= 5, 'should keep real barcodes only');
      assert.ok(parsed.stats.belowCostCount >= 1, 'should report non-blocking below-cost warnings');

      // Junk rows must NOT exist in parsed items
      assert.equal(
        parsed.items.some((i) => i.name.includes('لــــه') || i.name === '54000'),
        false
      );
      // Fake barcode "حبة" must NOT be preserved
      const caramel = parsed.items.find((i) => i.name.includes('كريم كارميلا فوستر'));
      assert.ok(caramel);
      assert.equal(caramel.barcode, '');
      // Real Yemeni units preserved
      assert.ok(parsed.topUnits.some((u) => u.unit === 'قرطاس'));
      assert.ok(parsed.topUnits.some((u) => u.unit === 'كرتون'));
    }
  );

  it('replaces item units cleanly, deletes single items, and clears all catalog items without touching invoices', async () => {
    await replaceAllIndexedDBData({
      invoices: [
        { id: 'inv_keep_1', supplierName: 'مورد تجريبي', date: '2026-12-30', items: [] },
      ],
    });

    await addCustomItem('شاي كبوس', 'كرتون', {
      replaceDefaultUnit: true,
      replaceExtraUnits: true,
      extraUnits: ['شدة', 'باكت'],
    });
    await saveSalePrice('شاي كبوس', 'كرتون', 12000);
    await saveSalePrice('شاي كبوس', 'شدة', 2100);
    await saveItemPack('شاي كبوس', 6, 'شدة', { parentUnit: 'كرتون', source: 'manual' });

    let rec = getCustomItemSync('شاي كبوس');
    assert.equal(rec.defaultUnit, 'كرتون');
    assert.deepEqual(rec.extraUnits, ['شدة', 'باكت']);

    // Replace units: remove 'باكت', make 'شدة' default
    await addCustomItem('شاي كبوس', 'شدة', {
      replaceDefaultUnit: true,
      replaceExtraUnits: true,
      extraUnits: ['كرتون'],
    });
    rec = getCustomItemSync('شاي كبوس');
    assert.equal(rec.defaultUnit, 'شدة');
    assert.deepEqual(rec.extraUnits, ['كرتون']);

    // Delete single item
    await addCustomItem('سكر الأسرة', 'كيس');
    assert.equal(getCustomItemsSync().length, 2);
    await deleteCustomItem('سكر الأسرة');
    assert.equal(getCustomItemsSync().length, 1);

    // Clear all catalog items, preserving packs if requested, and ALWAYS preserving invoices
    const res = await clearAllCatalogItems({ includeSalePrices: true, includeItemPacks: false });
    assert.equal(res.customItems, 1);
    assert.equal(res.salePrices, 2);
    assert.equal(getCustomItemsSync().length, 0);
    assert.equal(getAllSalePricesSync().length, 0);
    assert.equal(getAllItemPacksSync().length, 1);
    assert.equal(getInvoicesSync().length, 1);

    // Clear including packs
    await clearAllCatalogItems({ includeSalePrices: true, includeItemPacks: true });
    assert.equal(getAllItemPacksSync().length, 0);
    assert.equal(getInvoicesSync().length, 1);
  });
});
