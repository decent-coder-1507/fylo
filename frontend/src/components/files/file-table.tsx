"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Download, ExternalLink, Folder, Link2, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import type { FileDialog } from "@/components/files/file-dialogs";
import { FileIcon } from "@/components/files/file-icon";
import { FileName } from "@/components/ui/file-name";
import { Menu, MenuItem } from "@/components/ui/menu";
import type { FileSummary, SortDirection, SortKey, Subfolder } from "@/lib/api";
import { count, formatBytes, formatDate, formatFullDate } from "@/lib/format";
import { useIsPhone, useVisibleRows } from "@/lib/use-visible-rows";

const ROW_HEIGHT = 40;
const PHONE_ROW_HEIGHT = 60;
const HEADER_HEIGHT = 36;
/** Room for the navigation at the bottom of a phone */
const BOTTOM_ROOM = 72;

const COLUMNS =
  "grid grid-cols-[2.75rem_minmax(0,1fr)_2.75rem] wide:grid-cols-[2.75rem_minmax(0,1fr)_6rem_8rem_9rem_2.75rem] items-center";

type Row = { kind: "folder"; folder: Subfolder; href: string } | { kind: "file"; file: FileSummary; href: string };

interface FileTableProps {
  label: string;
  folders: Subfolder[];
  files: FileSummary[];
  folderHref: (path: string) => string;
  /** Where Backspace leads: one level up */
  parentHref: string;
  /** Shows the folder of every file, for results from several levels */
  showDirectories: boolean;
  /** True when there are more rows than the ones given */
  isPartial: boolean;
  /** Called when the end of the list comes into view */
  onEndVisible: () => void;
  sort: { key: SortKey; direction: SortDirection };
  onSort: (key: SortKey) => void;
  selected: Map<string, FileSummary>;
  onSelect: (selected: Map<string, FileSummary>) => void;
  onAction: (dialog: FileDialog) => void;
  onDownload: (files: FileSummary[]) => void;
}

/**
 * Folders and files of one level. Only the rows on screen exist in the page, so a folder can hold thousands.
 * The list is one Tab stop, and arrow keys move between its rows.
 */
