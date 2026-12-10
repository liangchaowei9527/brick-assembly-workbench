import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

type Props<T> = {
  label: string; className: string; rows: readonly T[]; rowKey: (row: T) => string | number;
  activeIndex?: number; render: (row: T) => ReactNode; ordered?: boolean;
};
const rowHeight = 48;
const windowHeight = 336;
const overscan = 4;

export function VirtualRows<T>({ label, className, rows, rowKey, activeIndex = -1, render, ordered }: Props<T>) {
  const host = useRef<HTMLOListElement & HTMLUListElement>(null);
  const pendingFocus = useRef<number | null>(null);
  const [top, setTop] = useState(0);
  const maxTop = Math.max(0, rows.length * rowHeight - windowHeight);
  const start = Math.max(0, Math.floor(Math.min(top, maxTop) / rowHeight) - overscan);
  const end = Math.min(rows.length, start + windowHeight / rowHeight + overscan * 2 + 1);
  const Tag = ordered ? 'ol' : 'ul';

  useLayoutEffect(() => {
    const element = host.current;
    if (!element || activeIndex < 0) return;
    const offset = activeIndex * rowHeight;
    if (offset < element.scrollTop || offset + rowHeight > element.scrollTop + element.clientHeight) {
      element.scrollTop = offset;
    }
  }, [activeIndex, rows]);

  useLayoutEffect(() => {
    const index = pendingFocus.current;
    if (index === null || index < start || index >= end) return;
    host.current?.querySelector<HTMLButtonElement>(`[data-index="${index}"] button`)?.focus();
    pendingFocus.current = null;
  }, [start, end]);

  return <Tag ref={host} className={`${className} virtual-rows`} aria-label={label}
    onScroll={event => setTop(event.currentTarget.scrollTop)}
    onKeyDown={event => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || !(event.target instanceof HTMLButtonElement)) return;
      const index = Number(event.target.closest('li')?.dataset.index);
      if (!Number.isInteger(index)) return;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
        : Math.min(rows.length - 1, Math.max(0, index + (event.key === 'ArrowUp' ? -1 : 1)));
      event.preventDefault();
      const button = event.currentTarget.querySelector<HTMLButtonElement>(`[data-index="${next}"] button`);
      if (button) button.focus();
      else {
        pendingFocus.current = next;
        event.currentTarget.scrollTop = next * rowHeight;
      }
    }}>
    {start > 0 && <li className="virtual-spacer" role="presentation" aria-hidden="true" style={{ height: start * rowHeight }} />}
    {rows.slice(start, end).map((row, offset) => <li key={rowKey(row)} data-index={start + offset} aria-posinset={start + offset + 1}
      aria-setsize={rows.length} style={{ height: rowHeight }}>{render(row)}</li>)}
    {end < rows.length && <li className="virtual-spacer" role="presentation" aria-hidden="true" style={{ height: (rows.length - end) * rowHeight }} />}
  </Tag>;
}
