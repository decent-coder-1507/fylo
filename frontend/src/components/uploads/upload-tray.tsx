"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, ChevronDown, ChevronUp, Pause, Play, X } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { FileName } from "@/components/ui/file-name";
import { count, formatBytes } from "@/lib/format";
import { refreshLists } from "@/lib/queries";
import { isActive, PART_BYTES, type Upload } from "@/lib/upload-queue";
import { uploadQueue, useUploads } from "@/lib/uploads";

const REFRESH_MS = 1_500;
const CLOSE_AFTER_MS = 6_000;
/** Dropping a directory can add thousands of files. Only this many are drawn, and those that need attention come first. */
const SHOWN = 50;

const needsAttention = ({ status }: Upload) => status === "failed" || status === "interrupted";
const RANK: Record<Upload["status"], number> = {
  failed: 0, interrupted: 0, checking: 1, sending: 1, saving: 1, paused: 2, waiting: 3, done: 4,
};

const percent = (progress: number) => `${Math.floor(progress * 100)}%`;

function describe({ status, progress, part, pausing, note, folderName, size, sessionId }: Upload): string {
  if (pausing) return "Pausing after this part";
  const place = part ? ` part ${part.number} of ${part.total}` : "";
  switch (status) {
    case "waiting":
      return "Waiting";
    case "checking":
      return `Checking the file, ${percent(progress)}`;
    case "sending":
      return `Sending${place}, ${percent(progress)} of ${formatBytes(size)}`;
    case "saving":
      return `Saving${place} to Telegram`;
    case "paused":
      return `Paused at ${percent(progress)}`;
    case "interrupted":
      return note ?? `${sessionId ? "Interrupted" : "Not sent yet"} when the page was closed. Choose the same file to go on.`;
    case "failed":
      return note ?? "Failed";
    case "done":
      return note ?? `Stored in ${folderName}`;
  }
}

/** Uploads go on while the owner moves between pages, so this is part of the shell. */
export default function UploadTray() {
  const uploads = useUploads();
  const queryClient = useQueryClient();
  const [isOpen, setIsOpen] = useState(true);

  const active = uploads.filter(isActive);
  const attention = uploads.filter(needsAttention);
  const done = uploads.filter(({ status }) => status === "done").length;
  const paused = uploads.filter(({ status }) => status === "paused").length;
  const interrupted = uploads.filter(({ status }) => status === "interrupted").length;
  const isFinished = uploads.length > 0 && done === uploads.length;

  // Many small files can finish in a second, so the lists are refreshed for all of them together
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (!done) return;
    refreshTimer.current ??= setTimeout(() => {
      refreshTimer.current = undefined;
      void refreshLists(queryClient);
    }, REFRESH_MS);
  }, [done, queryClient]);

  useEffect(() => {
    if (!isFinished) return;
    const timer = setTimeout(uploadQueue.clearFinished, CLOSE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [isFinished]);

  if (uploads.length === 0) return null;

  const totalBytes = uploads.reduce((sum, { size }) => sum + size, 0);
  const sentBytes = uploads.reduce((sum, { size, progress, status }) => sum + (status === "checking" ? 0 : size * progress), 0);
  const overall = totalBytes ? sentBytes / totalBytes : done / uploads.length;
  const title = active.length
    ? `Uploading ${done + 1} of ${uploads.length}, ${percent(Math.min(overall, 0.99))}`
    : attention.length
      ? `${count(attention.length, "upload")} did not finish`
      : paused
        ? `${count(paused, "upload")} paused`
        : `${count(done, "file")} uploaded`;

  const shown = [...uploads].sort((a, b) => RANK[a.status] - RANK[b.status]).slice(0, SHOWN);

  return (
    <section
      aria-label="Uploads"
      className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 border-t border-line bg-surface wide:inset-x-auto wide:right-4 wide:bottom-4 wide:w-96 wide:rounded-panel wide:border-0 wide:shadow-float"
    >
      {/* Percentages change too often to be read out */}
      <p role="status" className="sr-only">
        {active.length ? `Uploading ${count(uploads.length, "file")}` : title}
      </p>
      <div className="flex items-center gap-1 py-1 pr-1 pl-4">
        <p className="min-w-0 flex-1 truncate font-medium tabular-nums">{title}</p>
        {done > 0 && !active.length && (
          <Button variant="quiet" className="!px-2.5" onClick={uploadQueue.clearFinished}>
            Clear
          </Button>
        )}
        <IconButton label={isOpen ? "Show less" : "Show uploads"} aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
          {isOpen ? <ChevronDown aria-hidden /> : <ChevronUp aria-hidden />}
        </IconButton>
      </div>
      {isOpen && interrupted > 1 && <InterruptedBar total={interrupted} />}
      {!isOpen && active.length > 0 && <ProgressBar label="All uploads" progress={overall} />}
      {isOpen && (
        <ul className="max-h-[min(22rem,50dvh)] divide-y divide-line overflow-y-auto border-t border-line">
          {shown.map((upload) => (
            <UploadRow key={upload.key} upload={upload} />
          ))}
          {uploads.length > shown.length && (
            <li className="px-4 py-3 text-ink-2">{`and ${count(uploads.length - shown.length, "more file")}`}</li>
          )}
        </ul>
      )}
    </section>
  );
}

function ProgressBar({ label, progress, unknown = false }: { label: string; progress: number; unknown?: boolean }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={unknown ? undefined : Math.floor(progress * 100)}
      className="progress"
    >
      {unknown ? <div className="sweep" /> : <div style={{ transform: `scaleX(${progress})` }} />}
    </div>
  );
}

