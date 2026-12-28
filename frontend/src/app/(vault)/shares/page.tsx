"use client";

import Link from "next/link";
import { useState } from "react";
import { PageHeader } from "@/components/page-header";
import { describeUse } from "@/components/share/share-dialog";
import { TurnOffLinkDialog } from "@/components/share/turn-off-link-dialog";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { FileName } from "@/components/ui/file-name";
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/ui/states";
import type { ShareLink } from "@/lib/api";
import { formatDate, formatFullDate, formatTimeLeft } from "@/lib/format";
import { useShareLinks } from "@/lib/queries";
import { whyEnded } from "@/lib/share-state";

/** The server lists the newest links only. */
const MAX_LISTED = 200;

export default function SharesPage() {
  const { data: links, error, refetch } = useShareLinks();
  const [showEnded, setShowEnded] = useState(false);
  const [turningOff, setTurningOff] = useState<ShareLink | null>(null);

  const live = links?.filter((link) => !whyEnded(link)) ?? [];
  const ended = links?.filter((link) => whyEnded(link)) ?? [];
  const shown = showEnded ? ended : live;

  const tab = (name: string, amount: number, isEnded: boolean) => (
    <button
      type="button"
      aria-pressed={showEnded === isEnded}
      onClick={() => setShowEnded(isEnded)}
      className={`h-9 pointer-coarse:h-11 rounded-control px-3 font-medium transition-colors duration-150 ${
        showEnded === isEnded ? "bg-selected text-ink" : "text-ink-2 hover:bg-sunken hover:text-ink"
      }`}
    >
      {`${name} (${amount})`}
    </button>
  );

  return (
    <>
      <PageHeader title="Share links" />
      {error && !links ? (
        <ErrorState title="Couldn't load your share links. Some may still be working." error={error} onRetry={refetch} />
      ) : !links ? (
        <RowsSkeleton label="Loading share links" />
      ) : links.length === 0 ? (
        <EmptyState title="No share links">
          Nobody can open your files with a link. To share a file, open it and choose Share.
        </EmptyState>
      ) : (
        <>
          <div role="group" aria-label="Which links to show" className="mb-3 flex gap-1">
            {tab("Working", live.length, false)}
            {tab("Ended", ended.length, true)}
          </div>
          {shown.length === 0 ? (
            <EmptyState title={showEnded ? "No link has ended" : "No link works right now"}>
              {showEnded ? "Links appear here once they expire or are used up." : "Nobody can open your files with a link."}
            </EmptyState>
          ) : (
            <ul className="overflow-hidden rounded-panel border border-line bg-surface">
              {shown.map((link) => (
                <li
                  key={link.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 border-b border-line py-1.5 pr-2 pl-4 last:border-0 wide:grid-cols-[minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1fr)_10rem]"
                >
                  <Link href={`/files/${link.file.id}`} className="min-w-0 font-medium hover:underline">
                    <FileName path={link.file.name} />
                  </Link>
                  <p className="text-ink-2 max-wide:col-start-1" title={link.expiresAt ? formatFullDate(link.expiresAt) : undefined}>
                    {whyEnded(link) ?? `Works ${link.expiresAt ? formatTimeLeft(link.expiresAt) : "until you turn it off"}`}
                    <span className="wide:hidden">{`, ${describeUse(link)}`}</span>
                  </p>
                  <p className="text-ink-2 max-wide:hidden" title={`Created ${formatFullDate(link.createdAt)}`}>
                    {describeUse(link)}
                  </p>
                  <div className="flex justify-end max-wide:col-start-2 max-wide:row-span-2 max-wide:row-start-1">
                    {!showEnded && <CopyButton text={link.shareUrl} label="Copy link" />}
                    <Button variant="quiet" className="!px-2.5" onClick={() => setTurningOff(link)}>
                      {showEnded ? "Remove" : "Turn off"}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {links.length >= MAX_LISTED && (
            <p className="mt-3 text-ink-2">{`These are your ${MAX_LISTED} newest links. The oldest was created ${formatDate(links[links.length - 1].createdAt)}.`}</p>
          )}
        </>
      )}
      {turningOff && <TurnOffLinkDialog link={turningOff} onClose={() => setTurningOff(null)} />}
    </>
  );
}
