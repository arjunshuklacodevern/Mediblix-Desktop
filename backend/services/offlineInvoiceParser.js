/**
 * Mediblix Desktop — Deterministic Offline Invoice Parser
 *
 * Zero-LLM, zero-download offline fallback for invoice extraction:
 *   1. Digital PDFs  -> embedded text layer via existing documentProcessor (pdf-parse)
 *   2. Scanned PDFs  -> PNG rendering via documentProcessor + Windows built-in WinRT OCR
 *   3. Images        -> Windows built-in WinRT OCR (Windows.Media.Ocr.OcrEngine)
 *   4. Structured parsing -> deterministic pharma table/row extraction + extractionValidator
 *
 * Audio inputs cannot be transcribed without a speech model and fail with
 * AI_ERROR.OFFLINE_UNSUPPORTED. Unreadable/low-confidence documents fail cleanly
 * with AI_ERROR.INVALID_OUTPUT so the user can enter/correct items manually.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { AI_ERROR, AIError } from "./aiErrors.js";
import documentProcessor from "./documentProcessor.js";
import { validateInvoiceItems, cleanString, normalizeDate, normalizeNumber } from "./extractionValidator.js";

const execFileAsync = promisify(execFile);
const OCR_TIMEOUT_MS = Number(process.env.MEDIBLIX_OFFLINE_OCR_TIMEOUT_MS || 25000);
const MAX_OCR_PAGES = 5;

const SKIP_LINE_PATTERNS = [
  /^\s*(s\.?\s*no|sr\.?\s*no|sl\.?\s*no|#|item\s*name|particulars|product\s*name|description)\b.*\b(qty|quantity|rate|price|mrp|amount|batch|hsn)\b/i,
  /^\s*(particulars|description|product|medicine|item)\s*$/i,
  /\b(sub\s*total|grand\s*total|net\s*amount|total\s*amount|total\s*value|invoice\s*total|bill\s*total|taxable\s*(value|amount)|amount\s*(payable|in\s*words)|round\s*off)\b/i,
  /\b(cgst|sgst|igst|utgst|gst\s*@|total\s*gst|vat\s*@)\b/i,
  /\b(gstin|pan\s*no|dl\s*no|d\.?l\.?\s*no|drug\s*lic|cin\s*no|fssai)\b/i,
  /\b(invoice\s*(no|number|#|date)|bill\s*(no|number|date)|po\s*(no|number)|order\s*(no|date)|challan)\b/i,
  /\b(bill\s*to|ship\s*to|sold\s*by|sold\s*to|customer\s*name|patient\s*name|doctor\s*name|supplier\s*:)\b/i,
  /\b(bank\s*name|ifsc|a\/c\s*no|account\s*no|upi\s*id|terms\s*(&|and)\s*conditions|authorized\s*signatory|e\.?\s*&\s*o\.?\s*e)\b/i,
  /^\s*(page\s+\d+(\s+of\s+\d+)?|[-=_*]{3,})\s*$/i,
];

const CATEGORY_KEYWORDS = [
  [/\b(paracetamol|acetaminophen|dolo|calpol|ibuprofen|combiflam|diclofenac|aceclofenac|nimesulide|piroxicam|ketorolac|tramadol|aspirin|zerodol)\b/i, "Analgesics"],
  [/\b(amox|amoxicillin|clav|augmentin|azithro|azithromycin|azee|cefixime|ceftriaxone|cefuroxime|cephalexin|cipro|levofloxacin|ofloxacin|doxycycline|metronidazole|clindamycin|linezolid)\b/i, "Antibiotics"],
  [/\b(metformin|glimepiride|gliclazide|sitagliptin|vildagliptin|dapagliflozin|empagliflozin|insulin|glycomet)\b/i, "Diabetes"],
  [/\b(atorvastatin|rosuvastatin|amlodipine|telmisartan|losartan|metoprolol|atenolol|bisoprolol|clopidogrel|ecosprin|ramipril|furosemide)\b/i, "Cardiology"],
  [/\b(pantoprazole|pan\b|omeprazole|rabeprazole|esomeprazole|domperidone|ondansetron|gelusil|digene|sucralfate|ranitidine|famotidine)\b/i, "Antacids"],
  [/\b(vitamin|b-?complex|becosules|methylcobalamin|cholecalciferol|calciferol|calcium|zinc|folic|iron|ferrous|shelcal|neurobion)\b/i, "Vitamins"],
  [/\b(cetirizine|levocetirizine|fexofenadine|montelukast|allegra|loratadine|chlorpheniramine|salbutamol|budesonide|asthalin)\b/i, "Respiratory"],
  [/\b(oseltamivir|acyclovir|valacyclovir|remdesivir|favipiravir)\b/i, "Antivirals"],
];

function inferCategory(name) {
  const text = String(name || "");
  for (const [pattern, category] of CATEGORY_KEYWORDS) {
    if (pattern.test(text)) return category;
  }
  return "General";
}

function buildWinRtOcrScript(imagePaths) {
  const escapedPaths = imagePaths.map((p) => `'${p.replace(/'/g, "''")}'`).join(", ");
  return `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.FileAccessMode, Windows.Storage, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType=WindowsRuntime] | Out-Null

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and
  $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]

function Await-WinRt($WinRtTask, $ResultType) {
  $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) {
  throw 'Windows OCR engine is not available for user profile languages.'
}

$pagesOut = @()
$paths = @(${escapedPaths})
foreach ($imgPath in $paths) {
  $file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imgPath)) ([Windows.Storage.StorageFile])
  $stream = Await-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $ocrResult = Await-WinRt ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $wordsOut = @()
    foreach ($line in $ocrResult.Lines) {
      foreach ($w in $line.Words) {
        $wordsOut += [PSCustomObject]@{
          text = $w.Text
          x = [Math]::Round($w.BoundingRect.X, 1)
          y = [Math]::Round($w.BoundingRect.Y, 1)
          h = [Math]::Round($w.BoundingRect.Height, 1)
          w = [Math]::Round($w.BoundingRect.Width, 1)
        }
      }
    }
    $pagesOut += [PSCustomObject]@{
      text = $ocrResult.Text
      words = $wordsOut
    }
  } finally {
    if ($null -ne $stream) { $stream.Dispose() }
  }
}

$pagesOut | ConvertTo-Json -Depth 5 -Compress
`.trim();
}

/**
 * Reconstructs tabular rows by clustering OCR words with overlapping vertical centers.
 * Keeps columns separated by " | " when horizontal gaps are large.
 */
