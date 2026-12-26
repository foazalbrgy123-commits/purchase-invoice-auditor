// Offline Arabic Tafqeet (Number to Words) tailored for Yemeni Rial (ريال يمني)

const ONES_M = [
  '',
  'واحد',
  'اثنان',
  'ثلاثة',
  'أربعة',
  'خمسة',
  'ستة',
  'سبعة',
  'ثمانية',
  'تسعة',
  'عشرة',
  'أحد عشر',
  'اثنا عشر',
  'ثلاثة عشر',
  'أربعة عشر',
  'خمسة عشر',
  'ستة عشر',
  'سبعة عشر',
  'ثمانية عشر',
  'تسعة عشر',
];

const TENS = [
  '',
  'عشرة',
  'عشرون',
  'ثلاثون',
  'أربعون',
  'خمسون',
  'ستون',
  'سبعون',
  'ثمانون',
  'تسعون',
];

const HUNDREDS = [
  '',
  'مائة',
  'مائتان',
  'ثلاثمائة',
  'أربعمائة',
  'خمسمائة',
  'ستمائة',
  'سبعمائة',
  'ثمانمائة',
  'تسعمائة',
];

function convertBelowThousand(n) {
  const num = Math.floor(Math.abs(n)) % 1000;
  if (num === 0) return '';

  const parts = [];
  const h = Math.floor(num / 100);
  const rem = num % 100;

  if (h > 0) parts.push(HUNDREDS[h]);

  if (rem > 0) {
    if (rem < 20) {
      parts.push(ONES_M[rem]);
    } else {
      const o = rem % 10;
      const t = Math.floor(rem / 10);
      if (o > 0) {
        parts.push(`${ONES_M[o]} و${TENS[t]}`);
      } else {
        parts.push(TENS[t]);
      }
    }
  }

  return parts.join(' و');
}

function groupToWords(count, singular, dual, plural, accusativeSingular) {
  if (count === 0) return '';
  if (count === 1) return singular;
  if (count === 2) return dual;
  const mod100 = count % 100;
  const text = convertBelowThousand(count);
  if (mod100 >= 3 && mod100 <= 10) {
    return `${text} ${plural}`;
  }
  if (mod100 >= 11 && mod100 <= 99) {
    return `${text} ${accusativeSingular}`;
  }
  // Exact multiples of 100 (e.g. 100 -> مائة ألف, 200 -> مائتا ألف / مائتان ألف)
  if (mod100 === 0) {
    const cleanHundred = text.replace(/^مائتان$/, 'مائتا');
    return `${cleanHundred} ${singular}`;
  }
  return `${text} ${singular}`;
}

/**
 * Converts an integer >= 0 to Arabic words without currency suffix.
 */
export function numberToArabicWords(value) {
  const num = Math.floor(Math.abs(Number(value) || 0));
  if (num === 0) return 'صفر';

  const billions = Math.floor(num / 1_000_000_000);
  const millions = Math.floor((num % 1_000_000_000) / 1_000_000);
  const thousands = Math.floor((num % 1_000_000) / 1000);
  const units = num % 1000;

  const parts = [];

  if (billions > 0) {
    parts.push(groupToWords(billions, 'مليار', 'ملياران', 'مليارات', 'ملياراً'));
  }
  if (millions > 0) {
    parts.push(groupToWords(millions, 'مليون', 'مليونان', 'ملايين', 'مليوناً'));
  }
  if (thousands > 0) {
    parts.push(groupToWords(thousands, 'ألف', 'ألفان', 'آلاف', 'ألفاً'));
  }
  if (units > 0) {
    parts.push(convertBelowThousand(units));
  }

  return parts.join(' و');
}

/**
 * Converts a monetary amount into natural Arabic words followed by "ريال يمني".
 * Example: 6900 => "ستة آلاف وتسعمائة ريال يمني"
 */
export function tafqeetYemeni(amount, { includeCurrency = true } = {}) {
  const cleaned =
    typeof amount === 'string' ? Number(amount.replace(/[,،\s]/g, '')) : Number(amount);
  const num = Number.isFinite(cleaned) ? cleaned : 0;
  const isNegative = num < 0;
  const abs = Math.abs(num);

  // Round to nearest 2 decimals to prevent floating-point noise
  const rounded = Math.round(abs * 100) / 100;
  const intPart = Math.floor(rounded);
  const filsPart = Math.round((rounded - intPart) * 100);

  let result = '';
  if (intPart === 0 && filsPart === 0) {
    result = includeCurrency ? 'صفر ريال يمني' : 'صفر';
  } else if (intPart === 1 && filsPart === 0 && includeCurrency) {
    result = 'ريال يمني واحد';
  } else if (intPart === 2 && filsPart === 0 && includeCurrency) {
    result = 'ريالان يمنيان';
  } else {
    const words = numberToArabicWords(intPart);
    if (!includeCurrency) {
      result = words;
    } else if (intPart === 0) {
      result = `${numberToArabicWords(filsPart)} فلس يمني`;
    } else if (filsPart > 0) {
      result = `${words} ريال يمني و${numberToArabicWords(filsPart)} فلس`;
    } else {
      result = `${words} ريال يمني`;
    }
  }

  return isNegative ? `سالب ${result}` : result;
}
