/**
 * Mediblix Desktop — Shared Server-Side GST Calculation Helpers
 *
 * Single source of truth for invoice, return, and modification tax math.
 * Preserves NULL when GST % is unavailable — never invents default rates.
 */

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function normalizeGstPercent(value, { strict = false } = {}) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 28) {
    if (strict) {
      const err = new Error('GST percent must be a finite number between 0 and 28');
      err.statusCode = 400;
      throw err;
    }
    return null;
  }
  return num;
}

function normalizeTaxType(value) {
  return String(value || '').trim().toUpperCase() === 'IGST' ? 'IGST' : 'CGST_SGST';
}

function computeLineTax({
  unitPrice,
  quantity,
  discount = 0,
  gstPercent = null,
  rateIncludesGst = false,
  taxType = 'CGST_SGST',
}) {
  const safePrice = Number(unitPrice) || 0;
  const safeQty = Number(quantity) || 0;
  const safeDiscount = Number(discount) || 0;
  const normalizedGst = normalizeGstPercent(gstPercent, { strict: false });
  const normalizedTaxType = normalizeTaxType(taxType);
  const inclusive = Boolean(rateIncludesGst);

  const gross = round2(safePrice * safeQty);
  const afterDisc = round2(gross * (1 - safeDiscount / 100));
  const discountAmount = round2(gross - afterDisc);

  if (normalizedGst === null) {
    return {
      gstPercent: null,
      taxableAmount: null,
      gstAmount: null,
      cgstAmount: null,
      sgstAmount: null,
      igstAmount: null,
      lineTotal: afterDisc,
      discountAmount,
      rateIncludesGst: inclusive ? 1 : 0,
    };
  }

  let taxableAmount;
  let gstAmount;
  let lineTotal;

  if (inclusive) {
    taxableAmount = round2(afterDisc / (1 + normalizedGst / 100));
    gstAmount = round2(afterDisc - taxableAmount);
    lineTotal = afterDisc;
  } else {
    taxableAmount = afterDisc;
    gstAmount = round2(taxableAmount * (normalizedGst / 100));
    lineTotal = round2(taxableAmount + gstAmount);
  }

  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;

  if (normalizedTaxType === 'IGST') {
    igstAmount = gstAmount;
  } else {
    cgstAmount = round2(gstAmount / 2);
    sgstAmount = round2(gstAmount - cgstAmount);
  }

  return {
    gstPercent: normalizedGst,
    taxableAmount,
    gstAmount,
    cgstAmount,
    sgstAmount,
    igstAmount,
    lineTotal,
    discountAmount,
    rateIncludesGst: inclusive ? 1 : 0,
  };
}

function computeInvoiceTotals({
  items = [],
  extraChargesInput = 0,
  rateIncludesGst = false,
  taxType = 'CGST_SGST',
}) {
  const extraCharges = round2(Math.max(0, Number(extraChargesInput) || 0));
  const sumLineTotals = items.reduce((sum, i) => sum + (Number(i.lineTotal) || 0), 0);
  const totalAmount = round2(sumLineTotals + extraCharges);
  const discountAmount = round2(items.reduce((sum, i) => sum + (Number(i.discountAmount) || 0), 0));
  const taxAvailable = items.length > 0 && items.every((i) => i.gstPercent !== null);

  if (taxAvailable) {
    return {
      subtotalAmount: round2(items.reduce((sum, i) => sum + (Number(i.taxableAmount) || 0), 0)),
      discountAmount,
      gstAmount: round2(items.reduce((sum, i) => sum + (Number(i.gstAmount) || 0), 0)),
      cgstAmount: round2(items.reduce((sum, i) => sum + (Number(i.cgstAmount) || 0), 0)),
      sgstAmount: round2(items.reduce((sum, i) => sum + (Number(i.sgstAmount) || 0), 0)),
      igstAmount: round2(items.reduce((sum, i) => sum + (Number(i.igstAmount) || 0), 0)),
      extraCharges,
      totalAmount,
      rateIncludesGst: rateIncludesGst ? 1 : 0,
      taxType: normalizeTaxType(taxType),
      taxAvailable: 1,
    };
  }

  return {
    subtotalAmount: null,
    discountAmount,
    gstAmount: null,
    cgstAmount: null,
    sgstAmount: null,
    igstAmount: null,
    extraCharges,
    totalAmount,
    rateIncludesGst: rateIncludesGst ? 1 : 0,
    taxType: normalizeTaxType(taxType),
    taxAvailable: 0,
  };
}

module.exports = {
  round2,
  normalizeGstPercent,
  normalizeTaxType,
  computeLineTax,
  computeInvoiceTotals,
};