function reconstructOcrLines(words = [], fallbackText = "") {
  if (!Array.isArray(words) || words.length === 0) {
    return String(fallbackText || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }

  const normalized = words
    .filter((w) => w && typeof w.text === "string" && w.text.trim())
    .map((w) => ({
      text: w.text.trim(),
      x: Number(w.x) || 0,
      y: Number(w.y) || 0,
      h: Math.max(8, Number(w.h) || 14),
      w: Math.max(4, Number(w.w) || 10),
      cy: (Number(w.y) || 0) + Math.max(8, Number(w.h) || 14) / 2,
    }))
    .sort((a, b) => a.cy - b.cy || a.x - b.x);

  const rows = [];
  for (const word of normalized) {
    const row = rows.find((r) => Math.abs(r.cy - word.cy) <= Math.max(word.h, r.avgH) * 0.6);
    if (row) {
      row.words.push(word);
      const count = row.words.length;
      row.cy = (row.cy * (count - 1) + word.cy) / count;
      row.avgH = (row.avgH * (count - 1) + word.h) / count;
    } else {
      rows.push({ cy: word.cy, avgH: word.h, words: [word] });
    }
  }

  return rows
    .sort((a, b) => a.cy - b.cy)
    .map((row) => {
      const sorted = row.words.sort((a, b) => a.x - b.x);
      let line = "";
      for (let i = 0; i < sorted.length; i++) {
        const cur = sorted[i];
        if (i === 0) {
          line = cur.text;
          continue;
        }
        const prev = sorted[i - 1];
        const gap = cur.x - (prev.x + prev.w);
        const colThreshold = Math.max(18, row.avgH * 1.35);
        line += (gap >= colThreshold ? " | " : " ") + cur.text;
      }
      return line.trim();
    })
    .filter(Boolean);
}

/**
 * Runs Windows built-in WinRT OCR on one or more PNG/JPG/WEBP buffers.
 * Exported override hook for tests via `ocrRunner`.
 */
export async function extractTextWithWindowsOcr(imageBuffers = []) {
  if (process.platform !== "win32") {
    throw new AIError(
      AI_ERROR.OFFLINE_UNSUPPORTED,
      "Offline image OCR requires Windows built-in OCR (win32). Enter items manually or use a digital PDF.",
      { provider: "offline-ocr" }
    );
  }

  if (!Array.isArray(imageBuffers) || imageBuffers.length === 0) {
    return [];
  }

  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "mediblix-ocr-"));
  const tempFiles = [];

  try {
    for (let i = 0; i < imageBuffers.length; i++) {
      const item = imageBuffers[i];
      const ext =
        item.mimeType === "image/jpeg" || item.mimeType === "image/jpg"
          ? ".jpg"
          : item.mimeType === "image/webp"
            ? ".webp"
            : ".png";
      const filePath = path.join(tempDir, `page_${i + 1}${ext}`);
      await fsp.writeFile(filePath, item.buffer);
      tempFiles.push(filePath);
    }

    const script = buildWinRtOcrScript(tempFiles);
    const encoded = Buffer.from(script, "utf16le").toString("base64");

    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      { timeout: OCR_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true }
    );

    const trimmed = String(stdout || "").trim();
    if (!trimmed) return [];

    const parsed = JSON.parse(trimmed);
    const pageList = Array.isArray(parsed) ? parsed : [parsed];
    const allLines = [];
    for (const page of pageList) {
      allLines.push(...reconstructOcrLines(page?.words, page?.text));
    }
    return allLines;
  } catch (error) {
    if (error instanceof AIError) throw error;
    throw new AIError(
      AI_ERROR.LOCAL_UNAVAILABLE,
      "Offline OCR could not read this image. Please check image clarity or enter items manually.",
      { provider: "offline-ocr", details: { reason: "windows-ocr-failed" }, cause: error }
    );
  } finally {
    for (const file of tempFiles) {
      try {
        if (fs.existsSync(file)) await fsp.unlink(file);
      } catch {}
    }
    try {
      await fsp.rmdir(tempDir);
    } catch {}
  }
}

