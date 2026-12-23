import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import * as XLSX from "xlsx";
import {
  calculateInvoiceTax,
  summarizeInvoiceTaxes,
  getLocalDateKey,
  round2,
} from "./gstReporting";

/**
 * Utility to process and generate styled PDF, Excel, or CSV reports.
 */

export const REPORT_TYPES = [
  { id: "stock_summary", name: "Stock Summary Report", category: "Inventory" },
  { id: "low_stock", name: "Low Stock & Out of Stock Alert", category: "Inventory" },
  { id: "product_valuation", name: "Product Valuation & Expiry Report", category: "Inventory" },
  { id: "financial_sales", name: "Financial Sales & Revenue Summary", category: "Financial" },
  { id: "gst_tax", name: "GST & Tax Breakdown Report", category: "Financial" },
  { id: "payment_settlement", name: "Payment Method Settlement Report", category: "Financial" },
  { id: "sales_returns", name: "Sales Returns & Refund Audit", category: "Financial" },
  { id: "customer_ledger", name: "Customer Sales & Ledger Report", category: "Analytics" },
  { id: "purchase_orders", name: "Purchase Orders & Supplier Summary", category: "Suppliers" },
];

/**
 * Filter data by date range if applicable
 */
const filterByDateRange = (data, dateField, dateFrom, dateTo) => {
  if (!dateFrom && !dateTo) return data;
  return data.filter((item) => {
    const rawDate = item[dateField] || item.createdAt || item.date;
    if (!rawDate) return false;
    const itemKey = getLocalDateKey(rawDate);
    if (!itemKey) return false;
    if (dateFrom && itemKey < dateFrom) return false;
    if (dateTo && itemKey > dateTo) return false;
    return true;
  });
};

/**
 * Prepares column definitions, row data, and summary metrics for the selected report type
 */
