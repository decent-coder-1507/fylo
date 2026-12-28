"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, Link2, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Ask } from "@/components/file/ask";
import { FilePreview, MAX_CHECKS } from "@/components/file/preview";
import { Breadcrumbs, folderHref } from "@/components/files/breadcrumbs";
import { FileDialogs, type FileDialog } from "@/components/files/file-dialogs";
import { PageHeader } from "@/components/page-header";
import { describeUse } from "@/components/share/share-dialog";
import { Button, buttonClass, IconButton } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/ui/states";
import { checkFile, getPreview, isNotFound, retryAi, type Entries, type FileDetails, type Preview } from "@/lib/api";
import { downloadFile } from "@/lib/download";
import { errorMessage } from "@/lib/error-message";
import { fileKindLabel } from "@/lib/file-kind";
import { formatBytes, formatDate, formatFullDate, splitPath } from "@/lib/format";
import { useFile, useShareLinks, useStatus, useTelegramProblem } from "@/lib/queries";
import { whyEnded } from "@/lib/share-state";
import { canUseShortcut } from "@/lib/shortcuts";
import { changeOf, useDelete } from "@/lib/trash";

const isWaiting = (status?: string) => status === "PENDING" || status === "PROCESSING";

/** Asks after 2, 4 and 8 seconds, and then every 15, until everything is made. */
const usePreview = (fileId: string, aiEnabled: boolean) => {
  const queryKey = ["preview", fileId];
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey,
    queryFn: () => getPreview(fileId),
    refetchInterval: ({ state }) => {
      const pending = isWaiting(state.data?.status) || (aiEnabled && isWaiting(state.data?.aiProcessing?.status));
      return pending && state.dataUpdateCount < MAX_CHECKS && Math.min(15_000, 1_000 * 2 ** state.dataUpdateCount);
    },
  });
  return { ...query, checks: queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0 };
};

/** The files before and after this one, in the list it was opened from. */
function useNeighbours(file?: FileDetails) {
  const queryClient = useQueryClient();
  if (!file) return {};
  const lists = queryClient.getQueriesData<InfiniteData<Entries>>({ queryKey: ["entries", file.folder?.id ?? "none"] });
  for (const [, list] of lists) {
    const files = list?.pages.flatMap((page) => page.items) ?? [];
    const index = files.findIndex(({ id }) => id === file.id);
    if (index >= 0) return { previous: files[index - 1], next: files[index + 1] };
  }
  return {};
}

export default function FileView({ id }: { id: string }) {
  const router = useRouter();
  const { data: file, error, refetch } = useFile(id);
  const { data: status } = useStatus();
  const aiEnabled = status?.ai.enabled ?? false;
  const preview = usePreview(id, aiEnabled);
  const telegramProblem = useTelegramProblem();
  const { previous, next } = useNeighbours(file);
  const [dialog, setDialog] = useState<FileDialog | null>(null);
  const remove = useDelete();
  const download = useMutation({
    mutationFn: () => downloadFile(id),
    onError: (failure) => toast.error("Couldn't start the download", { description: errorMessage(failure) }),
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.key === "[" ? previous : event.key === "]" ? next : undefined;
      if (target && canUseShortcut(event)) router.replace(`/files/${target.id}`);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [previous, next, router]);

  if (error && (!file || isNotFound(error))) {
    return isNotFound(error) ? (
      <EmptyState title="This file doesn't exist" action={<Link href="/folders" className={buttonClass()}>All folders</Link>}>
        If it was deleted, it may still be in the <Link href="/trash" className="text-accent underline underline-offset-2">trash</Link>.
      </EmptyState>
    ) : (
      <ErrorState title="Couldn't open this file" error={error} onRetry={refetch} />
    );
  }
  if (!file) return <RowsSkeleton label="Loading the file" />;

  const { directory } = splitPath(file.path);
  const folder = file.folder ?? { id: "none", name: "Not in a folder" };

  return (
    <>
      <Breadcrumbs folder={folder} directory={directory} />
      <PageHeader title={file.name}>
        <Button variant="primary" onClick={() => download.mutate()} loading={download.isPending} disabled={!!telegramProblem} title={telegramProblem ?? undefined}>
          <Download aria-hidden className="size-4" />
          Download
        </Button>
        <Button onClick={() => setDialog({ kind: "share", file })}>
          <Link2 aria-hidden className="size-4" />
          Share
        </Button>
        <Menu label="More actions" icon={<MoreHorizontal aria-hidden />}>
          <MenuItem icon={<Pencil aria-hidden />} onSelect={() => setDialog({ kind: "rename", file })}>
            Rename or move
          </MenuItem>
          <MenuItem
            icon={<Trash2 aria-hidden />}
            danger
            onSelect={() => remove.mutate({ ...changeOf([file]), page: `/files/${id}`, parentPage: folderHref(folder.id, directory) })}
          >
            Delete
          </MenuItem>
        </Menu>
        {(previous || next) && (
          <span className="flex">
            <IconButton label="Previous file" disabled={!previous} onClick={() => router.replace(`/files/${previous!.id}`)}>
              <ChevronLeft aria-hidden />
            </IconButton>
            <IconButton label="Next file" disabled={!next} onClick={() => router.replace(`/files/${next!.id}`)}>
              <ChevronRight aria-hidden />
            </IconButton>
          </span>
        )}
      </PageHeader>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[minmax(0,1fr)_21rem]">
        <section aria-label="Preview" className="min-w-0 overflow-hidden rounded-panel border border-line bg-surface">
          {preview.data ? (
            <FilePreview file={file} preview={preview.data} checks={preview.checks} onCheck={() => preview.refetch()} />
          ) : preview.error ? (
            <ErrorState title="Couldn't load the preview" error={preview.error} onRetry={preview.refetch} />
          ) : (
            <p role="status" className="py-24 text-center text-ink-2">
              Loading the preview
            </p>
          )}
        </section>

        <div className="min-w-0">
          <Details file={file} />
          <LinksSection fileId={id} />
          <SummarySection fileId={id} preview={preview.data} aiEnabled={aiEnabled} />
          {aiEnabled && (
            <PanelSection title="Ask about this file">
              <Ask fileId={id} />
            </PanelSection>
          )}
        </div>
      </div>

      <FileDialogs dialog={dialog} onClose={() => setDialog(null)} />
    </>
  );
}

const PanelSection = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="border-b border-line py-4 first:pt-0 last:border-0">
    <h2 className="mb-2 text-heading font-semibold">{title}</h2>
    {children}
  </section>
);