function isLikelyDateToken(token) {
  return (
    /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(token) ||
    /^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$/.test(token) ||
    /^\d{1,2}[-/]\d{2,4}$/.test(token)
  );
}

function isLikelyBatchToken(token) {
  const clean = token.replace(/[^A-Za-z0-9-]/g, "");
  if (clean.length < 3 || clean.length > 20) return false;
  if (isLikelyDateToken(token)) return false;
  if (/^\d+(?:mg|mcg|ml|gm|g|iu|%|s)$/i.test(clean)) return false;
  if (/^(BAT|BATCH|BN|LOT)[-_]?[A-Z0-9-]+$/i.test(clean)) return true;
  // Mixed letters + digits (e.g. B24A12, PCM09, AZI500B), not starting purely like 500MG
  return /[A-Z]/i.test(clean) && /\d/.test(clean) && !/^\d+(mg|ml|mcg|g|iu)$/i.test(clean);
}

function inferQtyAndPrice(numbers = []) {
  if (numbers.length === 0) return { quantity: null, price: null };
  if (numbers.length === 1) {
    const val = numbers[0];
    return val.isDecimal ? { quantity: 1, price: val.num } : { quantity: val.num, price: 0 };
  }

  // If 3+ trailing numbers exist (e.g. Qty, Rate, Total), look for a * b ≈ c
  if (numbers.length >= 3) {
    for (let i = 0; i <= numbers.length - 3; i++) {
      const q = numbers[i];
      const r = numbers[i + 1];
      const t = numbers[i + 2];
      if (!q.isDecimal && q.num >= 1 && q.num <= 50000 && r.num > 0 && t.num > 0) {
        const expected = q.num * r.num;
        if (Math.abs(expected - t.num) <= Math.max(1, expected * 0.25)) {
          return { quantity: q.num, price: r.num };
        }
      }
    }
  }

  // Pair of numbers: integer qty + price (or price + qty)
  const intFirst = numbers.find((n) => !n.isDecimal && n.num >= 1 && n.num <= 50000);
  const priceCand = numbers.find((n) => n !== intFirst && (n.isDecimal || n.num > 0));
  if (intFirst && priceCand) {
    return { quantity: intFirst.num, price: priceCand.num };
  }

  return {
    quantity: Math.round(numbers[0].num) || 1,
    price: numbers[1]?.num ?? 0,
  };
}

/**
 * Parses a single invoice text line into a candidate product object, or null if
 * the line does not look like a medicine/product line item.
 */