export const prepareReportData = ({
  reportType,
  products = [],
  sales = [],
  customers = [],
  purchaseOrders = [],
  suppliers = [],
  dateFrom = "",
  dateTo = "",
  options = {},
}) => {
  let title = "Mediblix Business Report";
  let columns = [];
  let rows = [];
  let summaryMetrics = [];

  const formatDate = (dateStr) => {
    if (!dateStr) return "N/A";
    const d = new Date(dateStr);
    return isNaN(d.getTime()) ? "N/A" : d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  };

  const formatCurrency = (val) => {
    const num = Number(val) || 0;
    return `₹${num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  switch (reportType) {
    case "stock_summary": {
      title = "Stock Summary Report";
      columns = [
        { header: "Batch/SKU", key: "sku" },
        { header: "Product Name", key: "name" },
        { header: "Category", key: "category" },
        options.hsnDetails && { header: "HSN Code", key: "hsn" },
        { header: "Quantity", key: "quantity" },
        options.priceDetails && { header: "Unit Price", key: "price" },
        options.priceDetails && { header: "Stock Value", key: "totalValue" },
        { header: "Status", key: "status" },
        options.includeExpiry && { header: "Expiry Date", key: "expiryDate" },
        options.reorderAdvice && { header: "Reorder Qty", key: "reorder" },
      ].filter(Boolean);

      let totalQty = 0;
      let totalValue = 0;

      rows = products.map((p) => {
        const qty = p.quantity || 0;
        const price = p.price || 0;
        const val = qty * price;
        totalQty += qty;
        totalValue += val;

        const row = {
          sku: p.sku || "N/A",
          name: p.name || "Unknown Product",
          category: p.category || "General",
          quantity: `${qty} Tablets`,
          status: p.status || (qty > 10 ? "In Stock" : qty > 0 ? "Low Stock" : "Out of Stock"),
        };

        if (options.hsnDetails) row.hsn = p.hsn || "N/A";
        if (options.priceDetails) {
          row.price = formatCurrency(price);
          row.totalValue = formatCurrency(val);
        }
        if (options.includeExpiry) {
          row.expiryDate = formatDate(p.expiryDate);
        }
        if (options.reorderAdvice) {
          row.reorder = qty < 10 ? `${30 - qty} Units` : "Optimal";
        }

        return row;
      });

      summaryMetrics = [
        { label: "Total Unique Products", value: products.length },
        { label: "Total Units in Stock", value: `${totalQty} Units` },
        options.priceDetails && { label: "Total Inventory Valuation", value: formatCurrency(totalValue) },
      ].filter(Boolean);
      break;
    }

    case "low_stock": {
      title = "Low Stock & Out of Stock Alert Report";
      columns = [
        { header: "Batch/SKU", key: "sku" },
        { header: "Product Name", key: "name" },
        { header: "Category", key: "category" },
        options.hsnDetails && { header: "HSN Code", key: "hsn" },
        { header: "Current Stock", key: "quantity" },
        options.priceDetails && { header: "Unit Price", key: "price" },
        { header: "Status", key: "status" },
        options.reorderAdvice && { header: "Reorder Recommendation", key: "reorder" },
        options.includeExpiry && { header: "Expiry Date", key: "expiryDate" },
      ].filter(Boolean);

      const lowStockItems = products.filter(
        (p) => (p.quantity || 0) <= 15 || p.status === "Low Stock" || p.status === "Out of Stock"
      );

      let outOfStockCount = 0;
      let criticalCount = 0;

      rows = lowStockItems.map((p) => {
        const qty = p.quantity || 0;
        if (qty === 0) outOfStockCount++;
        else criticalCount++;

        const row = {
          sku: p.sku || "N/A",
          name: p.name || "Unknown",
          category: p.category || "General",
          quantity: `${qty} Tablets`,
          status: qty === 0 ? "Out of Stock" : "Low Stock Alert",
        };

        if (options.hsnDetails) row.hsn = p.hsn || "N/A";
        if (options.priceDetails) row.price = formatCurrency(p.price || 0);
        if (options.reorderAdvice) {
          row.reorder = qty === 0 ? "Urgent Reorder (+100)" : `Reorder (+${50 - qty})`;
        }
        if (options.includeExpiry) {
          row.expiryDate = formatDate(p.expiryDate);
        }

        return row;
      });

      summaryMetrics = [
        { label: "Low Stock Items", value: criticalCount },
        { label: "Out of Stock Items", value: outOfStockCount },
        { label: "Action Required", value: `${criticalCount + outOfStockCount} Items` },
      ];
      break;
    }

    case "product_valuation": {
      title = "Product Valuation & Expiry Risk Report";
      columns = [
        { header: "SKU", key: "sku" },
        { header: "Product Name", key: "name" },
        { header: "Category", key: "category" },
        options.includeExpiry && { header: "Mfg Date", key: "mfgDate" },
        options.includeExpiry && { header: "Expiry Date", key: "expiryDate" },
        { header: "Quantity", key: "quantity" },
        options.priceDetails && { header: "Unit Price", key: "price" },
        options.priceDetails && { header: "Valuation", key: "valuation" },
        options.includeExpiry && { header: "Expiry Status", key: "expiryStatus" },
        options.reorderAdvice && { header: "Reorder Suggestion", key: "reorder" },
      ].filter(Boolean);

      const today = new Date();
      let totalVal = 0;
      let expiringSoonCount = 0;

      rows = products.map((p) => {
        const qty = p.quantity || 0;
        const price = p.price || 0;
        const val = qty * price;
        totalVal += val;

        let expStatus = "Healthy";
        if (p.expiryDate) {
          const exp = new Date(p.expiryDate);
          const diffDays = Math.ceil((exp - today) / (1000 * 60 * 60 * 24));
          if (diffDays < 0) expStatus = "EXPIRED";
          else if (diffDays <= 90) {
            expStatus = `Expiring (${diffDays}d)`;
            expiringSoonCount++;
          }
        }

        const row = {
          sku: p.sku || "N/A",
          name: p.name || "Unknown",
          category: p.category || "General",
          quantity: `${qty} Tablets`,
        };

        if (options.includeExpiry) {
          row.mfgDate = formatDate(p.mfgDate);
          row.expiryDate = formatDate(p.expiryDate);
          row.expiryStatus = expStatus;
        }
        if (options.priceDetails) {
          row.price = formatCurrency(price);
          row.valuation = formatCurrency(val);
        }
        if (options.reorderAdvice) {
          row.reorder = qty < 20 ? "Place Reorder" : "Optimal Stock";
        }

        return row;
      });

      summaryMetrics = [
        options.priceDetails && { label: "Total Stock Valuation", value: formatCurrency(totalVal) },
        options.includeExpiry && { label: "Expiring within 90 Days", value: `${expiringSoonCount} Products` },
        { label: "Total Catalog Items", value: products.length },
      ].filter(Boolean);
      break;
    }

    case "financial_sales": {
      title = "Financial Sales & Revenue Summary";
      columns = [
        { header: "Invoice #", key: "invoiceNumber" },
        { header: "Date", key: "date" },
        { header: "Customer Name", key: "customer" },
        { header: "Items Count", key: "itemsCount" },
        { header: "Payment Method", key: "paymentMethod" },
        options.priceDetails && { header: "Total Amount", key: "totalAmount" },
        options.profitMargins && { header: "Est. Net Margin (18%)", key: "profit" },
        { header: "Status", key: "status" },
      ].filter(Boolean);

      const filteredSales = filterByDateRange(sales, "createdAt", dateFrom, dateTo);

      let totalRev = 0;
      let totalItemsSold = 0;
      let totalProfit = 0;

      rows = filteredSales.map((s) => {
        const amt = s.totalAmount || 0;
        totalRev += amt;
        const profit = amt * 0.18; // 18% estimated margin
        totalProfit += profit;
        const itemsCount = (s.items || []).reduce((acc, item) => acc + (item.quantity || 1), 0);
        totalItemsSold += itemsCount;

        const customerName = s.customer ? (typeof s.customer === "object" ? s.customer.name : "Registered Customer") : "Walk-in Customer";

        const row = {
          invoiceNumber: s.invoiceNumber || `INV-${s._id?.substring(0, 6)}`,
          date: formatDate(s.createdAt),
          customer: customerName,
          itemsCount: `${itemsCount} Units`,
          paymentMethod: s.paymentMethod || "Cash",
          status: "Paid",
        };

        if (options.priceDetails) {
          row.totalAmount = formatCurrency(amt);
        }
        if (options.profitMargins) {
          row.profit = formatCurrency(profit);
        }

        return row;
      });

      const avgOrderValue = filteredSales.length ? totalRev / filteredSales.length : 0;

      summaryMetrics = [
        options.priceDetails && { label: "Total Net Revenue", value: formatCurrency(totalRev) },
        options.profitMargins && { label: "Est. Net Profit", value: formatCurrency(totalProfit) },
        { label: "Total Completed Sales", value: filteredSales.length },
        options.priceDetails && { label: "Average Order Value", value: formatCurrency(avgOrderValue) },
      ].filter(Boolean);
      break;
    }

    case "gst_tax": {
      title = "GST & Tax Breakdown Report";
      columns = [
        { header: "Invoice #", key: "invoiceNumber" },
        { header: "Date", key: "date" },
        { header: "Customer", key: "customer" },
        { header: "Tax Type", key: "taxType" },
        options.priceDetails && { header: "Taxable Value", key: "taxableValue" },
        options.hsnDetails && { header: "CGST", key: "cgst" },
        options.hsnDetails && { header: "SGST", key: "sgst" },
        options.hsnDetails && { header: "IGST", key: "igst" },
        options.hsnDetails && { header: "Total GST", key: "totalTax" },
        options.priceDetails && { header: "Refund", key: "refund" },
        options.hsnDetails && { header: "Net GST", key: "netGst" },
        options.priceDetails && { header: "Grand Total", key: "grandTotal" },
      ].filter(Boolean);

      const filteredSales = filterByDateRange(sales, "createdAt", dateFrom, dateTo);
      const summary = summarizeInvoiceTaxes(filteredSales);

      rows = filteredSales.map((s) => {
        const tax = calculateInvoiceTax(s);
        const customerName = s.customer ? (typeof s.customer === "object" ? s.customer.name : "Customer") : "Walk-in Customer";

        const row = {
          invoiceNumber: s.invoiceNumber || `INV-${s._id?.substring(0, 6)}`,
          date: formatDate(s.createdAt),
          customer: customerName,
          taxType: tax.available ? (tax.taxType === "IGST" ? "IGST" : "CGST/SGST") : "Unavailable",
        };

        if (options.priceDetails) {
          row.taxableValue = tax.available ? formatCurrency(tax.taxableValue) : "Unavailable";
          row.refund = formatCurrency(tax.refundAmount);
          row.grandTotal = formatCurrency(tax.grandTotal);
        }
        if (options.hsnDetails) {
          row.cgst = tax.available ? formatCurrency(tax.cgst) : "Unavailable";
          row.sgst = tax.available ? formatCurrency(tax.sgst) : "Unavailable";
          row.igst = tax.available ? formatCurrency(tax.igst) : "Unavailable";
          row.totalTax = tax.available ? formatCurrency(tax.totalGst) : "Unavailable";
          row.netGst = tax.available ? formatCurrency(tax.netGst) : "Unavailable";
        }

        return row;
      });

      summaryMetrics = [
        options.priceDetails && { label: "Recorded Taxable Sales", value: formatCurrency(summary.taxableTotal) },
        options.hsnDetails && { label: "Recorded GST (After Returns)", value: formatCurrency(summary.netGst) },
        options.priceDetails && { label: "Gross Invoice Value", value: formatCurrency(summary.grandTotal) },
        summary.unknownTaxInvoices > 0 && { label: "Unavailable Tax Invoices", value: String(summary.unknownTaxInvoices) },
      ].filter(Boolean);
      break;
    }

    case "payment_settlement": {
      title = "Payment Method Settlement Report";
      columns = [
        { header: "Payment Mode", key: "mode" },
        { header: "Total Invoices", key: "count" },
        options.priceDetails && { header: "Collected Amount", key: "amount" },
        { header: "% Share of Revenue", key: "share" },
      ].filter(Boolean);

      const filteredSales = filterByDateRange(sales, "createdAt", dateFrom, dateTo);

      const modeStats = { Cash: { count: 0, total: 0 }, Card: { count: 0, total: 0 }, UPI: { count: 0, total: 0 }, NetBanking: { count: 0, total: 0 } };
      let grandTotal = 0;

      filteredSales.forEach((s) => {
        const mode = s.paymentMethod || "Cash";
        const amt = s.totalAmount || 0;
        grandTotal += amt;
        if (!modeStats[mode]) modeStats[mode] = { count: 0, total: 0 };
        modeStats[mode].count += 1;
        modeStats[mode].total += amt;
      });

      rows = Object.keys(modeStats).map((mode) => {
        const stat = modeStats[mode];
        const share = grandTotal > 0 ? ((stat.total / grandTotal) * 100).toFixed(1) : "0";
        const row = {
          mode,
          count: stat.count,
          share: `${share}%`,
        };

        if (options.priceDetails) {
          row.amount = formatCurrency(stat.total);
        }

        return row;
      });

      summaryMetrics = [
        options.priceDetails && { label: "Total Settled Amount", value: formatCurrency(grandTotal) },
        { label: "Total Transactions", value: filteredSales.length },
      ].filter(Boolean);
      break;
    }

    case "sales_returns": {
      title = "Sales Returns & Refund Audit Report";
      columns = [
        { header: "Sale Invoice #", key: "invoiceNumber" },
        { header: "Date", key: "date" },
        { header: "Returned Product", key: "product" },
        { header: "Returned Qty", key: "returnedQty" },
        options.priceDetails && { header: "Refund Value", key: "refundValue" },
        options.hsnDetails && { header: "Refund GST", key: "refundGst" },
        { header: "Status", key: "status" },
      ].filter(Boolean);

      const filteredSales = filterByDateRange(sales, "createdAt", dateFrom, dateTo);
      let totalReturnedQty = 0;
      let totalRefundAmt = 0;
      let totalRefundGst = 0;
      let hasRefundGst = false;

      filteredSales.forEach((s) => {
        (s.items || []).forEach((item) => {
          if (item.returnedQuantity && item.returnedQuantity > 0) {
            const qty = Number(item.quantity) || 0;
            const retQty = Number(item.returnedQuantity) || 0;
            const discount = Number(item.discount) || 0;
            const refund =
              item.lineTotal !== null && item.lineTotal !== undefined && qty > 0
                ? round2((Number(item.lineTotal) * retQty) / qty)
                : round2((Number(item.price) || 0) * retQty * (1 - discount / 100));
            const itemRefundGst =
              item.gstAmount !== null && item.gstAmount !== undefined && qty > 0
                ? round2((Number(item.gstAmount) * retQty) / qty)
                : null;

            totalReturnedQty += retQty;
            totalRefundAmt = round2(totalRefundAmt + refund);
            if (itemRefundGst !== null) {
              hasRefundGst = true;
              totalRefundGst = round2(totalRefundGst + itemRefundGst);
            }

            const row = {
              invoiceNumber: s.invoiceNumber || `INV-${s._id?.substring(0, 6)}`,
              date: formatDate(s.createdAt),
              product: item.product?.name || "Product Item",
              returnedQty: `${retQty} Tablets`,
              status: "Restocked / Refunded",
            };

            if (options.priceDetails) {
              row.refundValue = formatCurrency(refund);
            }
            if (options.hsnDetails) {
              row.refundGst = itemRefundGst !== null ? formatCurrency(itemRefundGst) : "Unavailable";
            }

            rows.push(row);
          }
        });
      });

      summaryMetrics = [
        { label: "Total Refund Claims", value: rows.length },
        { label: "Total Returned Units", value: `${totalReturnedQty} Units` },
        options.priceDetails && { label: "Total Refunded Value", value: formatCurrency(totalRefundAmt) },
        options.hsnDetails && { label: "Recorded Refund GST", value: hasRefundGst ? formatCurrency(totalRefundGst) : "Unavailable" },
      ].filter(Boolean);
      break;
    }

    case "customer_ledger": {
      title = "Customer Sales & Ledger Report";
      columns = [
        { header: "Customer Name", key: "name" },
        options.customerContact && { header: "Mobile Number", key: "mobile" },
        options.customerContact && { header: "Email Address", key: "email" },
        { header: "Total Orders", key: "orders" },
        options.priceDetails && { header: "Lifetime Spend", key: "spend" },
        options.priceDetails && { header: "Average Basket", key: "avgBasket" },
      ].filter(Boolean);

      const filteredSales = filterByDateRange(sales, "createdAt", dateFrom, dateTo);
      let totalCustomersCount = customers.length;
      let totalLifetimeSpend = 0;

      rows = customers.map((c) => {
        const custSales = filteredSales.filter((s) => (s.customer?._id || s.customer) === c._id);
        const spend = custSales.reduce((acc, curr) => acc + (curr.totalAmount || 0), 0);
        totalLifetimeSpend += spend;
        const avg = custSales.length ? spend / custSales.length : 0;

        const row = {
          name: c.name || "Customer",
          orders: custSales.length,
        };

        if (options.customerContact) {
          row.mobile = c.mobile ? `+91 ${c.mobile}` : "N/A";
          row.email = c.email || "N/A";
        }

        if (options.priceDetails) {
          row.spend = formatCurrency(spend);
          row.avgBasket = formatCurrency(avg);
        }

        return row;
      });

      summaryMetrics = [
        { label: "Total Customers", value: totalCustomersCount },
        options.priceDetails && { label: "Cumulative Customer Spend", value: formatCurrency(totalLifetimeSpend) },
        options.priceDetails && { label: "Avg Spend per Customer", value: formatCurrency(totalCustomersCount ? totalLifetimeSpend / totalCustomersCount : 0) },
      ].filter(Boolean);
      break;
    }

    case "purchase_orders": {
      title = "Purchase Orders & Supplier Summary";
      columns = [
        { header: "PO Number", key: "poNumber" },
        { header: "Supplier Name", key: "supplier" },
        { header: "Order Date", key: "orderDate" },
        { header: "Status", key: "status" },
        { header: "Total Items", key: "itemsCount" },
        options.priceDetails && { header: "Total Order Value", key: "totalValue" },
        options.includeExpiry && { header: "Expected Delivery", key: "expectedDelivery" },
      ].filter(Boolean);

      const filteredPOs = filterByDateRange(purchaseOrders, "createdAt", dateFrom, dateTo);
      let totalPoCost = 0;

      rows = filteredPOs.map((po) => {
        const cost = po.totalAmount || po.totalCost || 0;
        totalPoCost += cost;
        const itemCount = po.items ? po.items.length : 0;

        const row = {
          poNumber: po.poNumber || `PO-${po._id?.substring(0, 6)}`,
          supplier: po.supplierName || po.supplier?.name || "Supplier Partner",
          orderDate: formatDate(po.createdAt || po.orderDate),
          status: po.status || "Pending",
          itemsCount: `${itemCount} Items`,
        };

        if (options.priceDetails) {
          row.totalValue = formatCurrency(cost);
        }
        if (options.includeExpiry) {
          row.expectedDelivery = formatDate(po.expectedDeliveryDate);
        }

        return row;
      });

      summaryMetrics = [
        { label: "Total Purchase Orders", value: filteredPOs.length },
        options.priceDetails && { label: "Total Order Expenses", value: formatCurrency(totalPoCost) },
      ].filter(Boolean);
      break;
    }

    default:
      break;
  }

  return { title, columns, rows, summaryMetrics };
};

/**
 * Downloads report in PDF format
 */
export const downloadPDFReport = ({ title, columns, rows, summaryMetrics, dateFrom, dateTo }) => {
  const doc = new jsPDF("landscape", "mm", "a4");

  // Header Banner
  doc.setFillColor(22, 101, 52); // Green #166534
  doc.rect(0, 0, 297, 24, "F");

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(16);
  doc.setFont("helvetica", "bold");
  doc.text("Mediblix PHARMACY MANAGEMENT", 14, 15);

  doc.setFontSize(11);
  doc.setFont("helvetica", "normal");
  doc.text("Official Business Intelligence Report", 283, 15, { align: "right" });

  // Title & Metadata
  doc.setTextColor(17, 24, 39);
  doc.setFontSize(18);
  doc.setFont("helvetica", "bold");
  doc.text(title, 14, 35);

  doc.setFontSize(9);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(107, 114, 128);

  const dateFilterStr = dateFrom || dateTo ? `Period: ${dateFrom || "Start"} to ${dateTo || "Present"}` : "Period: All Time";
  doc.text(`${dateFilterStr} | Generated on: ${new Date().toLocaleString("en-IN")}`, 14, 42);

  let startY = 48;

  // Render Metric Cards
  if (summaryMetrics && summaryMetrics.length > 0) {
    const cardWidth = 80;
    const cardHeight = 16;
    summaryMetrics.forEach((metric, index) => {
      const xPos = 14 + index * (cardWidth + 10);
      if (xPos + cardWidth <= 283) {
        doc.setFillColor(243, 244, 246);
        doc.roundedRect(xPos, startY, cardWidth, cardHeight, 3, 3, "F");

        doc.setFontSize(8);
        doc.setTextColor(107, 114, 128);
        doc.text(metric.label.toUpperCase(), xPos + 6, startY + 6);

        doc.setFontSize(11);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(22, 101, 52);
        doc.text(String(metric.value).replace(/₹/g, "Rs. "), xPos + 6, startY + 13);
      }
    });
    startY += cardHeight + 8;
  }

  // Render Table
  const tableHeaders = [columns.map((c) => c.header)];
  const tableRows = rows.map((r) => columns.map((c) => String(r[c.key] ?? "").replace(/₹/g, "Rs. ")));

  autoTable(doc, {
    head: tableHeaders,
    body: tableRows,
    startY,
    theme: "grid",
    styles: {
      fontSize: 8.5,
      cellPadding: 3,
      valign: "middle",
      textColor: [31, 41, 55],
    },
    headStyles: {
      fillColor: [22, 101, 52],
      textColor: [255, 255, 255],
      fontStyle: "bold",
    },
    alternateRowStyles: {
      fillColor: [249, 250, 251],
    },
    margin: { left: 14, right: 14 },
    didDrawPage: (data) => {
      // Footer page numbering
      const str = `Page ${doc.internal.getNumberOfPages()}`;
      doc.setFontSize(8);
      doc.setTextColor(156, 163, 175);
      doc.text(str, 283, 203, { align: "right" });
    },
  });

  const sanitizedTitle = title.replace(/[^a-zA-Z0-9]/g, "_");
  const fileName = `Mediblix_${sanitizedTitle}_${new Date().toISOString().split("T")[0]}.pdf`;
  doc.save(fileName);
};

/**
 * Downloads report in Excel (.xlsx) format
 */
export const downloadExcelReport = ({ title, columns, rows, summaryMetrics }) => {
  const exportData = [];

  // Title Block
  exportData.push([title.toUpperCase()]);
  exportData.push([`Generated on: ${new Date().toLocaleString("en-IN")}`]);
  exportData.push([]);

  // Metrics Block
  if (summaryMetrics && summaryMetrics.length > 0) {
    exportData.push(["SUMMARY METRICS"]);
    summaryMetrics.forEach((m) => {
      exportData.push([m.label, m.value]);
    });
    exportData.push([]);
  }

  // Table Headers
  const headerRow = columns.map((c) => c.header);
  exportData.push(headerRow);

  // Table Rows
  rows.forEach((r) => {
    const rowValues = columns.map((c) => r[c.key] || "");
    exportData.push(rowValues);
  });

  const worksheet = XLSX.utils.aoa_to_sheet(exportData);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Mediblix Report");

  const sanitizedTitle = title.replace(/[^a-zA-Z0-9]/g, "_");
  const fileName = `Mediblix_${sanitizedTitle}_${new Date().toISOString().split("T")[0]}.xlsx`;
  XLSX.writeFile(workbook, fileName);
};

/**
 * Downloads report in CSV format
 */
export const downloadCSVReport = ({ title, columns, rows }) => {
  const csvRows = [];

  // Header row
  csvRows.push(columns.map((c) => `"${c.header.replace(/"/g, '""')}"`).join(","));

  // Data rows
  rows.forEach((r) => {
    const rowStr = columns
      .map((c) => {
        const val = r[c.key] !== undefined && r[c.key] !== null ? String(r[c.key]) : "";
        return `"${val.replace(/"/g, '""')}"`;
      })
      .join(",");
    csvRows.push(rowStr);
  });

  const csvString = csvRows.join("\n");
  const blob = new Blob([csvString], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);

  const sanitizedTitle = title.replace(/[^a-zA-Z0-9]/g, "_");
  link.setAttribute("download", `Mediblix_${sanitizedTitle}_${new Date().toISOString().split("T")[0]}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
};
