"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TextPreview } from "@/components/file/text-preview";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/states";
import { getDownloadUrl, getImage, retryPreview, type FileDetails, type Preview } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { fileKind } from "@/lib/file-kind";
import { count } from "@/lib/format";
import { useTelegramProblem } from "@/lib/queries";

/** After this many answers without a result, asking stops. It is about five minutes. */
export const MAX_CHECKS = 22;

export function FilePreview({ file, preview, checks, onCheck }: { file: FileDetails; preview: Preview; checks: number; onCheck: () => void }) {
  const queryClient = useQueryClient();
  const telegramProblem = useTelegramProblem();
  const retry = useMutation({
    mutationFn: () => retryPreview(file.id),
    onSuccess: () => queryClient.resetQueries({ queryKey: ["preview", file.id] }),
  });
  const kind = fileKind(file.name);

  if (telegramProblem) return <Message title={`${telegramProblem} to see this file`} />;
  // The browser plays these itself
  if (kind === "audio" || kind === "video") return <MediaPreview file={file} kind={kind} />;

  switch (preview.status) {
    case "PENDING":
    case "PROCESSING":
      if (checks >= MAX_CHECKS) return <Message title="The preview is taking long" action={<Button onClick={onCheck}>Check again</Button>} />;
      return (
        <Message title={preview.attempts > 0 && preview.status === "PENDING" ? "The first try failed. Trying again soon" : "Making a preview"}>
          You can already download the file.
        </Message>
      );
    case "FAILED":
      return (
        <Message
          title="Couldn't make a preview"
          action={
            <Button onClick={() => retry.mutate()} loading={retry.isPending}>
              Try again
            </Button>
          }
        >
          {retry.error ? errorMessage(retry.error) : (preview.error ?? "The file itself is not affected.")}
        </Message>
      );
    case "SKIPPED":
      return <Message title="There is no preview for this kind of file">Download it to open it with another program.</Message>;
  }

  if (kind === "pdf") return <PdfPreview file={file} preview={preview} />;
  if (kind === "image" || preview.previewUrl) return <ImagePreview file={file} preview={preview} />;
  return <TextPreview fileId={file.id} />;
}

const Message = ({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) => (
  <div role="status" className="flex min-h-64 flex-col items-center justify-center px-6 py-10 text-center">
    <p className="font-semibold">{title}</p>
    {children && <p className="mt-1 max-w-md wrap-anywhere text-ink-2 text-pretty">{children}</p>}
    {action && <div className="mt-4">{action}</div>}
  </div>
);

/** An address the browser can open without the access token. It works for an hour. */
const useInlineUrl = (fileId: string, enabled = true) =>
  useQuery({
    queryKey: ["inline-url", fileId],
    queryFn: () => getDownloadUrl(fileId, true),
    enabled,
    staleTime: 50 * 60_000,
    gcTime: 50 * 60_000,
    refetchOnWindowFocus: false,
  });

/** A picture the server made. Pictures can't send the access token themselves, so this fetches it. */
function useMadeImage(fileId: string, enabled: boolean) {
  const { data: blob, error, refetch } = useQuery({
    queryKey: ["made-image", fileId],
    queryFn: () => getImage(fileId, "content"),
    enabled,
    staleTime: Infinity,
  });
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return;
    const created = URL.createObjectURL(blob);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- The address has to be released again, so it can't be made while rendering
    setUrl(created);
    return () => URL.revokeObjectURL(created);
  }, [blob]);
  return { url, error, refetch };
}

const isMadeByServer = (preview: Preview) => preview.previewUrl?.endsWith("/preview/content") ?? false;

