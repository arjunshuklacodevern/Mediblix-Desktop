/**
 * Mediblix Desktop — Pure Invoice-Based GST & Tax Reporting Utilities
 *
 * Exact frontend mirror of database/repositories/gstMath.js.
 * Uses saved backend invoice tax metadata exclusively — never invents
 * hardcoded 12% or 18% rates when tax fields are missing/null.
 */

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export const normalizeGstPercent = (value) => {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 28) {
    return null;
  }
  return num;
};

export const normalizeTaxType = (value) =>
  String(value || "").trim().toUpperCase() === "IGST" ? "IGST" : "CGST_SGST";

export const getLocalDateKey = (dateValue) => {
  if (!dateValue) return "";
  const str = String(dateValue).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return str;
  }
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

export const computeLineTax = ({
  unitPrice,
  quantity,
  discount = 0,
  gstPercent = null,
  rateIncludesGst = false,
  taxType = "CGST_SGST",
}) => {
  const safePrice = Number(unitPrice) || 0;
  const safeQty = Number(quantity) || 0;
  const safeDiscount = Number(discount) || 0;
  const normalizedGst = normalizeGstPercent(gstPercent);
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
      rateIncludesGst: inclusive,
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

  if (normalizedTaxType === "IGST") {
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
    rateIncludesGst: inclusive,
  };
};

export const computeInvoiceTotals = ({
  items = [],
  extraChargesInput = 0,
  rateIncludesGst = false,
  taxType = "CGST_SGST",
}) => {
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
      rateIncludesGst: Boolean(rateIncludesGst),
      taxType: normalizeTaxType(taxType),
      taxAvailable: true,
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
    rateIncludesGst: Boolean(rateIncludesGst),
    taxType: normalizeTaxType(taxType),
    taxAvailable: false,
  };
};

export const calculateInvoiceTax = (sale) => {
  if (!sale || typeof sale !== "object") {
    return {
      available: false,
      label: "Unavailable",
      grandTotal: 0,
      refundAmount: 0,
      netGrandTotal: 0,
      taxableValue: null,
      cgst: null,
      sgst: null,
      igst: null,
      totalGst: null,
      refundGst: null,
      netGst: null,
      taxType: null,
      extraCharges: 0,
      rateIncludesGst: null,
    };
  }

  const grandTotal = round2(Number(sale.totalAmount) || 0);
  const returns = Array.isArray(sale.returns) ? sale.returns : [];
  const refundFromRecords = returns.reduce(
    (sum, r) => sum + (Number(r.totalRefundAmount) || 0),
    0
  );
  const refundAmount = round2(
    returns.length > 0 ? refundFromRecords : Number(sale.refundAmount) || 0
  );
  const netGrandTotal = round2(Math.max(0, grandTotal - refundAmount));
  const extraCharges = round2(Math.max(0, Number(sale.extraCharges) || 0));

  const hasSavedHeaderTax =
    sale.taxAvailable === true &&
    sale.gstAmount !== null &&
    sale.gstAmount !== undefined &&
    sale.subtotalAmount !== null &&
    sale.subtotalAmount !== undefined;

  if (!hasSavedHeaderTax) {
    return {
      available: false,
      label: "Unavailable",
      grandTotal,
      refundAmount,
      netGrandTotal,
      taxableValue: null,
      cgst: null,
      sgst: null,
      igst: null,
      totalGst: null,
      refundGst: null,
      netGst: null,
      taxType: sale.taxType || null,
      extraCharges,
      rateIncludesGst:
        typeof sale.rateIncludesGst === "boolean" ? sale.rateIncludesGst : null,
    };
  }

  const taxableValue = round2(Number(sale.subtotalAmount) || 0);
  const totalGst = round2(Number(sale.gstAmount) || 0);
  const taxType = normalizeTaxType(sale.taxType);
  const cgst =
    sale.cgstAmount !== null && sale.cgstAmount !== undefined
      ? round2(Number(sale.cgstAmount))
      : taxType === "IGST"
      ? 0
      : round2(totalGst / 2);
  const sgst =
    sale.sgstAmount !== null && sale.sgstAmount !== undefined
      ? round2(Number(sale.sgstAmount))
      : taxType === "IGST"
      ? 0
      : round2(totalGst - cgst);
  const igst =
    sale.igstAmount !== null && sale.igstAmount !== undefined
      ? round2(Number(sale.igstAmount))
      : taxType === "IGST"
      ? totalGst
      : 0;

  let refundGst = 0;
  if (returns.length > 0) {
    const allHaveRefundGst = returns.every(
      (r) => r.refundGstAmount !== null && r.refundGstAmount !== undefined
    );
    refundGst = allHaveRefundGst
      ? round2(returns.reduce((sum, r) => sum + Number(r.refundGstAmount), 0))
      : null;
  } else if (refundAmount > 0 && Array.isArray(sale.items) && sale.items.length > 0) {
    const retItems = sale.items.filter((i) => (Number(i.returnedQuantity) || 0) > 0);
    const allHaveGst = retItems.every(
      (i) => i.gstAmount !== null && i.gstAmount !== undefined && Number(i.quantity) > 0
    );
    refundGst = allHaveGst
      ? round2(
          retItems.reduce(
            (sum, i) =>
              sum + (Number(i.gstAmount) * Number(i.returnedQuantity)) / Number(i.quantity),
            0
          )
        )
      : null;
  }

  const netGst =
    refundGst !== null ? round2(Math.max(0, totalGst - refundGst)) : totalGst;

  return {
    available: true,
    label: null,
    grandTotal,
    refundAmount,
    netGrandTotal,
    taxableValue,
    cgst,
    sgst,
    igst,
    totalGst,
    refundGst,
    netGst,
    taxType,
    extraCharges,
    rateIncludesGst:
      typeof sale.rateIncludesGst === "boolean" ? sale.rateIncludesGst : false,
  };
};

export const summarizeInvoiceTaxes = (sales = []) => {
  let grandTotal = 0;
  let refundAmount = 0;
  let netGrandTotal = 0;
  let taxableTotal = 0;
  let totalGst = 0;
  let refundGstTotal = 0;
  let netGst = 0;
  let cgstTotal = 0;
  let sgstTotal = 0;
  let igstTotal = 0;
  let availableTaxInvoices = 0;
  let unknownTaxInvoices = 0;

  for (const sale of sales) {
    const tax = calculateInvoiceTax(sale);
    grandTotal += tax.grandTotal;
    refundAmount += tax.refundAmount;
    netGrandTotal += tax.netGrandTotal;

    if (tax.available) {
      availableTaxInvoices += 1;
      taxableTotal += tax.taxableValue || 0;
      totalGst += tax.totalGst || 0;
      refundGstTotal += tax.refundGst || 0;
      netGst += tax.netGst || 0;
      cgstTotal += tax.cgst || 0;
      sgstTotal += tax.sgst || 0;
      igstTotal += tax.igst || 0;
    } else {
      unknownTaxInvoices += 1;
    }
  }

  return {
    invoiceCount: sales.length,
    availableTaxInvoices,
    unknownTaxInvoices,
    grandTotal: round2(grandTotal),
    refundAmount: round2(refundAmount),
    netGrandTotal: round2(netGrandTotal),
    taxableTotal: round2(taxableTotal),
    totalGst: round2(totalGst),
    refundGstTotal: round2(refundGstTotal),
    netGst: round2(netGst),
    cgstTotal: round2(cgstTotal),
    sgstTotal: round2(sgstTotal),
    igstTotal: round2(igstTotal),
  };
};
