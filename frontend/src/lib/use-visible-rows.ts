"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

const PHONE = "(width < 60rem)";
/** Drawn above and below the visible part, so quick scrolling doesn't show empty space */
const SPARE_ROWS = 10;

const subscribe = (listener: () => void) => {
  const query = window.matchMedia(PHONE);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};
export const useIsPhone = () => useSyncExternalStore(subscribe, () => window.matchMedia(PHONE).matches, () => false);

/** Which rows of a long list are on screen while the page scrolls. The end is not included. */
export function useVisibleRows(list: React.RefObject<HTMLElement | null>, count: number, rowHeight: number) {
  const [range, setRange] = useState({ start: 0, end: 40 });

  useEffect(() => {
    const measure = () => {
      if (!list.current) return;
      const above = -list.current.getBoundingClientRect().top;
      const start = Math.max(0, Math.floor(above / rowHeight) - SPARE_ROWS);
      const end = Math.ceil((above + window.innerHeight) / rowHeight) + SPARE_ROWS;
      setRange((old) => (old.start === start && old.end === end ? old : { start, end }));
    };
    measure();
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [list, count, rowHeight]);

  return { start: Math.min(range.start, count), end: Math.min(range.end, count) };
}
