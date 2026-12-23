export const PACK_TYPES = [
  "STRIPS",
  "UNITS",
  "STRIP",
  "BOTTLE",
  "VIAL",
  "TUBE",
  "DROPS",
  "SYRUP",
  "CAP",
  "TAB",
  "SACHET",
  "BOX",
];

export const GST_RATES = [0, 5, 12, 18, 28];

export const formatExpiryShort = (expiryValue) => {
  if (!expiryValue) return "N/A";
  const str = String(expiryValue).trim();
  if (/^\d{2}\/\d{2}$/.test(str)) return str;
  const date = new Date(str);
  if (Number.isNaN(date.getTime())) return str;
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const yy = String(date.getFullYear()).slice(-2);
  return `${mm}/${yy}`;
};

export const parseExpiryInputToISO = (val) => {
  if (!val) return "";
  const trimmed = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  const mmYyMatch = trimmed.match(/^(\d{1,2})\/(\d{2,4})$/);
  if (mmYyMatch) {
    const month = Math.min(12, Math.max(1, parseInt(mmYyMatch[1], 10)));
    const rawYear = parseInt(mmYyMatch[2], 10);
    const fullYear = rawYear < 100 ? 2000 + rawYear : rawYear;
    const lastDay = new Date(fullYear, month, 0).getDate();
    return `${fullYear}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  }
  return trimmed;
};

export const computeItemMetrics = (item) => {
  const packType = String(item.packType || "STRIP").toUpperCase();
  const isUnitsType = packType === "UNITS";
  const cf = isUnitsType
    ? 1
    : Math.max(1, Number(item.cf ?? item.tabletsPerStrip ?? 10) || 1);

  let qty = 0;
  let looseQty = 0;

  if (item.qty !== undefined && item.qty !== null && item.qty !== "") {
    qty = Math.max(0, Number(item.qty) || 0);
    looseQty = isUnitsType ? 0 : Math.max(0, Number(item.looseQty ?? 0) || 0);
  } else if (item.quantity !== undefined && item.quantity !== null) {
    const totalUnitsLegacy = Math.max(0, Number(item.quantity) || 0);
    if (!isUnitsType && cf > 1) {
      qty = Math.floor(totalUnitsLegacy / cf);
      looseQty = totalUnitsLegacy % cf;
    } else {
      qty = totalUnitsLegacy;
      looseQty = 0;
    }
  }

  const freeQty = Math.max(0, Number(item.freeQty ?? 0) || 0);
  const rate = Math.max(0, Number(item.rate ?? item.price ?? 0) || 0);
  const mrp = Math.max(0, Number(item.mrp ?? item.price ?? rate ?? 0) || 0);
  const schPercent = Math.max(0, Math.min(100, Number(item.schPercent ?? 0) || 0));
  const discPercent = Math.max(0, Math.min(100, Number(item.discPercent ?? 0) || 0));
  const gstPercent =
    item.gstPercent !== undefined && item.gstPercent !== null && item.gstPercent !== ""
      ? Number(item.gstPercent)
      : 5;

  const looseRate = cf > 0 ? rate / cf : rate;
  const billablePacks = qty + looseQty / cf;
  const grossBase = billablePacks * rate;
  const afterSch = grossBase * (1 - schPercent / 100);
  const computedBase = Number((afterSch * (1 - discPercent / 100)).toFixed(2));
  const computedGst = Number((computedBase * (gstPercent / 100)).toFixed(2));
  const computedTotal = Number((computedBase + computedGst).toFixed(2));

  const baseAmount =
    item.baseAmount !== undefined && Number(item.baseAmount) > 0 && item._dirty !== true
      ? Number(item.baseAmount)
      : computedBase;
  const gstAmount =
    item.gstAmount !== undefined && Number(item.gstAmount) >= 0 && item._dirty !== true && Number(item.baseAmount) > 0
      ? Number(item.gstAmount)
      : computedGst;
  const totalAmount =
    item.totalAmount !== undefined && Number(item.totalAmount) > 0 && item._dirty !== true
      ? Number(item.totalAmount)
      : computedTotal;

  const minCsp = Number((rate * (1 - schPercent / 100) * (1 - discPercent / 100)).toFixed(2));
  const maxCsp = Number((mrp > 0 ? mrp : minCsp).toFixed(2));
  const defaultCsp =
    mrp > 0 ? Number((mrp / (1 + gstPercent / 100)).toFixed(2)) : Number(rate.toFixed(2));
  const csp =
    item.csp !== undefined && item.csp !== "" && Number(item.csp) > 0
      ? Number(item.csp)
      : defaultCsp;
  const isCspBelowMin = minCsp > 0 && csp > 0 && csp < minCsp;
  const totalUnits = (qty + freeQty) * cf + looseQty;
  const pack = item.pack || item.packaging || `1*${cf}`;
  const effectiveBillablePacks = isUnitsType ? qty : qty + looseQty / cf;
  const stockValue = Number((effectiveBillablePacks * rate).toFixed(2));

  return {
    cf,
    qty,
    looseQty,
    freeQty,
    rate,
    mrp,
    schPercent,
    discPercent,
    gstPercent,
    looseRate,
    baseAmount,
    gstAmount,
    totalAmount,
    stockValue,
    minCsp,
    maxCsp,
    csp,
    isCspBelowMin,
    totalUnits,
    pack,
    packType,
  };
};

export const normalizePharmacyItem = (raw) => {
  const m = computeItemMetrics(raw);
  return {
    ...raw,
    name: raw.name || "",
    sku: raw.sku || "",
    hsn: raw.hsn || "",
    category: raw.category || "General",
    pack: m.pack,
    packType: m.packType,
    cf: m.cf,
    qty: m.qty,
    looseQty: m.looseQty,
    freeQty: m.freeQty,
    rate: m.rate,
    mrp: m.mrp,
    schPercent: m.schPercent,
    discPercent: m.discPercent,
    gstPercent: m.gstPercent,
    csp: m.csp,
    baseAmount: m.baseAmount,
    gstAmount: m.gstAmount,
    totalAmount: m.totalAmount,
    quantity: m.totalUnits,
    price: m.csp || m.mrp || m.rate,
    tabletsPerStrip: m.cf,
    packaging: m.pack,
  };
};

export const formatStockBreakdown = (totalUnits, cf = 10, packType = "STRIP") => {
  const qtyNum = Math.max(0, Number(totalUnits) || 0);
  const isUnitsType = String(packType || "").toUpperCase() === "UNITS" || Number(cf) <= 1;
  if (isUnitsType) {
    return `${qtyNum} ${qtyNum === 1 ? "Unit" : "Units"}`;
  }
  const safeCf = Math.max(1, Number(cf) || 10);
  const strips = Math.floor(qtyNum / safeCf);
  const loose = qtyNum % safeCf;
  if (strips > 0 && loose > 0) {
    return `${strips} ${strips === 1 ? "Strip" : "Strips"}, ${loose} Loose (${qtyNum} Tabs)`;
  }
  if (strips > 0) {
    return `${strips} ${strips === 1 ? "Strip" : "Strips"} (${qtyNum} Tabs)`;
  }
  return `${loose} Loose ${loose === 1 ? "Tab" : "Tabs"}`;
};

export const selectNumericInput = (e) => {
  const input = e?.target;
  if (!input || typeof input.select !== "function") return;
  input.select();
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(() => {
      if (typeof document !== "undefined" && document.activeElement === input) {
        input.select();
      }
    });
  }
};
