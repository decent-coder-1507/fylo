"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";
import { Download, MoreHorizontal, Pencil, Search, Trash2, Upload, X } from "lucide-react";
import { useDropzone, type FileWithPath } from "react-dropzone";
import { toast } from "sonner";
import { Breadcrumbs, folderHref } from "@/components/files/breadcrumbs";
import { FileDialogs, type FileDialog } from "@/components/files/file-dialogs";
import { FileTable } from "@/components/files/file-table";
import { FolderNameDialog } from "@/components/files/folder-dialogs";
import { PageHeader } from "@/components/page-header";
import { Button, buttonClass } from "@/components/ui/button";
import { CopyLine } from "@/components/ui/copy-button";
import { inputClass } from "@/components/ui/field";
import { Menu, MenuItem } from "@/components/ui/menu";
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/ui/states";
import { isNotFound, type FileSummary, type SortDirection, type SortKey } from "@/lib/api";
import { downloadFile } from "@/lib/download";
import { errorMessage } from "@/lib/error-message";
import { count, formatBytes } from "@/lib/format";
import { useEntries, useFolder, useStatus, useTelegramProblem } from "@/lib/queries";
import { runLimited } from "@/lib/run-limited";
import { changeOf, useDelete } from "@/lib/trash";
import { uploadQueue } from "@/lib/uploads";
import { useDelayed } from "@/lib/use-delayed";

const NO_FOLDER = "none";
const DEFAULT_MAX_BYTES = 2 ** 31 - 1;
/** Browsers ask before a page may start many downloads, and nobody wants to confirm fifty. */
const MAX_DOWNLOADS = 10;
const FILTER_DELAY_MS = 200;

export default function FolderView({ id }: { id: string }) {
  const path = useSearchParams().get("path") ?? "";
  // A new level starts fresh: no filter, nothing selected, the first row active
  return <Level key={`${id}/${path}`} id={id} path={path} />;
}