function parseLineToCandidate(rawLine) {
  let line = cleanString(rawLine, 400);
  if (!line || line.length < 5) return null;
  if (SKIP_LINE_PATTERNS.some((pat) => pat.test(line))) return null;

  // Strip leading row/serial number (e.g. "1.", "2)", "03  ")
  line = line.replace(/^\s*\d{1,3}[.)]?\s+(?=[A-Za-z])/, "").trim();

  let explicitSignals = 0;
  let sku = null;
  let hsn = null;
  let quantity = null;
  let price = null;
  let expiryDate = null;
  let mfgDate = null;
  let packaging = null;
  let category = null;

  const segments = line
    .split(/\s*\|\s*|\t+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const unlabeledParts = [];

  for (const seg of segments) {
    const qtyMatch = seg.match(/^(?:qty|quantity|units)\s*[:=-]?\s*(\d+(?:\.\d+)?)$/i);
    if (qtyMatch) {
      quantity = normalizeNumber(qtyMatch[1], { min: 1, max: 1_000_000, integer: true });
      if (quantity !== null) explicitSignals += 1;
      continue;
    }

    const priceMatch = seg.match(/^(?:price|rate|mrp|unit\s*price)\s*[:=-]?\s*(?:₹|rs\.?|inr)?\s*(\d+(?:,\d+)*(?:\.\d+)?)$/i);
    if (priceMatch) {
      price = normalizeNumber(priceMatch[1], { min: 0, max: 1_000_000 });
      if (price !== null) explicitSignals += 1;
      continue;
    }

    const expMatch = seg.match(/^(?:exp(?:iry)?(?:\s*date)?)\s*[:=-]?\s*(.+)$/i);
    if (expMatch) {
      const d = normalizeDate(expMatch[1]);
      if (d) {
        expiryDate = d;
        explicitSignals += 1;
        continue;
      }
    }

    const mfgMatch = seg.match(/^(?:mfg(?:\s*date)?|manufacturing\s*date)\s*[:=-]?\s*(.+)$/i);
    if (mfgMatch) {
      const d = normalizeDate(mfgMatch[1]);
      if (d) {
        mfgDate = d;
        explicitSignals += 1;
        continue;
      }
    }

    const batchMatch = seg.match(/^(?:batch(?:\s*no\.?)?|b\.?\s*no\.?|sku|lot)\s*[:=-]?\s*([A-Za-z0-9-]{2,30})$/i);
    if (batchMatch) {
      sku = batchMatch[1].toUpperCase();
      explicitSignals += 1;
      continue;
    }

    const hsnMatch = seg.match(/^(?:hsn(?:\s*code)?)\s*[:=-]?\s*(\d{4,8})$/i);
    if (hsnMatch) {
      hsn = hsnMatch[1];
      explicitSignals += 1;
      continue;
    }

    const packMatch = seg.match(/^(?:pack(?:aging)?)\s*[:=-]?\s*(.+)$/i);
    if (packMatch) {
      packaging = cleanString(packMatch[1], 80);
      continue;
    }

    if (/^(analgesics|antibiotics|diabetes|cardiology|vitamins|antacids|antivirals|respiratory|general)$/i.test(seg)) {
      category = seg.charAt(0).toUpperCase() + seg.slice(1).toLowerCase();
      continue;
    }

    unlabeledParts.push(seg);
  }

  // Parse unlabeled segments or single flat line
  const remainderText = unlabeledParts.join("  ");
  let working = remainderText;

  // Inline labeled fields inside flat lines (e.g. "Paracetamol 500mg Qty 10 Rate 25.50 Exp 2027-05-01")
  const inlineQty = working.match(/\b(?:qty|quantity)\s*[:=-]?\s*(\d+)\b/i);
  if (inlineQty && quantity === null) {
    quantity = normalizeNumber(inlineQty[1], { min: 1, max: 1_000_000, integer: true });
    if (quantity !== null) explicitSignals += 1;
    working = working.replace(inlineQty[0], " ");
  }

  const inlinePrice = working.match(/\b(?:price|rate|mrp)\s*[:=-]?\s*(?:₹|rs\.?|inr)?\s*(\d+(?:,\d+)*(?:\.\d+)?)\b/i);
  if (inlinePrice && price === null) {
    price = normalizeNumber(inlinePrice[1], { min: 0, max: 1_000_000 });
    if (price !== null) explicitSignals += 1;
    working = working.replace(inlinePrice[0], " ");
  }

  const inlineExp = working.match(/\b(?:exp(?:iry)?)\s*[:=-]?\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}[-/]\d{2,4}|[A-Za-z]{3,9}\s+\d{4})\b/i);
  if (inlineExp && !expiryDate) {
    const d = normalizeDate(inlineExp[1]);
    if (d) {
      expiryDate = d;
      explicitSignals += 1;
      working = working.replace(inlineExp[0], " ");
    }
  }

  const inlineBatch = working.match(/\b(?:batch(?:\s*no\.?)?|b\.?\s*no\.?|sku)\s*[:=-]?\s*([A-Za-z0-9-]{2,24})\b/i);
  if (inlineBatch && !sku) {
    sku = inlineBatch[1].toUpperCase();
    explicitSignals += 1;
    working = working.replace(inlineBatch[0], " ");
  }

  const inlineHsn = working.match(/\b(?:hsn)\s*[:=-]?\s*(\d{4,8})\b/i);
  if (inlineHsn && !hsn) {
    hsn = inlineHsn[1];
    explicitSignals += 1;
    working = working.replace(inlineHsn[0], " ");
  }

  // Extract unlabeled dates
  const foundDates = [];
  working = working.replace(/\b(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}[-/]\d{4})\b/g, (m) => {
    const d = normalizeDate(m);
    if (d) {
      foundDates.push(d);
      return " ";
    }
    return m;
  });
  if (foundDates.length === 1 && !expiryDate) {
    expiryDate = foundDates[0];
    explicitSignals += 1;
  } else if (foundDates.length >= 2) {
    const sorted = [...foundDates].sort();
    if (!mfgDate) mfgDate = sorted[0];
    if (!expiryDate) expiryDate = sorted[sorted.length - 1];
    explicitSignals += 1;
  }

  // Extract unlabeled packaging like 10x10 or 1x15
  const packToken = working.match(/\b(\d+\s*[xX*]\s*\d+(?:\s*(?:tab|cap|s))?|\d+\s*(?:tablets|capsules)\s*\/\s*strip)\b/i);
  if (packToken && !packaging) {
    packaging = cleanString(packToken[0], 60);
    working = working.replace(packToken[0], " ");
  }

  // Inspect remaining tokens for unlabeled HSN, batch/SKU, numbers, and name
  const tokens = working.split(/\s+/).filter(Boolean);
  const nameTokens = [];
  const trailingNumbers = [];
  let inNumbersTail = false;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];

    // Standalone 4-8 digit pharma HSN (e.g. 3004, 30049099) after name
    if (!hsn && nameTokens.length > 0 && /^(30\d{2}|30\d{4,6}|\d{6,8})$/.test(tok)) {
      hsn = tok;
      explicitSignals += 1;
      continue;
    }

    // Batch/SKU token after product name
    if (!sku && nameTokens.length > 0 && isLikelyBatchToken(tok)) {
      sku = tok.replace(/[^A-Za-z0-9-]/g, "").toUpperCase();
      explicitSignals += 1;
      continue;
    }

    const currencyCleaned = tok.replace(/[₹$€£,]/g, "");
    if (/^\d+(?:\.\d{1,2})?$/.test(currencyCleaned) && nameTokens.length > 0) {
      const num = Number(currencyCleaned);
      if (Number.isFinite(num) && num >= 0 && num <= 1_000_000) {
        trailingNumbers.push({ num, isDecimal: currencyCleaned.includes(".") });
        inNumbersTail = true;
        continue;
      }
    }

    // Stop collecting name if we already parsed trailing tabular columns
    if (!inNumbersTail && !/^[₹$€£|%]+$/.test(tok)) {
      nameTokens.push(tok);
    }
  }

  const rawName = nameTokens
    .join(" ")
    .replace(/^[-:|]+|[-:|]+$/g, "")
    // OCR occasionally misreads vertical pipe table borders "|" as trailing standalone "I"
    .replace(/(?<=\b(?:mg|mcg|ml|gm|g|iu|tab|tabs|cap|caps|syrup|inj)\b)(?:\s+I)+\s*$/i, "")
    .replace(/(?:\s+I){2,}\s*$/, "");
  const name = cleanString(rawName, 150);
  if (!name || name.replace(/[^A-Za-z]/g, "").length < 3) {
    return null;
  }

  if (trailingNumbers.length > 0 && (quantity === null || price === null)) {
    const inferred = inferQtyAndPrice(trailingNumbers);
    if (quantity === null && inferred.quantity !== null) {
      quantity = inferred.quantity;
      explicitSignals += 1;
    }
    if (price === null && inferred.price !== null && inferred.price > 0) {
      price = inferred.price;
      explicitSignals += 1;
    }
  }

  // Require enough confidence so stray document header lines are never returned
  const hasPriceAndQty = (price || 0) > 0 && (quantity || 0) >= 1;
  if (explicitSignals < 2 && !hasPriceAndQty) {
    return null;
  }

  return {
    name,
    sku: sku || undefined,
    category: category || inferCategory(name),
    quantity: quantity === null ? 1 : quantity,
    price: price === null ? 0 : price,
    expiryDate,
    mfgDate,
    hsn,
    packaging: packaging || "10 Tablets / Strip",
  };
}