export function FileTable(props: FileTableProps) {
  const { label, folders, files, folderHref, parentHref, showDirectories, isPartial, onEndVisible, sort, onSort, selected, onSelect, onAction, onDownload } = props;
  const router = useRouter();
  const body = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const anchor = useRef(0);
  const shouldFocus = useRef(false);

  const rows: Row[] = [
    ...folders.map((folder): Row => ({ kind: "folder", folder, href: folderHref(folder.path) })),
    ...files.map((file): Row => ({ kind: "file", file, href: `/files/${file.id}` })),
  ];
  const rowHeight = useIsPhone() ? PHONE_ROW_HEIGHT : ROW_HEIGHT;
  const { start, end } = useVisibleRows(body, rows.length, rowHeight);
  // After files were deleted, the same position is the next file
  const active = Math.min(activeIndex, rows.length - 1);

  useEffect(() => {
    if (end >= rows.length - 20) onEndVisible();
  }, [end, rows.length, onEndVisible]);

  useEffect(() => {
    if (!shouldFocus.current) return;
    shouldFocus.current = false;
    body.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.focus({ preventScroll: true });
  }, [active]);

  const moveTo = (index: number) => {
    const top = body.current!.getBoundingClientRect().top + index * rowHeight;
    const bottom = window.innerHeight - BOTTOM_ROOM;
    if (top < HEADER_HEIGHT) window.scrollBy(0, top - HEADER_HEIGHT);
    else if (top + rowHeight > bottom) window.scrollBy(0, top + rowHeight - bottom);
    shouldFocus.current = index !== active;
    setActiveIndex(index);
  };

  const toggle = (file: FileSummary) => {
    const next = new Map(selected);
    if (!next.delete(file.id)) next.set(file.id, file);
    onSelect(next);
  };

  const selectRange = (to: number) => {
    const [first, last] = [anchor.current, to].sort((a, b) => a - b);
    const inRange = rows.slice(first, last + 1).flatMap((row) => (row.kind === "file" ? [row.file] : []));
    onSelect(new Map(inRange.map((file) => [file.id, file])));
  };

  const handleClick = (event: React.MouseEvent, index: number) => {
    const row = rows[index];
    setActiveIndex(index);
    if ((event.target as Element).closest("a, button, input, label")) return;
    if (event.shiftKey) return selectRange(index);
    anchor.current = index;
    if (row.kind !== "file") return;
    if (event.ctrlKey || event.metaKey) toggle(row.file);
    else onSelect(new Map([[row.file.id, row.file]]));
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const row = rows[active];
    if (!row) return;
    const lastRow = rows.length - 1;
    const page = Math.max(1, Math.floor(window.innerHeight / rowHeight) - 3);
    const target = {
      ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: lastRow, PageDown: active + page, PageUp: active - page,
    }[event.key];

    if (target !== undefined) {
      const index = Math.max(0, Math.min(lastRow, target));
      if (event.shiftKey) selectRange(index);
      else anchor.current = index;
      moveTo(index);
    } else if (event.key === "a" && (event.ctrlKey || event.metaKey)) {
      onSelect(new Map(files.map((file) => [file.id, file])));
    } else if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    } else if (event.key === "Backspace") {
      router.push(parentHref);
    } else if (event.key === "Enter" && event.target === event.currentTarget.querySelector(`[data-index="${active}"]`)) {
      router.push(row.href);
    } else if (event.key === "Escape" && selected.size) {
      onSelect(new Map());
    } else if (row.kind === "file" && event.key === " " && (event.target as Element).role === "row") {
      anchor.current = active;
      toggle(row.file);
    } else if (row.kind === "file" && event.key === "F2") {
      onAction({ kind: "rename", file: row.file });
    } else if (row.kind === "file" && event.key === "Delete") {
      onAction({ kind: "delete", files: selected.has(row.file.id) ? [...selected.values()] : [row.file] });
    } else {
      return;
    }
    event.preventDefault();
  };

  const allSelected = files.length > 0 && files.every((file) => selected.has(file.id));
  const visible = Array.from({ length: end - start }, (_, offset) => start + offset);
  // The active row keeps the focus, so it stays in the page when it is scrolled out of view
  if (active >= 0 && (active < start || active >= end)) visible.push(active);

  const heading = (key: SortKey, name: string, className = "") => (
    <div role="columnheader" aria-sort={sort.key === key ? (sort.direction === "asc" ? "ascending" : "descending") : "none"} className={className}>
      <button
        type="button"
        onClick={() => onSort(key)}
        className="inline-flex h-9 items-center gap-1 rounded-control font-medium hover:text-ink pointer-coarse:h-11"
      >
        {name}
        {sort.key === key && (sort.direction === "asc" ? <ArrowUp aria-hidden className="size-3.5" /> : <ArrowDown aria-hidden className="size-3.5" />)}
      </button>
    </div>
  );

  return (
    <div
      role="grid"
      aria-label={label}
      aria-rowcount={isPartial ? -1 : rows.length + 1}
      aria-multiselectable
      onKeyDown={handleKeyDown}
      className="rounded-panel border border-line bg-surface"
    >
      <div role="row" aria-rowindex={1} className={`${COLUMNS} sticky top-0 z-1 rounded-t-panel border-b border-line bg-surface text-caption text-ink-2`}>
        <div role="columnheader" className="flex">
          <Checkbox
            label={isPartial ? "Select all files loaded so far" : "Select all files"}
            checked={allSelected}
            indeterminate={!allSelected && selected.size > 0}
            disabled={files.length === 0}
            onChange={() => onSelect(allSelected ? new Map() : new Map(files.map((file) => [file.id, file])))}
          />
        </div>
        {heading("name", "Name")}
        {heading("size", "Size", "max-wide:hidden")}
        <div role="columnheader" className="font-medium max-wide:hidden">
          Version
        </div>
        {heading("date", "Added", "max-wide:hidden")}
        <div role="columnheader">
          <span className="sr-only">Actions</span>
        </div>
      </div>

      <div ref={body} role="rowgroup" className="relative" style={{ height: rows.length * rowHeight }}>
        {visible.map((index) => {
          const row = rows[index];
          const isActive = index === active;
          const tabIndex = isActive ? 0 : -1;
          const isSelected = row.kind === "file" && selected.has(row.file.id);
          return (
            <div
              key={row.kind === "file" ? row.file.id : row.folder.path}
              role="row"
              data-index={index}
              aria-rowindex={index + 2}
              aria-selected={row.kind === "file" ? isSelected : undefined}
              tabIndex={tabIndex}
              onClick={(event) => handleClick(event, index)}
              onFocus={() => setActiveIndex(index)}
              style={{ transform: `translateY(${index * rowHeight}px)`, height: rowHeight }}
              className={`${COLUMNS} absolute inset-x-0 top-0 border-b border-line ${index === rows.length - 1 ? "rounded-b-panel !border-transparent" : ""} ${isSelected ? "bg-selected" : "hover:bg-sunken"}`}
            >
              {row.kind === "folder" ? (
                <FolderCells folder={row.folder} href={row.href} tabIndex={tabIndex} />
              ) : (
                <>
                  <div role="gridcell" className="flex">
                    <Checkbox label={`Select ${row.file.name}`} checked={isSelected} tabIndex={tabIndex} onChange={() => toggle(row.file)} />
                  </div>
                  <div role="gridcell" className="min-w-0 wide:pr-4">
                    <Link href={row.href} prefetch={false} tabIndex={tabIndex} className="flex min-w-0 items-center gap-2.5 rounded-control max-wide:h-15">
                      <FileIcon name={row.file.name} />
                      <span className="min-w-0 flex-1">
                        <FileName path={row.file.path} showDirectory={showDirectories} />
                        <span className="block truncate text-caption text-ink-2 wide:hidden">
                          {`${formatBytes(row.file.size)}, ${formatDate(row.file.createdAt)}`}
                        </span>
                      </span>
                    </Link>
                  </div>
                  <div role="gridcell" className="text-ink-2 tabular-nums max-wide:hidden">
                    {formatBytes(row.file.size)}
                  </div>
                  <div role="gridcell" className="truncate pr-3 text-ink-2 max-wide:hidden" title={row.file.projectVersion ?? undefined}>
                    {row.file.projectVersion}
                  </div>
                  <div role="gridcell" className="truncate text-ink-2 max-wide:hidden" title={formatFullDate(row.file.createdAt)}>
                    {formatDate(row.file.createdAt)}
                  </div>
                  <div role="gridcell" className="flex justify-center">
                    <Menu label={`Actions for ${row.file.name}`} icon={<MoreHorizontal aria-hidden />} tabIndex={tabIndex}>
                      <MenuItem icon={<ExternalLink aria-hidden />} href={row.href}>
                        Open
                      </MenuItem>
                      <MenuItem icon={<Download aria-hidden />} onSelect={() => onDownload([row.file])}>
                        Download
                      </MenuItem>
                      <MenuItem icon={<Link2 aria-hidden />} onSelect={() => onAction({ kind: "share", file: row.file })}>
                        Share
                      </MenuItem>
                      <MenuItem icon={<Pencil aria-hidden />} onSelect={() => onAction({ kind: "rename", file: row.file })}>
                        Rename or move
                      </MenuItem>
                      <MenuItem icon={<Trash2 aria-hidden />} danger onSelect={() => onAction({ kind: "delete", files: [row.file] })}>
                        Delete
                      </MenuItem>
                    </Menu>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const FolderCells = ({ folder, href, tabIndex }: { folder: Subfolder; href: string; tabIndex: number }) => (
  <>
    <div role="gridcell" />
    <div role="gridcell" className="min-w-0 wide:pr-4">
      <Link href={href} prefetch={false} tabIndex={tabIndex} className="flex min-w-0 items-center gap-2.5 rounded-control max-wide:h-15">
        <Folder aria-hidden className="size-4.5 shrink-0 fill-sunken text-ink-3" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium" title={folder.name}>
            {folder.name}
          </span>
          <span className="block truncate text-caption text-ink-2 wide:hidden">{count(folder.fileCount, "file")}</span>
        </span>
      </Link>
    </div>
    <div role="gridcell" className="text-ink-2 tabular-nums max-wide:hidden">
      {formatBytes(folder.bytes)}
    </div>
    <div role="gridcell" className="text-ink-2 max-wide:hidden">
      {count(folder.fileCount, "file")}
    </div>
    <div role="gridcell" className="truncate text-ink-2 max-wide:hidden" title={formatFullDate(folder.changedAt)}>
      {formatDate(folder.changedAt)}
    </div>
    <div role="gridcell" />
  </>
);

interface CheckboxProps extends Omit<React.ComponentProps<"input">, "type"> {
  label: string;
  indeterminate?: boolean;
}

/** The label around it makes the whole cell clickable, which is large enough for a finger. */
function Checkbox({ label, indeterminate = false, ...props }: CheckboxProps) {
  return (
    <label className="flex size-10 cursor-pointer items-center justify-center max-wide:size-11">
      <input
        type="checkbox"
        aria-label={label}
        {...props}
        ref={(input) => {
          if (input) input.indeterminate = indeterminate;
        }}
        className="size-4 cursor-pointer accent-accent"
      />
    </label>
  );
}
