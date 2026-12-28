"use client";

import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import { IconButton } from "@/components/ui/button";

const CLOSING_MS = 150;

/** Closes the dialog that an element is in, with its closing motion. */
export const closeDialog = (element: Element) => element.closest("dialog")?.close();

interface DialogProps {
  title: string;
  /** Runs at once when it is being closed, before the closing motion */
  onClosing?: () => void;
  onClose: () => void;
  children: React.ReactNode;
}

/** Render it to open it. `onClose` runs after it has closed, and should stop rendering it. */
export function Dialog({ title, onClosing, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // The browser would choose the close button. An autoFocus inside has no effect, because the dialog was still closed then.
    content.current!.querySelector<HTMLElement>("input:not([hidden]), select, textarea, button")?.focus();
    // The browser gives focus back to the button that opened it only when a dialog is closed, not when it is removed
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="dialog"
      onClose={(event) => {
        // During development, React closes and opens it once more, and this event then arrives late
        if (event.target !== ref.current || ref.current.open) return;
        onClosing?.();
        setTimeout(() => !ref.current?.open && onClose(), CLOSING_MS);
      }}
      onPointerDown={(event) => event.target === ref.current && ref.current.close()}
    >
      <div className="p-5">
        <div className="mb-4 flex items-start justify-between gap-3">
          <h2 id={titleId} className="min-w-0 wrap-anywhere text-heading font-semibold">
            {title}
          </h2>
          <IconButton label="Close" className="-mr-1.5 -mt-1.5" onClick={() => ref.current?.close()}>
            <X aria-hidden />
          </IconButton>
        </div>
        <div ref={content}>{children}</div>
      </div>
    </dialog>
  );
}

export const DialogActions = ({ children }: { children: React.ReactNode }) => (
  <div className="mt-6 flex flex-wrap justify-end gap-2">{children}</div>
);
