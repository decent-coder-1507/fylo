"use client";

import { useEffect } from "react";

interface PageHeaderProps {
  /** Text for the browser tab, when the heading is not plain text */
  title: string;
  heading?: React.ReactNode;
  children?: React.ReactNode;
}

/** The heading of a page, with its actions. Also names the browser tab. */
export function PageHeader({ title, heading, children }: PageHeaderProps) {
  useEffect(() => {
    document.title = `${title} | Fylo`;
  }, [title]);

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <h1 className="min-w-0 wrap-anywhere text-title font-semibold">{heading ?? title}</h1>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}