const CHECK_RESULTS = {
  ok: "Complete in Telegram",
  unverified: "In Telegram, but without a checksum to compare it with",
  compressed: "Complete, as a compressed copy from an older version",
  missing: "Missing in Telegram",
  damaged: "Damaged in Telegram",
};

function Details({ file }: { file: FileDetails }) {
  const check = useMutation({ mutationFn: () => checkFile(file.id) });
  const isBad = check.data?.status === "missing" || check.data?.status === "damaged";

  const rows: [string, React.ReactNode][] = [
    ["Kind", fileKindLabel(file.name)],
    ["Size", formatBytes(file.size)],
    ["Added", <span key="date" title={formatFullDate(file.createdAt)}>{formatDate(file.createdAt)}</span>],
    ["Project", file.projectName],
    ["Version", file.projectVersion],
    ["Branch", file.branchName],
    ["Commit", file.commitHash && <Copyable key="commit" value={file.commitHash} label="Copy commit" />],
    ["Environment", file.buildEnv],
    ["Uploaded by", file.uploaderName],
    ["Tags", file.tags.join(", ")],
    ["Checksum", file.checksum && <Copyable key="checksum" value={file.checksum} label="Copy checksum" />],
    [
      "Stored copy",
      <span key="check" className={isBad ? "text-bad" : ""}>
        {check.data ? CHECK_RESULTS[check.data.status] : check.error ? errorMessage(check.error) : ""}
        {isBad && check.data?.detail && `: ${check.data.detail}`}
        {!check.data && (
          <Button variant="quiet" className="-my-1.5 !h-8 !px-2 first:-ml-2" loading={check.isPending} onClick={() => check.mutate()}>
            {check.error ? "Try again" : "Check now"}
          </Button>
        )}
      </span>,
    ],
  ];

  return (
    <PanelSection title="Details">
      <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-y-2">
        {rows.map(
          ([name, value]) =>
            value && (
              <div key={name} className="contents">
                <dt className="text-ink-2">{name}</dt>
                <dd className="min-w-0 wrap-anywhere">{value}</dd>
              </div>
            ),
        )}
      </dl>
    </PanelSection>
  );
}

const SHOWN_CHARACTERS = 12;
const Copyable = ({ value, label }: { value: string; label: string }) => (
  <span className="-my-2 flex items-center">
    <code className="font-mono text-caption" title={value}>
      {value.slice(0, SHOWN_CHARACTERS)}
    </code>
    <CopyButton text={value} label={label} />
  </span>
);

function LinksSection({ fileId }: { fileId: string }) {
  const { data: links, error } = useShareLinks(fileId);
  const live = links?.filter((link) => !whyEnded(link)) ?? [];
  if (!error && live.length === 0) return null;
  return (
    <PanelSection title="Share links">
      {error ? (
        <p className="text-bad">{`Couldn't check for links to this file. ${errorMessage(error)}`}</p>
      ) : (
        <p>
          {live.length === 1 ? `One link works, ${describeUse(live[0])}. ` : `${live.length} links work. `}
          <Link href="/shares" className="text-accent underline underline-offset-2 hover:text-accent-hover">
            Show share links
          </Link>
        </p>
      )}
    </PanelSection>
  );
}

function SummarySection({ fileId, preview, aiEnabled }: { fileId: string; preview?: Preview; aiEnabled: boolean }) {
  const queryClient = useQueryClient();
  const retry = useMutation({
    mutationFn: () => retryAi(fileId),
    onSuccess: () => queryClient.resetQueries({ queryKey: ["preview", fileId] }),
  });
  const ai = preview?.aiProcessing;
  // Without AI there is nothing to say here. A summary from when it was on is still worth showing.
  if (!ai || (!aiEnabled && !ai.summary)) return null;

  const facts = [ai.result?.category, ai.result?.programmingLanguage].filter((fact) => fact && fact !== "None");
  return (
    <PanelSection title="Summary">
      {ai.summary ? (
        <>
          <p className="wrap-anywhere text-pretty">{ai.summary}</p>
          {facts.length > 0 && <p className="mt-2 text-ink-2">{facts.join(", ")}</p>}
          {ai.suggestedTags.length > 0 && <p className="mt-1 text-ink-2">{ai.suggestedTags.join(", ")}</p>}
        </>
      ) : isWaiting(ai.status) ? (
        <p className="text-ink-2">Writing a summary</p>
      ) : ai.status === "FAILED" ? (
        <>
          <p className="wrap-anywhere text-ink-2">{`Couldn't write a summary. ${retry.error ? errorMessage(retry.error) : (ai.error ?? "")}`}</p>
          <Button className="mt-3" onClick={() => retry.mutate()} loading={retry.isPending}>
            Try again
          </Button>
        </>
      ) : (
        <p className="text-ink-2">This file has no text to summarize.</p>
      )}
    </PanelSection>
  );
}
