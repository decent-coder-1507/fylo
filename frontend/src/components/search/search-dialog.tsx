"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Folder, Search } from "lucide-react";
import { FileIcon } from "@/components/files/file-icon";
import { Dialog } from "@/components/ui/dialog";
import { inputClass } from "@/components/ui/field";
import { FileName } from "@/components/ui/file-name";
import type { FileSummary } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { count } from "@/lib/format";
import { useFolders, useOverview, useSearch } from "@/lib/queries";
import { useDelayed } from "@/lib/use-delayed";

const OPEN_EVENT = "fylo:open-search";
const TYPING_MS = 120;
const SHOWN_FOLDERS = 3;

export const openSearch = () => window.dispatchEvent(new Event(OPEN_EVENT));

export default function SearchDialog() {
  const [isOpen, setIsOpen] = useState(false);
  useEffect(() => {
    const open = () => setIsOpen(true);
    window.addEventListener(OPEN_EVENT, open);
    return () => window.removeEventListener(OPEN_EVENT, open);
  }, []);
  return isOpen && <Palette onClose={() => setIsOpen(false)} />;
}

interface Option {
  id: string;
  href: string;
  content: React.ReactNode;
}

function Palette({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const query = text.trim();
  const searched = useDelayed(query, TYPING_MS);
  const search = useSearch(searched);
  const { data: folders } = useFolders();
  const { data: overview } = useOverview();

  const fileOption = (file: FileSummary): Option => ({
    id: `result-${file.id}`,
    href: `/files/${file.id}`,
    content: (
      <>
        <FileIcon name={file.name} />
        <span className="min-w-0 flex-1">
          <FileName path={file.path} showDirectory />
        </span>
        <span className="max-w-32 shrink-0 truncate text-caption text-ink-2">{file.folder?.name}</span>
      </>
    ),
  });

  const foundFolders = (query.length >= 2 ? (folders ?? []) : [])
    .filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()))
    .slice(0, SHOWN_FOLDERS);

  const groups: { title: string; options: Option[] }[] = search.isLongEnough
    ? [
        {
          title: "Folders",
          options: foundFolders.map(({ id, name, _count }) => ({
            id: `result-${id}`,
            href: `/folders/${id}`,
            content: (
              <>
                <Folder aria-hidden className="size-4.5 shrink-0 text-ink-3" />
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <span className="shrink-0 text-caption text-ink-2">{count(_count.files, "file")}</span>
              </>
            ),
          })),
        },
        { title: "Files", options: search.byName.map(fileOption) },
        { title: "Files with similar content", options: search.similar.map(fileOption) },
      ]
    : [{ title: "Recently added", options: (overview?.recentFiles ?? []).slice(0, 5).map(fileOption) }];

  const options = groups.flatMap((group) => group.options);
  const index = Math.max(0, options.findIndex(({ id }) => id === highlighted));
  const current = options[index];
  // Right after typing, the list still belongs to an earlier text. Then only a choice made by hand counts.
  const isUpToDate = searched === query && !search.isOutdated && (search.isLongEnough || !query);
  const canOpenCurrent = current && (isUpToDate || current.id === highlighted);

  const open = (href: string) => {
    onClose();
    router.push(href);
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!options.length) return;
      const next = options[(index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length];
      setHighlighted(next.id);
      document.getElementById(next.id)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey || !canOpenCurrent) && query) {
      open(`/search?q=${encodeURIComponent(query)}`);
    } else if (event.key === "Enter" && current) {
      open(current.href);
    } else {
      return;
    }
    event.preventDefault();
  };

  return (
    <Dialog title="Search" onClose={onClose}>
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
        <input
          type="text"
          role="combobox"
          aria-label="Search names, projects and tags"
          aria-expanded={options.length > 0}
          aria-controls="search-results"
          aria-activedescendant={current?.id}
          aria-autocomplete="list"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder="Names, projects, versions, tags"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setHighlighted(null);
          }}
          onKeyDown={handleKeyDown}
          className={`${inputClass} h-10 w-full !pl-9`}
        />
      </div>

      <div className="mt-3 h-[min(22rem,45dvh)] overflow-y-auto">
        <div id="search-results" role="listbox" aria-label="Results">
          {groups.map(
            ({ title, options: inGroup }) =>
              inGroup.length > 0 && (
                <div key={title} role="group" aria-label={title} className="mb-2">
                  <p aria-hidden className="px-2.5 py-1 text-caption font-medium text-ink-2">
                    {title}
                  </p>
                  {inGroup.map(({ id, href, content }) => (
                    <div
                      key={id}
                      id={id}
                      role="option"
                      aria-selected={id === current?.id}
                      onClick={() => open(href)}
                      onPointerMove={() => setHighlighted(id)}
                      className={`flex h-9 cursor-pointer items-center gap-2.5 rounded-control px-2.5 max-wide:h-11 ${id === current?.id ? "bg-selected" : ""}`}
                    >
                      {content}
                    </div>
                  ))}
                </div>
              ),
          )}
        </div>
        <p role="status" className="px-2.5 py-1 text-ink-2">
          {search.isLongEnough &&
            (search.error
              ? `Couldn't search. ${errorMessage(search.error)}`
              : options.length === 0 && !search.isLoading
                ? search.isLookingForSimilar
                  ? "No names match. Looking for similar content"
                  : `Nothing matches "${query}"`
                : search.meaningFailed
                  ? "Search by content is not available right now. These are matches by name."
                  : "")}
        </p>
      </div>
      {query && (
        <button
          type="button"
          onClick={() => open(`/search?q=${encodeURIComponent(query)}`)}
          className="mt-2 flex h-9 w-full items-center justify-between rounded-control px-2.5 text-ink-2 hover:bg-sunken hover:text-ink"
        >
          See all results
          <kbd className="font-sans text-caption text-ink-3 max-wide:hidden">Ctrl Enter</kbd>
        </button>
      )}
    </Dialog>
  );
}
