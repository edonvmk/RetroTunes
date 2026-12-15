import React, { useCallback, useEffect, useRef, useState } from 'react';

interface VirtualizedColumnPaneProps {
  title: string;
  items: string[];
  selectedValue: string;
  allLabel: string;
  onSelect: (value: string) => void;
}

const COLUMN_ITEM_HEIGHT = 20;
const COLUMN_OVERSCAN = 12;

export const VirtualizedColumnPane: React.FC<VirtualizedColumnPaneProps> = React.memo(
  ({ title, items, selectedValue, allLabel, onSelect }) => {
    const listRef = useRef<HTMLDivElement | null>(null);
    const [viewportHeight, setViewportHeight] = useState(127);
    const [range, setRange] = useState<{ start: number; end: number }>({
      start: 0,
      end: Math.min(items.length, 30),
    });

    const recomputeRange = useCallback(
      (scrollTop: number, height: number) => {
        const visibleCount = Math.ceil(height / COLUMN_ITEM_HEIGHT);
        const start = Math.max(0, Math.floor(scrollTop / COLUMN_ITEM_HEIGHT) - COLUMN_OVERSCAN);
        const end = Math.min(items.length, start + visibleCount + COLUMN_OVERSCAN * 2);
        setRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
      },
      [items.length]
    );

    useEffect(() => {
      const el = listRef.current;
      if (!el) return;
      const updateSize = () => {
        const h = el.clientHeight || 127;
        setViewportHeight(h);
        recomputeRange(el.scrollTop, h);
      };
      updateSize();
      const ro = new ResizeObserver(updateSize);
      ro.observe(el);
      return () => ro.disconnect();
    }, [recomputeRange]);

    useEffect(() => {
      const el = listRef.current;
      if (!el) return;
      const maxScroll = Math.max(0, items.length * COLUMN_ITEM_HEIGHT - viewportHeight);
      if (el.scrollTop > maxScroll) {
        el.scrollTop = 0;
      }
      recomputeRange(el.scrollTop, viewportHeight);
    }, [items.length, viewportHeight, recomputeRange]);

    const startIdx = Math.min(range.start, items.length);
    const endIdx = Math.min(range.end, items.length);
    const topPad = startIdx * COLUMN_ITEM_HEIGHT;
    const bottomPad = Math.max(0, (items.length - endIdx) * COLUMN_ITEM_HEIGHT);

    return (
      <div className="column-pane">
        <div className="column-pane-header">{title}</div>
        <div
          ref={listRef}
          className="column-pane-list"
          onScroll={(e) => recomputeRange(e.currentTarget.scrollTop, viewportHeight)}
        >
          <div style={{ paddingTop: topPad, paddingBottom: bottomPad }}>
            {items.slice(startIdx, endIdx).map((item) => (
              <div
                key={item}
                className={`column-pane-item ${selectedValue === item ? 'selected' : ''}`}
                onClick={() => onSelect(item)}
              >
                {item === 'All' ? allLabel : item}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }
);
