"use client";

import Link from "next/link";
import { useState } from "react";
import { Folder, FolderOpen, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { FolderNameDialog } from "@/components/files/folder-dialogs";
import { PageHeader } from "@/components/page-header";
import { Button, buttonClass } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/ui/states";
import type { FolderSummary } from "@/lib/api";
import { formatDate, formatFullDate } from "@/lib/format";
import { useFolders, useOverview } from "@/lib/queries";
import { changeOf, useDelete } from "@/lib/trash";

export default function FoldersPage() {
  const { data: folders, error, refetch } = useFolders();
  const { data: overview } = useOverview();
  const [dialog, setDialog] = useState<{ kind: "new" } | { kind: "rename"; folder: FolderSummary } | null>(null);
  const remove = useDelete();
  const close = () => setDialog(null);

  const newFolder = (
    <Button variant={folders?.length === 0 ? "primary" : "secondary"} onClick={() => setDialog({ kind: "new" })}>
      New folder
    </Button>
  );

  const inFolders = folders?.reduce((sum, folder) => sum + folder._count.files, 0) ?? 0;
  const withoutFolder = Math.max(0, (overview?.totals?.files ?? 0) - inFolders);

  return (
    <>
      <PageHeader title="Files">
        {/* The bar at the bottom of a phone has no room for it */}
        <Link href="/trash" className={`${buttonClass("quiet")} wide:hidden`}>
          Trash
        </Link>
        {folders && folders.length > 0 && newFolder}
      </PageHeader>

      {error && !folders ? (
        <ErrorState title="Couldn't load your folders" error={error} onRetry={refetch} />
      ) : !folders ? (
        <RowsSkeleton label="Loading folders" />
      ) : folders.length === 0 && withoutFolder === 0 ? (
        <EmptyState title="No folders yet" action={newFolder}>
          A folder is a private channel in your Telegram account. Only you can see it.
        </EmptyState>
      ) : (
        <div className="overflow-hidden rounded-panel border border-line bg-surface">
          <table className="w-full table-fixed">
            <thead>
              <tr className="border-b border-line text-left text-caption text-ink-2 [&>th]:h-9 [&>th]:font-medium">
                <th className="pl-4">Name</th>
                <th className="w-28 pr-3 text-right">Files</th>
                <th className="hidden w-40 pl-6 wide:table-cell">Created</th>
                <th className="w-13">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {folders.map((folder) => (
                <tr key={folder.id} className="border-b border-line last:border-0 hover:bg-sunken">
                  <td>
                    <Link href={`/folders/${folder.id}`} className="flex h-10 items-center gap-2.5 pl-4 font-medium max-wide:h-15">
                      <Folder aria-hidden className="size-4.5 shrink-0 text-ink-3" />
                      <span className="truncate" title={folder.name}>
                        {folder.name}
                      </span>
                    </Link>
                  </td>
                  <td className="pr-3 text-right text-ink-2 tabular-nums">{folder._count.files.toLocaleString()}</td>
                  <td className="hidden pl-6 text-ink-2 wide:table-cell" title={formatFullDate(folder.createdAt)}>
                    {formatDate(folder.createdAt)}
                  </td>
                  <td className="pr-2">
                    <Menu label={`Actions for ${folder.name}`} icon={<MoreHorizontal aria-hidden />}>
                      <MenuItem icon={<FolderOpen aria-hidden />} href={`/folders/${folder.id}`}>
                        Open
                      </MenuItem>
                      <MenuItem icon={<Pencil aria-hidden />} onSelect={() => setDialog({ kind: "rename", folder })}>
                        Rename
                      </MenuItem>
                      <MenuItem icon={<Trash2 aria-hidden />} danger onSelect={() => remove.mutate(changeOf([], [folder]))}>
                        Delete folder
                      </MenuItem>
                    </Menu>
                  </td>
                </tr>
              ))}
              {withoutFolder > 0 && (
                <tr className="hover:bg-sunken">
                  <td>
                    <Link href="/folders/none" className="flex h-10 items-center gap-2.5 pl-4 text-ink-2 max-wide:h-15">
                      <Folder aria-hidden className="size-4.5 shrink-0 text-ink-3" />
                      <span className="truncate">Not in a folder</span>
                    </Link>
                  </td>
                  <td className="pr-3 text-right text-ink-2 tabular-nums">{withoutFolder.toLocaleString()}</td>
                  <td className="hidden wide:table-cell" />
                  <td />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {dialog?.kind === "new" && <FolderNameDialog onClose={close} />}
      {dialog?.kind === "rename" && <FolderNameDialog folder={dialog.folder} onClose={close} />}
    </>
  );
}
