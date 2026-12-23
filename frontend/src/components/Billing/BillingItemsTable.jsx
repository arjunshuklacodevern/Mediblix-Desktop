import { useState, useRef, useEffect } from "react";
import { Plus, X } from "lucide-react";
import { GST_RATES, formatExpiryShort, formatStockBreakdown, selectNumericInput } from "../../utils/pharmacyItemUtils";
import ProductSuggestionsPortal from "../Inventory/ProductSuggestionsPortal";

const BillingItemsTable = ({
  cart,
  products = [],
  minRows = 5,
  onChangeMinRows,
  computeCartItemMetrics,
  onUpdateField,
  onRemoveItem,
  onSelectProduct,
  onInvalidSelect,
  focusRowTarget,
  highlightEmptyCart = false,
}) => {
  const [activeRowIndex, setActiveRowIndex] = useState(null);
  const [rowQueries, setRowQueries] = useState({});
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const activeInputRef = useRef(null);
  const qtyInputRefs = useRef({});

  useEffect(() => {
    if (!focusRowTarget?.id) return;
    const rafId = window.requestAnimationFrame(() => {
      const targetEl = qtyInputRefs.current[focusRowTarget.id];
      if (targetEl) {
        targetEl.focus();
        targetEl.select();
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [focusRowTarget]);

  const emptySlotCount = Math.max(1, minRows - cart.length);
  const emptyRowIndices = Array.from(
    { length: emptySlotCount },
    (_, offset) => cart.length + offset
  );

  const getMatchesForQuery = (queryText) => {
    const trimmed = String(queryText || "").trim().toLowerCase();
    if (!trimmed) return [];
    return products
      .filter(
        (p) =>
          p.name?.toLowerCase().includes(trimmed) ||
          p.sku?.toLowerCase().includes(trimmed) ||
          (p.hsn && p.hsn.toLowerCase().includes(trimmed))
      )
      .slice(0, 6);
  };

  const activeQuery = activeRowIndex !== null ? rowQueries[activeRowIndex] || "" : "";
  const activeMatches = getMatchesForQuery(activeQuery);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 overflow-x-auto overflow-y-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-[var(--border-soft)] bg-[var(--bg-card-subtle)] text-xs font-semibold text-[var(--text-primary)] whitespace-nowrap sticky top-0 z-10 divide-x divide-[var(--border-soft)]">
              <th className="py-2 px-2.5 w-10 text-center">#</th>
              <th className="py-2 px-2.5 min-w-[190px]">Product</th>
              <th className="py-2 px-2 min-w-[78px]">Pack</th>
              <th className="py-2 px-2 min-w-[90px]">Batch</th>
              <th className="py-2 px-2 min-w-[70px]">Expiry</th>
              <th className="py-2 px-2 min-w-[72px]">HSN</th>
              <th className="py-2 px-2 text-right min-w-[52px]">CF</th>
              <th className="py-2 px-2 text-right min-w-[62px]">Qty</th>
              <th className="py-2 px-2 text-right min-w-[62px]">Loose</th>
              <th className="py-2 px-2 text-right min-w-[78px]">Rate/Pack</th>
              <th className="py-2 px-2 text-right min-w-[72px]">MRP</th>
              <th className="py-2 px-2 text-right min-w-[64px]">Disc %</th>
              <th className="py-2 px-2 text-right min-w-[72px]">GST %</th>
              <th className="py-2 px-2.5 text-right min-w-[90px]">Amount</th>
              <th className="py-2 px-2 w-10 text-center"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-soft)] text-sm">
            {cart.map((item, index) => {
              const m = computeCartItemMetrics(item);
              const stockProduct = products.find((p) => p._id === item._id);
              const availableStock = stockProduct ? stockProduct.quantity : item.availableStock ?? item.quantity;
              return (
                <tr
                  key={item._id}
                  className="hover:bg-[var(--bg-card-subtle)] transition-colors align-middle divide-x divide-[var(--border-soft)]"
                >
                  <td className="py-2.5 px-3 text-center text-xs text-[var(--text-secondary)]">
                    {String(index + 1).padStart(2, "0")}
                  </td>

                  <td className="py-2 px-3">
                    <p className="font-medium text-[var(--text-primary)] text-xs leading-snug">
                      {item.name}
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      Stock: {formatStockBreakdown(availableStock, m.cf, item.packType)}
                    </p>
                  </td>

                  <td className="py-2 px-2.5 whitespace-nowrap">
                    <input
                      type="text"
                      value={item.pack ?? item.packaging ?? `1*${m.cf}`}
                      onChange={(e) => onUpdateField(item._id, "pack", e.target.value)}
                      placeholder="1*10"
                      className="w-full min-w-[64px] bg-transparent text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none py-1"
                    />
                  </td>

                  <td className="py-2 px-2.5 whitespace-nowrap">
                    <input
                      type="text"
                      value={item.sku || ""}
                      onChange={(e) => onUpdateField(item._id, "sku", e.target.value)}
                      placeholder="Batch"
                      className="w-full min-w-[78px] bg-transparent text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none py-1"
                    />
                  </td>

                  <td className="py-2 px-2.5 text-xs text-[var(--text-secondary)] whitespace-nowrap">
                    {formatExpiryShort(item.expiryDate)}
                  </td>

                  <td className="py-2 px-2.5 whitespace-nowrap">
                    <input
                      type="text"
                      value={item.hsn || ""}
                      onChange={(e) => onUpdateField(item._id, "hsn", e.target.value)}
                      placeholder="HSN"
                      className="w-full min-w-[64px] bg-transparent text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none py-1"
                    />
                  </td>

                  <td className="py-2 px-2 text-right text-xs font-medium text-[var(--text-secondary)] whitespace-nowrap">
                    {String(item.packType || "").toUpperCase() === "UNITS" ? "—" : m.cf}
                  </td>

                  <td className="py-2 px-2.5 text-right whitespace-nowrap">
                    <input
                      ref={(el) => {
                        if (el) qtyInputRefs.current[item._id] = el;
                        else delete qtyInputRefs.current[item._id];
                      }}
                      type="number"
                      min="0"
                      value={item.packQty === "" ? "" : m.packQty}
                      onFocus={selectNumericInput}
                      onChange={(e) => onUpdateField(item._id, "packQty", e.target.value)}
                      onBlur={(e) => {
                        if (e.target.value === "") {
                          onUpdateField(item._id, "packQty", 0);
                        }
                      }}
                      className="w-14 bg-[var(--input-bg)] border border-[var(--input-border)] rounded px-1.5 py-1 text-right text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:border-[var(--input-focus)] focus:ring-2 focus:ring-[var(--accent)]/25"
                    />
                  </td>

                  <td className="py-2 px-2.5 text-right whitespace-nowrap">
                    {String(item.packType || "").toUpperCase() === "UNITS" ? (
                      <span className="text-xs text-[var(--text-secondary)]">—</span>
                    ) : (
                      <div className="inline-flex flex-col items-end">
                        <input
                          type="number"
                          min="0"
                          value={item.looseQty === "" ? "" : m.looseQty}
                          onFocus={selectNumericInput}
                          onChange={(e) => onUpdateField(item._id, "looseQty", e.target.value)}
                          onBlur={(e) => {
                            if (e.target.value === "") {
                              onUpdateField(item._id, "looseQty", 0);
                            }
                          }}
                          className="w-14 bg-[var(--input-bg)] border border-[var(--input-border)] rounded px-1.5 py-1 text-right text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--input-focus)] focus:ring-2 focus:ring-[var(--accent)]/25"
                        />
                        <span className="text-[10px] text-[var(--text-secondary)] mt-0.5">
                          ₹{(m.rate / m.cf).toFixed(2)}/loose
                        </span>
                      </div>
                    )}
                  </td>

                  <td className="py-2 px-2.5 text-right whitespace-nowrap">
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={item.billingRate !== undefined ? item.billingRate : m.rate}
                      onFocus={selectNumericInput}
                      onChange={(e) => onUpdateField(item._id, "billingRate", e.target.value)}
                      className="w-18 bg-[var(--input-bg)] border border-[var(--input-border)] rounded px-1.5 py-1 text-right text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--input-focus)]"
                    />
                  </td>

                  <td className="py-2 px-2.5 text-right text-xs text-[var(--text-secondary)] whitespace-nowrap">
                    ₹{m.mrp.toFixed(2)}
                  </td>

                  <td className="py-2 px-2.5 text-right whitespace-nowrap">
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="0.5"
                      value={item.discount ?? 0}
                      onFocus={selectNumericInput}
                      onChange={(e) => onUpdateField(item._id, "discount", e.target.value)}
                      className="w-14 bg-[var(--input-bg)] border border-[var(--input-border)] rounded px-1.5 py-1 text-right text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--input-focus)]"
                    />
                  </td>

                  <td className="py-2 px-2.5 text-right whitespace-nowrap">
                    <select
                      value={m.gstPercent === null || m.gstPercent === undefined ? "" : m.gstPercent}
                      onChange={(e) => onUpdateField(item._id, "gstPercent", e.target.value)}
                      className="bg-[var(--input-bg)] border border-[var(--input-border)] rounded px-1.5 py-1 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--input-focus)] cursor-pointer"
                    >
                      <option value="">Unset</option>
                      {GST_RATES.map((rate) => (
                        <option key={rate} value={rate}>
                          {rate}%
                        </option>
                      ))}
                    </select>
                  </td>

                  <td className="py-2 px-3 text-right font-semibold text-[var(--accent)] text-xs whitespace-nowrap">
                    ₹{m.lineTotal.toFixed(2)}
                  </td>

                  <td className="py-2 px-2 text-center">
                    <button
                      type="button"
                      onClick={() => onRemoveItem(item._id)}
                      className="w-7 h-7 rounded-md bg-red-500/10 border border-red-500/25 text-red-500 hover:bg-red-500/20 inline-flex items-center justify-center transition-colors cursor-pointer"
                      title="Remove row"
                      aria-label={`Remove ${item.name}`}
                    >
                      <X size={13} />
                    </button>
                  </td>
                </tr>
              );
            })}

            {emptyRowIndices.map((rowIndex) => (
              <tr
                key={`empty-${rowIndex}`}
                className="hover:bg-[var(--bg-card-subtle)] transition-colors align-middle divide-x divide-[var(--border-soft)]"
              >
                <td className="py-2.5 px-3 text-center text-xs text-[var(--text-secondary)]">
                  {String(rowIndex + 1).padStart(2, "0")}
                </td>

                <td
                  className={`py-2 px-3 ${
                    highlightEmptyCart && rowIndex === cart.length
                      ? "bg-red-500/10 ring-1 ring-inset ring-red-500/60"
                      : ""
                  }`}
                >
                  <input
                    ref={activeRowIndex === rowIndex ? activeInputRef : undefined}
                    type="text"
                    value={rowQueries[rowIndex] || ""}
                    onFocus={(e) => {
                      activeInputRef.current = e.target;
                      setActiveRowIndex(rowIndex);
                      setHighlightedIndex(0);
                    }}
                    onChange={(e) => {
                      activeInputRef.current = e.target;
                      setActiveRowIndex(rowIndex);
                      setHighlightedIndex(0);
                      setRowQueries((prev) => ({ ...prev, [rowIndex]: e.target.value }));
                    }}
                    onKeyDown={(e) => {
                      const queryText = (rowQueries[rowIndex] || "").trim();
                      const matches = getMatchesForQuery(queryText);
                      if (e.key === "ArrowDown" && matches.length > 0) {
                        e.preventDefault();
                        setHighlightedIndex((prev) => (prev + 1) % matches.length);
                      } else if (e.key === "ArrowUp" && matches.length > 0) {
                        e.preventDefault();
                        setHighlightedIndex((prev) => (prev - 1 + matches.length) % matches.length);
                      } else if (e.key === "Enter" && queryText.length > 0) {
                        e.preventDefault();
                        if (matches.length === 0) {
                          if (onInvalidSelect) {
                            onInvalidSelect(`"${queryText}" is not in inventory`);
                          }
                          return;
                        }
                        const chosen = matches[highlightedIndex] || matches[0];
                        if (chosen) {
                          onSelectProduct(chosen);
                          setRowQueries((prev) => ({ ...prev, [rowIndex]: "" }));
                          setActiveRowIndex(null);
                          setHighlightedIndex(0);
                        }
                      } else if (e.key === "Escape") {
                        setActiveRowIndex(null);
                      }
                    }}
                    onBlur={() => setTimeout(() => setActiveRowIndex(null), 180)}
                    placeholder={rowIndex === cart.length ? "product name..." : ""}
                    className={`w-full bg-transparent text-xs focus:outline-none py-1 ${
                      highlightEmptyCart && rowIndex === cart.length
                        ? "text-red-500 placeholder-red-400 font-medium"
                        : "text-[var(--text-primary)] placeholder-[var(--text-muted)]"
                    }`}
                  />
                </td>

                <td className="py-2.5 px-2.5 text-xs text-[var(--text-muted)]">Pack</td>
                <td className="py-2.5 px-2.5 text-xs text-[var(--text-muted)]">Batch</td>
                <td className="py-2.5 px-2.5 text-xs text-[var(--text-muted)]">MM/YY</td>
                <td className="py-2.5 px-2.5 text-xs text-[var(--text-muted)]">HSN</td>
                <td className="py-2.5 px-2.5 text-right text-xs text-[var(--text-muted)]"></td>
                <td className="py-2.5 px-2.5 text-right text-xs text-[var(--text-muted)]"></td>
                <td className="py-2.5 px-2.5 text-right text-xs text-[var(--text-muted)]"></td>
                <td className="py-2.5 px-2.5 text-right text-xs text-[var(--text-muted)]"></td>
                <td className="py-2.5 px-2.5 text-right text-xs text-[var(--text-muted)]"></td>
                <td className="py-2.5 px-2.5 text-right text-xs text-[var(--text-muted)]"></td>
                <td className="py-2.5 px-2.5 text-right text-xs text-[var(--text-muted)]"></td>
                <td className="py-2.5 px-3 text-right text-xs text-[var(--text-secondary)]">
                  —
                </td>
                <td className="py-2 px-2 text-center">
                  <button
                    type="button"
                    onClick={() => {
                      if (rowQueries[rowIndex]) {
                        setRowQueries((prev) => ({ ...prev, [rowIndex]: "" }));
                      } else if (minRows > Math.max(1, cart.length + 1) && onChangeMinRows) {
                        onChangeMinRows((prev) => Math.max(1, prev - 1));
                      }
                    }}
                    className="w-7 h-7 rounded-md bg-red-500/10 border border-red-500/20 text-red-500/70 hover:bg-red-500/20 hover:text-red-500 inline-flex items-center justify-center transition-colors cursor-pointer"
                    title="Clear row"
                    aria-label="Clear row"
                  >
                    <X size={13} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="px-3 py-2 border-t border-[var(--border-soft)] bg-[var(--bg-card-subtle)] flex items-center justify-between flex-shrink-0">
        <button
          type="button"
          onClick={() => onChangeMinRows && onChangeMinRows((prev) => Math.max(prev + 1, cart.length + 2))}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors cursor-pointer"
        >
          <Plus size={13} />
          <span>Add Row</span>
        </button>
        <span className="text-xs text-[var(--text-secondary)]">
          Type in Product cell and press Enter to add, then edit Qty
        </span>
      </div>

      <ProductSuggestionsPortal
        anchorRef={activeInputRef}
        matches={activeMatches}
        highlightedIndex={highlightedIndex}
        emptyMessage="Medicine not found in inventory"
        blockOutOfStock={true}
        visible={activeRowIndex !== null && activeQuery.trim().length > 0}
        onSelect={(product) => {
          onSelectProduct(product);
          if (activeRowIndex !== null) {
            setRowQueries((prev) => ({ ...prev, [activeRowIndex]: "" }));
          }
          setActiveRowIndex(null);
          setHighlightedIndex(0);
        }}
      />
    </div>
  );
};

export default BillingItemsTable;