function UploadRow({ upload }: { upload: Upload }) {
  const { key, path, size, status, progress, pausing, refused, fileId, part } = upload;
  const isInParts = size > PART_BYTES;
  const canPause = status === "waiting" || (isInParts && isActive(upload));
  // The server can already be recording the finished file, so stopping now would not be true
  const canCancel = status !== "done" && !(status === "saving" && !part);

  return (
    <li className="px-4 py-2.5">
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {needsAttention(upload) && <AlertTriangle aria-hidden className="size-4 shrink-0 text-warn" />}
            {status === "done" && <Check aria-hidden className="size-4 shrink-0 text-ok" />}
            {fileId ? (
              <Link href={`/files/${fileId}`} className="min-w-0 hover:underline">
                <FileName path={path} />
              </Link>
            ) : (
              <FileName path={path} />
            )}
          </div>
          <p className={`mt-0.5 wrap-anywhere text-caption tabular-nums ${needsAttention(upload) ? "text-ink" : "text-ink-2"}`}>
            {describe(upload)}
          </p>
        </div>
        {status === "failed" && !refused && (
          <Button variant="quiet" className="!px-2.5" onClick={() => uploadQueue.resume(key)}>
            Try again
          </Button>
        )}
        {status === "interrupted" && <ChooseAgain uploadKey={key} />}
        {canPause && !pausing && (
          <IconButton label={`Pause ${path}`} onClick={() => uploadQueue.pause(key)}>
            <Pause aria-hidden />
          </IconButton>
        )}
        {(status === "paused" || pausing) && (
          <IconButton label={`Go on with ${path}`} onClick={() => uploadQueue.resume(key)}>
            <Play aria-hidden />
          </IconButton>
        )}
        {canCancel && (
          <IconButton label={`Cancel ${path}`} onClick={() => uploadQueue.cancel(key)}>
            <X aria-hidden />
          </IconButton>
        )}
      </div>
      {(status === "checking" || status === "sending" || status === "saving" || status === "paused") && (
        <div className="mt-2">
          <ProgressBar label={path} progress={progress} unknown={status === "saving" && !part} />
        </div>
      )}
    </li>
  );
}

/** After a page with many uploads was closed, choosing or removing them one by one would take too long. */
function InterruptedBar({ total }: { total: number }) {
  const input = useRef<HTMLInputElement>(null);
  const [missing, setMissing] = useState(0);
  return (
    <div className="border-t border-line px-4 py-2.5">
      <p className="text-pretty">{`${count(total, "file")} ${total === 1 ? "was" : "were"} not stored when the page was closed.`}</p>
      <p role="status" className="text-caption text-ink-2">
        {missing > 0 && `${count(missing, "chosen file")} didn't match. Name, size and date must be the same.`}
      </p>
      <div className="mt-1.5 flex flex-wrap gap-2">
        <Button onClick={() => input.current!.click()}>Choose the files again</Button>
        <Button variant="quiet" onClick={uploadQueue.discardInterrupted}>
          Forget them
        </Button>
      </div>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length) setMissing(files.length - uploadQueue.resumeWithMany(files));
        }}
      />
    </div>
  );
}

function ChooseAgain({ uploadKey }: { uploadKey: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button variant="quiet" className="!px-2.5" onClick={() => input.current!.click()}>
        Choose
      </Button>
      <input
        ref={input}
        type="file"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void uploadQueue.resumeWith(uploadKey, file);
        }}
      />
    </>
  );
}
