"use client";

import Link from "next/link";
import { useState } from "react";
import { Folder, RotateCcw, Trash2 } from "lucide-react";
import { FileIcon } from "@/components/files/file-icon";
import { PageHeader } from "@/components/page-header";
import { DeleteForGoodDialog } from "@/components/trash/delete-for-good-dialog";
import { Button, buttonClass } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FileName } from "@/components/ui/file-name";
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/ui/states";
import { count, formatBytes, formatDate, formatFullDate } from "@/lib/format";
import { useTrash } from "@/lib/queries";
import { changeOf, useRestore } from "@/lib/trash";

const DAY_MS = 24 * 60 * 60_000;

export default function TrashPage() {
  const { data, error, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useTrash();
  const restore = useRestore();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<"selected" | "all" | null>(null);

  if (error && !data) return <ErrorState title="Couldn't load the trash" error={error} onRetry={refetch} />;
  if (!data) {
    return (
      <>
        <PageHeader title="Trash" />
        <RowsSkeleton label="Loading the trash" />
      </>
    );
  }

  const { days, folders } = data.pages[0];
  const files = data.pages.flatMap((page) => page.files);
  const items = [
    ...folders.map((folder) => ({ ...folder, kind: "folder" as const, from: "", size: folder.bytes })),
    ...files.map((file) => ({ ...file, kind: "file" as const, from: file.folder?.name ?? "Not in a folder" })),
  ];
  if (items.length === 0) {
    return (
      <>
        <PageHeader title="Trash" />
        <EmptyState title="The trash is empty" action={<Link href="/folders" className={buttonClass()}>All folders</Link>}>
          {`What you delete is kept here for ${count(days, "day")}, so you can restore it.`}
        </EmptyState>
      </>
    );
  }

  // What is no longer in the list is no longer selected either
  const selection = changeOf(files.filter(({ id }) => selected.has(id)), folders.filter(({ id }) => selected.has(id)));
  const amount = selection.files.length + selection.folders.length;
  const allSelected = amount === items.length;

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  };

  return (
    <>
      <PageHeader title="Trash">
        <Button onClick={() => setDialog("all")}>
          <Trash2 aria-hidden className="size-4" />
          Empty trash
        </Button>
      </PageHeader>

      <div className="mb-3 flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2">
        {amount > 0 ? (
          <>
            <p role="status" className="mr-auto font-medium">
              {`${count(amount, "item")} selected`}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button loading={restore.isPending} onClick={() => restore.mutate(selection)}>
                {!restore.isPending && <RotateCcw aria-hidden className="size-4" />}
                Restore
              </Button>
              <Button onClick={() => setDialog("selected")}>
                <Trash2 aria-hidden className="size-4" />
                Delete for good
              </Button>
              <Button variant="quiet" onClick={() => setSelected(new Set())}>
                Clear
              </Button>
            </div>
          </>
        ) : (
          <p className="text-ink-2 text-pretty">
            {`Kept for ${count(days, "day")}, and then deleted for good. Share links work again after a restore.`}
          </p>
        )}
      </div>

      <div className="overflow-hidden rounded-panel border border-line bg-surface">
        <table className="w-full table-fixed">
          <thead>
            <tr className="border-b border-line text-left text-caption text-ink-2 [&>th]:h-9 [&>th]:font-medium">
              <th className="w-11">
                <Checkbox
                  label={hasNextPage ? "Select everything loaded so far" : "Select everything"}
                  checked={allSelected}
                  indeterminate={amount > 0 && !allSelected}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(items.map(({ id }) => id)))}
                />
              </th>
              <th>Name</th>
              <th className="hidden w-44 wide:table-cell">From</th>
              <th className="hidden w-24 wide:table-cell">Size</th>
              <th className="hidden w-32 wide:table-cell">Deleted</th>
              <th className="hidden w-32 wide:table-cell">Kept until</th>
              <th className="w-24">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const keptUntil = new Date(new Date(item.deletedAt).getTime() + days * DAY_MS);
              return (
                <tr
                  key={item.id}
                  className={`h-10 border-b border-line last:border-0 max-wide:h-15 ${selected.has(item.id) ? "bg-selected" : "hover:bg-sunken"}`}
                >
                  <td>
                    <Checkbox label={`Select ${item.name}`} checked={selected.has(item.id)} onChange={() => toggle(item.id)} />
                  </td>
                  <td className="wide:pr-4">
                    <span className="flex min-w-0 items-center gap-2.5">
                      {item.kind === "folder" ? <Folder aria-hidden className="size-4.5 shrink-0 text-ink-3" /> : <FileIcon name={item.name} />}
                      <span className="min-w-0 flex-1">
                        {item.kind === "folder" ? (
                          <span className="block truncate" title={item.name}>
                            <span className="font-medium">{item.name}</span>
                            <span className="ml-2 text-ink-2">{count(item.fileCount, "file")}</span>
                          </span>
                        ) : (
                          <FileName path={item.path} showDirectory />
                        )}
                        <span className="block truncate text-caption text-ink-2 wide:hidden">
                          {[`Until ${formatDate(keptUntil)}`, formatBytes(item.size), item.from].filter(Boolean).join(", ")}
                        </span>
                      </span>
                    </span>
                  </td>
                  <td className="hidden truncate pr-4 text-ink-2 wide:table-cell">{item.from}</td>
                  <td className="hidden text-ink-2 tabular-nums wide:table-cell">{formatBytes(item.size)}</td>
                  <td className="hidden text-ink-2 wide:table-cell" title={formatFullDate(item.deletedAt)}>
                    {formatDate(item.deletedAt)}
                  </td>
                  <td className="hidden text-ink-2 wide:table-cell" title={formatFullDate(keptUntil)}>
                    {formatDate(keptUntil)}
                  </td>
                  <td className="pr-2 text-right">
                    <Button
                      variant="quiet"
                      className="!px-2.5"
                      aria-label={`Restore ${item.name}`}
                      disabled={restore.isPending}
                      onClick={() => restore.mutate(item.kind === "folder" ? changeOf([], [item]) : changeOf([item]))}
                    >
                      Restore
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {hasNextPage && (
        <div className="mt-4 text-center">
          <Button loading={isFetchingNextPage} onClick={() => fetchNextPage()}>
            Show more
          </Button>
        </div>
      )}

      {dialog && <DeleteForGoodDialog selection={dialog === "selected" ? selection : undefined} onClose={() => setDialog(null)} />}
    </>
  );
}
