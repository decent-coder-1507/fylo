"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import SearchDialog, { openSearch } from "@/components/search/search-dialog";
import { Dialog } from "@/components/ui/dialog";
import { canUseShortcut } from "@/lib/shortcuts";

const GO_TO: Record<string, { name: string; href: string }> = {
  h: { name: "Home", href: "/dashboard" },
  f: { name: "Files", href: "/folders" },
  l: { name: "Share links", href: "/shares" },
  t: { name: "Trash", href: "/trash" },
  s: { name: "Settings", href: "/settings" },
};

const LIST_KEYS: [string, string][] = [
  ["↑ ↓", "Move between files"],
  ["Space", "Select"],
  ["Shift ↑ ↓", "Select several"],
  ["Ctrl A", "Select all loaded files"],
  ["Enter", "Open"],
  ["F2", "Rename or move"],
  ["Delete", "Move to the trash"],
  ["Backspace", "Up one level"],
];

const SEQUENCE_MS = 1_500;

/** Search and help, and the keys that open them from any page */
export default function Shortcuts() {
  const router = useRouter();
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const goUntil = useRef(0);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && key === "k") {
        event.preventDefault();
        openSearch();
        return;
      }
      if (!canUseShortcut(event)) return;

      const destination = Date.now() < goUntil.current ? GO_TO[key] : undefined;
      goUntil.current = key === "g" ? Date.now() + SEQUENCE_MS : 0;
      if (destination) router.push(destination.href);
      else if (key === "/") openSearch();
      else if (key === "?") setIsHelpOpen(true);
      else if (key === "u") document.querySelector<HTMLElement>("[data-upload]")?.click();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [router]);

  return (
    <>
      <SearchDialog />
      {isHelpOpen && (
        <Dialog title="Keyboard shortcuts" onClose={() => setIsHelpOpen(false)}>
          <h3 className="font-medium">Everywhere</h3>
          <Keys
            keys={[
              ["Ctrl K  or  /", "Search"],
              ["U", "Upload files to the open folder"],
              ["[  ]", "Previous or next file, on a file's page"],
              ...Object.entries(GO_TO).map(([key, { name }]): [string, string] => [`G ${key.toUpperCase()}`, `Go to ${name}`]),
            ]}
          />
          <h3 className="mt-5 font-medium">In a list of files</h3>
          <Keys keys={LIST_KEYS} />
          <p className="mt-4 text-ink-2">Shortcuts that are a single key can be turned off in Settings.</p>
        </Dialog>
      )}
    </>
  );
}

const Keys = ({ keys }: { keys: [string, string][] }) => (
  <dl className="mt-1.5 grid grid-cols-[8rem_1fr] gap-y-1.5">
    {keys.map(([key, meaning]) => (
      <div key={key} className="contents">
        <dt className="whitespace-pre text-ink-2">{key}</dt>
        <dd>{meaning}</dd>
      </div>
    ))}
  </dl>
);
