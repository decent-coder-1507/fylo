"use client";

import { useEffect, useState } from "react";

/** The value once it has stopped changing for a moment, so typing doesn't send a request for every letter. */
export function useDelayed(value: string, ms: number): string {
  const [delayed, setDelayed] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDelayed(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return delayed;
}