/**
 * Extracts validated invoice line items deterministically from plain/OCR text.
 */
export function parseInvoiceText(rawText) {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const candidates = [];
  for (const line of lines) {
    const item = parseLineToCandidate(line);
    if (item) candidates.push(item);
  }

  return validateInvoiceItems(candidates);
}

/**
 * Executes the zero-LLM offline extraction pipeline for validated normalized inputs.
 *
 * @param {Array} inputs - Result of documentProcessor.normalizeInputs()
 * @param {object} [options]
 * @param {Function} [options.ocrRunner] - Optional override for Windows OCR (testing)
 * @returns {Promise<{ data: Array, provider: string, model: string, mode: string }>}
 */
export async function parseInvoiceOffline(inputs, { ocrRunner = extractTextWithWindowsOcr } = {}) {
  if (documentProcessor.hasAudio(inputs)) {
    throw new AIError(
      AI_ERROR.OFFLINE_UNSUPPORTED,
      "Audio recordings need online AI. Connect to the internet or upload the invoice as a PDF or image.",
      { provider: "offline" }
    );
  }

  const textChunks = [];
  const pdfFallbackTextChunks = [];
  const imageInputs = [];
  let usedOcr = false;

  for (const input of inputs) {
    if (input.kind === "pdf") {
      const pdf = await documentProcessor.extractPdfText(input.buffer);
      if (pdf.hasUsableText) {
        textChunks.push(pdf.text);
      } else {
        if (pdf.text && pdf.text.trim()) {
          pdfFallbackTextChunks.push(pdf.text.trim());
        }
        const remainingPages = Math.max(1, MAX_OCR_PAGES - imageInputs.length);
        const pages = await documentProcessor.renderPdfPages(input.buffer, { maxPages: remainingPages });
        for (const page of pages) {
          imageInputs.push({
            mimeType: "image/png",
            buffer: Buffer.from(page.base64, "base64"),
          });
        }
      }
    } else if (input.kind === "image") {
      imageInputs.push({ mimeType: input.mimeType, buffer: input.buffer });
    }
  }

  if (imageInputs.length > 0) {
    usedOcr = true;
    try {
      const ocrLines = await ocrRunner(imageInputs.slice(0, MAX_OCR_PAGES));
      if (ocrLines.length > 0) {
        textChunks.push(ocrLines.join("\n"));
      }
    } catch (error) {
      if (
        error instanceof AIError &&
        error.code === AI_ERROR.LOCAL_UNAVAILABLE.code &&
        pdfFallbackTextChunks.length > 0
      ) {
        usedOcr = false;
        textChunks.push(...pdfFallbackTextChunks);
      } else {
        throw error;
      }
    }
  }

  const combinedText = textChunks.join("\n").trim();
  if (!combinedText) {
    throw new AIError(
      AI_ERROR.INVALID_OUTPUT,
      "Could not extract readable text from this invoice offline. Please verify the file or enter items manually.",
      {
        provider: usedOcr ? "offline-ocr" : "offline-pdf",
        details: { fallbackAttempted: true, canManualEdit: true, extractedItems: 0 },
      }
    );
  }

  const items = parseInvoiceText(combinedText);
  if (!items || items.length === 0) {
    throw new AIError(
      AI_ERROR.INVALID_OUTPUT,
      "Could not confidently parse medicine line items offline from this invoice. You can enter or correct items manually below.",
      {
        provider: usedOcr ? "offline-ocr" : "offline-pdf",
        details: { fallbackAttempted: true, canManualEdit: true, extractedItems: 0 },
      }
    );
  }

  return {
    data: items,
    provider: usedOcr ? "offline-ocr" : "offline-pdf",
    model: usedOcr ? "windows-ocr" : "pdf-text-parser",
    mode: usedOcr ? "ocr" : "text",
  };
}

export default {
  extractTextWithWindowsOcr,
  parseInvoiceText,
  parseInvoiceOffline,
};
