"use client";

import Link from "next/link";
import { useId, useRef } from "react";
import { IconButton } from "@/components/ui/button";

const GAP = 4;
const EDGE = 8;

interface MenuProps {
  label: string;
  icon: React.ReactNode;
  tabIndex?: number;
  children: React.ReactNode;
}

/** A button with a menu. The browser closes it on Escape or a click elsewhere. On phones it is a sheet. */
export function Menu({ label, icon, tabIndex, children }: MenuProps) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  const items = () => [...menu.current!.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')];

  const place = () => {
    const anchor = button.current!.getBoundingClientRect();
    const { offsetWidth, offsetHeight, style } = menu.current!;
    const fitsBelow = anchor.bottom + GAP + offsetHeight < window.innerHeight - EDGE;
    style.left = `${Math.max(EDGE, anchor.right - offsetWidth)}px`;
    style.top = `${fitsBelow ? anchor.bottom + GAP : Math.max(EDGE, anchor.top - GAP - offsetHeight)}px`;
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const all = items();
    const current = all.indexOf(document.activeElement as HTMLElement);
    const next: Record<string, HTMLElement | undefined> = {
      ArrowDown: all[(current + 1) % all.length],
      ArrowUp: all[(current - 1 + all.length) % all.length],
      Home: all[0],
      End: all[all.length - 1],
    };
    // The list behind the menu has shortcuts of its own
    event.stopPropagation();
    if (event.key === "Tab") menu.current!.hidePopover();
    const target =
      next[event.key] ??
      (event.key.length === 1 && event.key !== " "
        ? [...all.slice(current + 1), ...all].find((item) => item.textContent?.toLowerCase().startsWith(event.key.toLowerCase()))
        : undefined);
    if (!target) return;
    event.preventDefault();
    target.focus();
  };

  return (
    <>
      <IconButton ref={button} label={label} tabIndex={tabIndex} aria-haspopup="menu" popoverTarget={id}>
        {icon}
      </IconButton>
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        className="menu"
        onKeyDown={handleKeyDown}
        onClick={(event) => {
          event.stopPropagation();
          if ((event.target as Element).closest('[role="menuitem"]')) menu.current!.hidePopover();
        }}
        onToggle={(event) => {
          if (event.newState !== "open") return;
          place();
          items()[0]?.focus();
        }}
      >
        {children}
      </div>
    </>
  );
}

const ITEM =
  "flex w-full items-center gap-2.5 rounded-control px-2.5 h-9 max-wide:h-12 text-left text-body text-ink hover:bg-sunken focus-visible:bg-sunken [&_svg]:size-4 [&_svg]:text-ink-3";

interface MenuItemProps {
  icon?: React.ReactNode;
  href?: string;
  onSelect?: () => void;
  danger?: boolean;
  children: React.ReactNode;
}

export function MenuItem({ icon, href, onSelect, danger, children }: MenuItemProps) {
  const className = `${ITEM} ${danger ? "!text-bad [&_svg]:!text-bad" : ""}`;
  if (href) {
    return (
      <Link href={href} role="menuitem" tabIndex={-1} className={className}>
        {icon}
        {children}
      </Link>
    );
  }
  return (
    <button type="button" role="menuitem" tabIndex={-1} className={className} onClick={onSelect}>
      {icon}
      {children}
    </button>
  );
}
