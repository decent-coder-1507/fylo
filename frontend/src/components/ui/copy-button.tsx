"use client";

import { useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";

/** Browsers offer navigator.clipboard only on https and localhost, and Fylo often runs on a plain home network address. */
async function copyText(text: string, near: Element): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;opacity:0";
    // Inside an open dialog, only elements of that dialog can be selected
    (near.closest("dialog") ?? document.body).append(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    return copied;
  }
}

interface CopyButtonProps {
  text: string;
  /** What it copies: "Copy link" */
  label: string;
  /** Shows the label next to the icon */
  showLabel?: boolean;
}

export function CopyButton({ text, label, showLabel = false }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const handleClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    const button = event.currentTarget;
    if (!(await copyText(text, button))) {
      toast.error("Your browser did not allow copying. Select the text and copy it yourself.");
      return;
    }
    button.focus();
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };

  const icon = "copy-icon absolute inset-0 size-4";
  return (
    <button
      type="button"
      onClick={handleClick}
      title={label}
      aria-label={showLabel ? undefined : label}
      className={`inline-flex h-9 pointer-coarse:h-11 shrink-0 items-center justify-center gap-2 rounded-control text-body font-medium text-ink-2 transition-colors duration-150 hover:bg-sunken hover:text-ink ${showLabel ? "border border-edge bg-surface px-3" : "w-9 pointer-coarse:w-11"}`}
    >
      <span className="relative size-4" aria-hidden>
        <Copy className={`${icon} ${copied ? "scale-50 opacity-0" : ""}`} />
        <Check className={`${icon} ${copied ? "" : "scale-50 opacity-0"}`} />
      </span>
      {showLabel && label}
      <span role="status" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </button>
  );
}

/** A command or value to copy */
export const CopyLine = ({ text, label }: { text: string; label: string }) => (
  <div className="flex max-w-full items-center gap-1 rounded-control bg-sunken py-0.5 pr-0.5 pl-3 text-left">
    <code className="min-w-0 flex-1 wrap-anywhere py-1.5 font-mono text-caption">{text}</code>
    <CopyButton text={text} label={label} />
  </div>
);
