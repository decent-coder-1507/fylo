import Link from "next/link";
import { FileIcon } from "@/components/files/file-icon";
import { FileName } from "@/components/ui/file-name";
import type { FileSummary } from "@/lib/api";
import { formatBytes, formatDate, formatFullDate } from "@/lib/format";

/** A short list of files from several folders, such as search results. Each row is one link. */
export const FileList = ({ files, label }: { files: FileSummary[]; label: string }) => (
  <ul aria-label={label} className="overflow-hidden rounded-panel border border-line bg-surface">
    {files.map((file) => (
      <li key={file.id} className="border-b border-line last:border-0 hover:bg-sunken">
        <Link
          href={`/files/${file.id}`}
          prefetch={false}
          className="grid h-10 grid-cols-[minmax(0,1fr)] items-center gap-x-6 px-3 -outline-offset-2 max-wide:h-15 wide:grid-cols-[minmax(0,1fr)_12rem_6rem_9rem]"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <FileIcon name={file.name} />
            <span className="min-w-0 flex-1">
              <FileName path={file.path} showDirectory />
              <span className="block truncate text-caption text-ink-2 wide:hidden">
                {`${file.folder?.name ?? "Not in a folder"}, ${formatBytes(file.size)}, ${formatDate(file.createdAt)}`}
              </span>
            </span>
          </span>
          <span className="truncate text-ink-2 max-wide:hidden">{file.folder?.name ?? "Not in a folder"}</span>
          <span className="text-ink-2 tabular-nums max-wide:hidden">{formatBytes(file.size)}</span>
          <span className="truncate text-ink-2 max-wide:hidden" title={formatFullDate(file.createdAt)}>
            {formatDate(file.createdAt)}
          </span>
        </Link>
      </li>
    ))}
  </ul>
);