function ImagePreview({ file, preview }: { file: FileDetails; preview: Preview }) {
  // HEIC, TIFF and BMP come as a version that browsers can show
  const isMade = isMadeByServer(preview);
  const made = useMadeImage(file.id, isMade);
  const original = useInlineUrl(file.id, !isMade);
  const { url, error, refetch } = isMade ? made : { url: original.data, error: original.error, refetch: original.refetch };
  const [isBroken, setIsBroken] = useState(false);
  const [isFullSize, setIsFullSize] = useState(false);

  if (error) return <ErrorState title="Couldn't load the picture" error={error} onRetry={refetch} />;
  if (isBroken) {
    return <Message title="Your browser can't show this picture">Download it to open it with another program.</Message>;
  }
  const { width, height } = preview.metadata ?? {};
  return (
    <>
      <div className="flex min-h-11 items-center justify-between gap-2 border-b border-line pr-2 pl-4">
        <p className="text-ink-2 tabular-nums">{width && height ? `${width} by ${height} pixels` : ""}</p>
        <Button variant="quiet" aria-pressed={isFullSize} onClick={() => setIsFullSize(!isFullSize)}>
          {isFullSize ? "Fit to page" : "Actual size"}
        </Button>
      </div>
      <div className={`flex min-h-64 bg-sunken p-4 ${isFullSize ? "max-h-[75dvh] overflow-auto" : "items-center justify-center"}`}>
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element -- The picture is private and already has the right size
          <img
            src={url}
            alt={file.name}
            width={width}
            height={height}
            onError={() => setIsBroken(true)}
            className={isFullSize ? "m-auto h-auto max-w-none" : "h-auto max-h-[70dvh] w-auto max-w-full object-contain"}
          />
        ) : (
          <p role="status" className="m-auto text-ink-2">
            Loading the picture
          </p>
        )}
      </div>
    </>
  );
}

function PdfPreview({ file, preview }: { file: FileDetails; preview: Preview }) {
  const [canReadPdf] = useState(() => navigator.pdfViewerEnabled);
  const { data: url, error, refetch } = useInlineUrl(file.id, canReadPdf);
  const hasFirstPage = isMadeByServer(preview);
  const firstPage = useMadeImage(file.id, hasFirstPage);
  const pages = preview.metadata?.pageCount;

  if (error) return <ErrorState title="Couldn't open the PDF" error={error} onRetry={refetch} />;
  if (canReadPdf && url) return <iframe src={url} title={file.name} className="block h-[80dvh] w-full" />;
  if (!canReadPdf && (firstPage.error || !hasFirstPage)) {
    return <Message title="Your browser can't show this PDF">Download it to open it with another program.</Message>;
  }
  return (
    <div className="bg-sunken p-4">
      {firstPage.url ? (
        // eslint-disable-next-line @next/next/no-img-element -- The picture is private and already has the right size
        <img src={firstPage.url} alt={`First page of ${file.name}`} className="mx-auto max-h-[75dvh] w-auto max-w-full" />
      ) : (
        <p role="status" className="py-20 text-center text-ink-2">
          Loading the PDF
        </p>
      )}
      {!canReadPdf && (
        <p className="mt-3 text-center text-ink-2">
          {pages && pages > 1 ? `The first of ${count(pages, "page")}. Download the file to read the rest.` : ""}
        </p>
      )}
    </div>
  );
}

function MediaPreview({ file, kind }: { file: FileDetails; kind: "audio" | "video" }) {
  const { data: url, error, refetch } = useInlineUrl(file.id);
  const [isBroken, setIsBroken] = useState(false);

  if (error) return <ErrorState title={`Couldn't open the ${kind}`} error={error} onRetry={refetch} />;
  if (isBroken) return <Message title={`Your browser can't play this ${kind}`}>Download it to open it with another program.</Message>;
  if (!url) return <Message title={`Opening the ${kind}`} />;
  return kind === "audio" ? (
    <div className="flex min-h-40 items-center p-6">
      <audio controls preload="metadata" src={url} aria-label={file.name} onError={() => setIsBroken(true)} className="w-full" />
    </div>
  ) : (
    <video controls preload="metadata" src={url} aria-label={file.name} onError={() => setIsBroken(true)} className="max-h-[75dvh] w-full bg-black" />
  );
}