function Level({ id, path }: { id: string; path: string }) {
  const { data: folder, error: folderError, refetch } = useFolder(id);
  const { data: status } = useStatus();
  const telegramProblem = useTelegramProblem();

  const [sort, setSort] = useState<{ key: SortKey; direction: SortDirection }>({ key: "name", direction: "asc" });
  const [filter, setFilter] = useState("");
  const appliedFilter = useDelayed(filter.trim(), FILTER_DELAY_MS);
  const [selected, setSelected] = useState<Map<string, FileSummary>>(new Map());
  const [dialog, setDialog] = useState<FileDialog | null>(null);
  const [isRenaming, setIsRenaming] = useState(false);
  const remove = useDelete();

  const entries = useEntries(id, { path, sort: sort.key, dir: sort.direction, q: appliedFilter });
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = entries;
  const first = entries.data?.pages[0];
  const files = entries.data?.pages.flatMap((page) => page.items) ?? [];
  const folders = first?.folders ?? [];

  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  const segments = path.split("/").filter(Boolean);
  const title = segments.at(-1) ?? folder?.name ?? "Folder";
  const place = [folder?.name, ...segments].join(" / ");
  const parentPath = segments.slice(0, -1).join("/");
  const parentHref = segments.length ? folderHref(id, parentPath && `${parentPath}/`) : "/folders";

  const upload = (chosen: FileWithPath[]) => {
    uploadQueue.add(
      // A dropped directory gives paths such as "./dist/app.js"
      chosen.map((file) => ({ file, path: path + (file.path ?? file.name).replace(/^\.?\//, "") })),
      { id: id === NO_FOLDER ? null : id, name: place },
      status?.limits.maxFileBytes ?? DEFAULT_MAX_BYTES,
    );
  };
  const dropzone = useDropzone({ onDrop: upload, noClick: true, noKeyboard: true, disabled: !!telegramProblem || !folder });

  const handleDownload = async (chosen: FileSummary[]) => {
    if (telegramProblem) return void toast.error(`${telegramProblem}. Then you can download files.`);
    if (chosen.length > MAX_DOWNLOADS) {
      toast(`The browser can download ${MAX_DOWNLOADS} files at once`, {
        description: id === NO_FOLDER ? "Select fewer files." : `For more, run: fylo restore ./files --folder ${id}`,
        duration: 12_000,
      });
      return;
    }
    await runLimited(chosen, 1, (file) =>
      downloadFile(file.id).catch((error) => toast.error(`Couldn't download ${file.name}`, { description: errorMessage(error) })),
    );
  };

  const handleDelete = (chosen: FileSummary[]) =>
    remove.mutate(changeOf(chosen), {
      onSuccess: () => setSelected((old) => new Map([...old].filter(([fileId]) => !chosen.some((file) => file.id === fileId)))),
    });

  if (folderError && (!folder || isNotFound(folderError))) {
    return isNotFound(folderError) ? (
      <EmptyState title="This folder doesn't exist" action={<Link href="/folders" className={buttonClass()}>All folders</Link>}>
        If it was deleted, it may still be in the <Link href="/trash" className="text-accent underline underline-offset-2">trash</Link>.
      </EmptyState>
    ) : (
      <ErrorState title="Couldn't open this folder" error={folderError} onRetry={refetch} />
    );
  }

  const uploadButton = (
    <Button variant="primary" data-upload onClick={dropzone.open} disabled={!!telegramProblem || !folder} title={telegramProblem ?? undefined}>
      <Upload aria-hidden className="size-4" />
      Upload
    </Button>
  );
  const isEmpty = first && !appliedFilter && files.length === 0 && folders.length === 0;

  return (
    <div {...dropzone.getRootProps()} className="min-h-[calc(100dvh-8rem)]">
      <input {...dropzone.getInputProps({ "aria-label": "Files to upload" })} />
      {dropzone.isDragActive && (
        <div className="pointer-events-none fixed inset-0 z-30 flex items-end justify-center border-2 border-accent pb-24 wide:left-60 wide:pb-8">
          <p className="rounded-control bg-accent px-4 py-2.5 font-medium text-on-accent">{`Upload to ${place}`}</p>
        </div>
      )}

      <Breadcrumbs folder={segments.length ? { id, name: folder?.name ?? "Folder" } : undefined} directory={segments.slice(0, -1).join("/")} />
      <PageHeader title={title}>
        {!isEmpty && uploadButton}
        {id !== NO_FOLDER && folder && !segments.length && (
          <Menu label="Folder actions" icon={<MoreHorizontal aria-hidden />}>
            <MenuItem icon={<Pencil aria-hidden />} onSelect={() => setIsRenaming(true)}>
              Rename folder
            </MenuItem>
            <MenuItem
              icon={<Trash2 aria-hidden />}
              danger
              onSelect={() => remove.mutate({ ...changeOf([], [folder]), page: `/folders/${id}`, parentPage: "/folders" })}
            >
              Delete folder
            </MenuItem>
          </Menu>
        )}
      </PageHeader>

      {isEmpty ? (
        <EmptyState title="Nothing here yet" action={uploadButton}>
          {id === NO_FOLDER ? (
            <p>Drop files or whole folders anywhere on this page.</p>
          ) : (
            <>
              <p>Drop files or whole folders anywhere on this page, or send a build from the command line:</p>
              <div className="mt-3">
                <CopyLine text={`fylo sync ./dist --folder ${id}`} label="Copy command" />
              </div>
            </>
          )}
        </EmptyState>
      ) : (
        <>
          <div className="mb-3 flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2">
            {selected.size > 0 ? (
              <>
                <p role="status" className="mr-auto font-medium">
                  {`${count(selected.size, "file")} selected, ${formatBytes([...selected.values()].reduce((sum, { size }) => sum + (size ?? 0), 0))}`}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => handleDownload([...selected.values()])}>
                    <Download aria-hidden className="size-4" />
                    Download
                  </Button>
                  <Button onClick={() => handleDelete([...selected.values()])} loading={remove.isPending}>
                    {!remove.isPending && <Trash2 aria-hidden className="size-4" />}
                    Delete
                  </Button>
                  <Button variant="quiet" onClick={() => setSelected(new Map())}>
                    Clear
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="relative w-full max-w-xs">
                  <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
                  <input
                    type="text"
                    role="searchbox"
                    aria-label={`Filter names in ${place}`}
                    placeholder="Filter names"
                    value={filter}
                    onChange={(event) => setFilter(event.target.value)}
                    onKeyDown={(event) => event.key === "Escape" && setFilter("")}
                    className={`${inputClass} w-full !pr-10 !pl-9`}
                  />
                  {filter && (
                    <button
                      type="button"
                      aria-label="Clear filter"
                      onClick={() => setFilter("")}
                      className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-ink-2 hover:text-ink"
                    >
                      <X aria-hidden className="size-4" />
                    </button>
                  )}
                </div>
                {first && (
                  <p role="status" className="text-ink-2">
                    {`${count(first.total, "file")}${appliedFilter ? (first.total === 1 ? " matches" : " match") : ""}, ${formatBytes(first.totalBytes)}`}
                  </p>
                )}
              </>
            )}
          </div>

          {entries.error && !entries.data ? (
            <ErrorState title="Couldn't load the files" error={entries.error} onRetry={entries.refetch} />
          ) : !first ? (
            <RowsSkeleton label="Loading files" />
          ) : files.length + folders.length === 0 ? (
            <EmptyState
              title={`No file name here contains "${appliedFilter}"`}
              action={
                <>
                  <Button onClick={() => setFilter("")}>Clear filter</Button>
                  <Link href={`/search?q=${encodeURIComponent(appliedFilter)}`} className={buttonClass()}>
                    Search everywhere
                  </Link>
                </>
              }
            />
          ) : (
            <FileTable
              label={`Files in ${place}`}
              folders={folders}
              files={files}
              folderHref={(folderPath) => folderHref(id, folderPath)}
              parentHref={parentHref}
              showDirectories={!!appliedFilter}
              isPartial={hasNextPage}
              onEndVisible={loadMore}
              sort={sort}
              onSort={(key) =>
                setSort((old) => ({
                  key,
                  // Largest and newest first is what people look for
                  direction: old.key === key ? (old.direction === "asc" ? "desc" : "asc") : key === "name" ? "asc" : "desc",
                }))
              }
              selected={selected}
              onSelect={setSelected}
              onAction={setDialog}
              onDownload={handleDownload}
              onDelete={handleDelete}
            />
          )}
          {isFetchingNextPage && (
            <p role="status" className="py-3 text-center text-ink-2">
              Loading more files
            </p>
          )}
          {isFetchNextPageError && (
            <div role="alert" className="flex flex-wrap items-center justify-center gap-3 py-3">
              <p>{`Couldn't load more. ${errorMessage(entries.error)}`}</p>
              <Button onClick={() => fetchNextPage()}>Try again</Button>
            </div>
          )}
        </>
      )}

      <FileDialogs dialog={dialog} onClose={() => setDialog(null)} />
      {isRenaming && folder && <FolderNameDialog folder={folder} onClose={() => setIsRenaming(false)} />}
    </div>
  );
}
