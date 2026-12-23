import { useEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";

const ProductSuggestionsPortal = ({
  anchorRef,
  matches,
  visible,
  highlightedIndex = 0,
  emptyMessage = "",
  blockOutOfStock = false,
  onSelect,
}) => {
  const [coords, setCoords] = useState(null);
  const itemRefs = useRef([]);

  useEffect(() => {
    if (!visible || (!emptyMessage && (!matches || matches.length === 0))) {
      return;
    }

    const updatePosition = () => {
      const el = anchorRef?.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      setCoords({
        top: rect.bottom + 4,
        left: rect.left,
        width: Math.max(rect.width, 300),
      });
    };

    const rafId = window.requestAnimationFrame(updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [anchorRef, matches, visible, emptyMessage]);

  useEffect(() => {
    if (!visible) return;
    const activeEl = itemRefs.current[highlightedIndex];
    if (activeEl) {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [highlightedIndex, visible]);

  const hasMatches = Array.isArray(matches) && matches.length > 0;
  if (!visible || (!hasMatches && !emptyMessage) || !coords) {
    return null;
  }

  return createPortal(
    <div
      role="listbox"
      style={{
        position: "fixed",
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        minWidth: `${coords.width}px`,
      }}
      className="bg-[var(--bg-card)] border border-[var(--border-soft)] rounded-xl shadow-xl z-[9999] max-h-56 overflow-y-auto"
    >
      {!hasMatches ? (
        <div className="px-3.5 py-2.5 text-xs font-medium text-red-500 bg-red-500/10">
          {emptyMessage}
        </div>
      ) : (
        matches.map((prod, idx) => {
          const isHighlighted = idx === highlightedIndex;
          const isOutOfStock =
            blockOutOfStock && prod.quantity !== undefined && Number(prod.quantity) <= 0;
          return (
            <button
              key={prod._id}
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              type="button"
              role="option"
              aria-selected={isHighlighted}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(prod);
              }}
              className={`w-full text-left px-3 py-2.5 text-xs border-b border-[var(--border-soft)] last:border-b-0 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                isOutOfStock
                  ? "bg-red-500/10 text-[var(--text-secondary)]"
                  : isHighlighted
                  ? "bg-[var(--accent-light)] ring-1 ring-inset ring-[var(--accent)]"
                  : "hover:bg-[var(--bg-card-subtle)]"
              }`}
            >
              <span className="font-semibold text-[var(--text-primary)] truncate">
                {prod.name}
                <span className="ml-1.5 text-[11px] font-normal text-[var(--text-secondary)]">
                  ({prod.sku})
                </span>
              </span>
              <span className="flex items-center gap-1.5 flex-shrink-0">
                {isOutOfStock && (
                  <span className="text-[10px] font-semibold text-red-500 bg-red-500/15 border border-red-500/30 px-1.5 py-0.5 rounded">
                    Out of stock
                  </span>
                )}
                <span className="text-[11px] font-semibold text-[var(--accent)] bg-[var(--bg-card-subtle)] border border-[var(--border-soft)] px-2 py-0.5 rounded-md">
                  ₹{prod.csp || prod.rate || prod.price || 0}
                </span>
              </span>
            </button>
          );
        })
      )}
    </div>,
    document.body
  );
};

export default ProductSuggestionsPortal;
