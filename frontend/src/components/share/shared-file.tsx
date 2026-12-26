"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { getSharedFile, isNotFound } from "@/lib/api";
import { startDownload } from "@/lib/download";
import { errorMessage } from "@/lib/error-message";
import { fileKindLabel } from "@/lib/file-kind";
import { count, formatBytes, formatTimeLeft, splitPath } from "@/lib/format";

/** What someone sees who was given a share link. */
export default function SharedFile({ token }: { token: string }) {
  const { data: file, error, isFetching, refetch } = useQuery({
    queryKey: ["shared-file", token],
    queryFn: () => getSharedFile(token),
    refetchOnWindowFocus: false,
  });
  const [hasStarted, setHasStarted] = useState(false);

  const handleDownload = async () => {
    // The link may have ended since the page was opened. That belongs on this page, not in a failed download.
    const latest = await refetch();
    if (!latest.data || latest.error) return;
    setHasStarted(true);
    startDownload(latest.data.downloadUrl);
  };

  return (
    <main className="flex flex-1 flex-col items-center px-5 py-10 wide:justify-center">
      <div className="flex w-full max-w-md flex-1 flex-col wide:flex-none">
        <Logo className="h-8 self-start" />

        <div className="mt-12 min-h-56">
          {error ? (
            <div role="alert">
              <h1 className="text-title font-semibold">
                {isNotFound(error) ? "This file is not available" : "Couldn't open this link"}
              </h1>
              <p className="mt-2 text-reading text-ink-2 text-pretty">{asSentence(errorMessage(error))}</p>
              {isNotFound(error) ? (
                <p className="mt-2 text-reading text-ink-2 text-pretty">Ask the person who sent it for a new link.</p>
              ) : (
                <Button className="mt-6" onClick={() => refetch()} loading={isFetching}>
                  Try again
                </Button>
              )}
            </div>
          ) : !file ? (
            <div>
              <p role="status" className="sr-only">
                Loading the shared file
              </p>
              <div aria-hidden className="space-y-3">
                <div className="skeleton h-7 w-4/5" />
                <div className="skeleton h-5 w-2/5" />
                <div className="skeleton !mt-8 h-11 w-full" />
              </div>
            </div>
          ) : (
            <>
              <h1 className="wrap-anywhere text-title font-semibold">{splitPath(file.name).name}</h1>
              <p className="mt-1.5 text-reading text-ink-2">{`${fileKindLabel(file.name)}, ${formatBytes(file.size)}`}</p>
              <Button variant="primary" className="mt-8 h-11 w-full" onClick={handleDownload} loading={isFetching}>
                <Download aria-hidden className="size-4.5" />
                Download
              </Button>
              <p role="status" className="mt-3 text-ink-2 text-pretty">
                {hasStarted
                  ? "Your browser is downloading it now. The first bytes can take a moment."
                  : describeLimits(file.expiresAt, file.maxUses, file.useCount)}
              </p>
            </>
          )}
        </div>
      </div>
      <p className="mt-10 max-w-md text-center text-caption text-ink-3 text-pretty">
        Shared from someone&apos;s private Fylo vault. Only open files from people you trust.
      </p>
    </main>
  );
}

const asSentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

function describeLimits(expiresAt: string | null, maxUses: number | null, useCount: number): string {
  const time = expiresAt && formatTimeLeft(expiresAt);
  const left = maxUses === null ? "" : `${count(maxUses - useCount, "download")} left. `;
  return `${left}${time ? `Available ${time}.` : ""}`;
}
