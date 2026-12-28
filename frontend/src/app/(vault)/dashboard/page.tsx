"use client";

import Link from "next/link";
import { useState } from "react";
import { FileList } from "@/components/files/file-list";
import { FolderNameDialog } from "@/components/files/folder-dialogs";
import { PageHeader } from "@/components/page-header";
import SignInForm from "@/components/telegram/sign-in-form";
import { Button } from "@/components/ui/button";
import { CopyLine } from "@/components/ui/copy-button";
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/ui/states";
import { count, formatBytes } from "@/lib/format";
import { useOverview, useStatus, useTelegramProblem } from "@/lib/queries";

export default function HomePage() {
  const { data: overview, error, refetch } = useOverview();
  const { data: status } = useStatus();
  const telegramProblem = useTelegramProblem();
  const [isNaming, setIsNaming] = useState(false);

  if (error && !overview) return <ErrorState title="Couldn't load your vault" error={error} onRetry={refetch} />;
  if (!overview) {
    return (
      <>
        <PageHeader title="Home" />
        <RowsSkeleton label="Loading your vault" />
      </>
    );
  }

  const { totals, recentFiles } = overview;
  const isNew = totals.files === 0 && totals.folders === 0;

  // Nothing works before this, so a new vault begins here instead of in Settings
  if (isNew && telegramProblem) {
    return (
      <div className="mx-auto max-w-md py-10">
        <PageHeader title="Connect your Telegram account" />
        <p className="mb-6 text-reading text-ink-2 text-pretty">
          Fylo keeps your files in private channels of your own account. Sign in once, and this server stays connected.
        </p>
        {status!.telegram.state === "error" && status!.telegram.error && (
          <p role="alert" className="mb-4 wrap-anywhere text-bad">
            {status!.telegram.error}
          </p>
        )}
        <SignInForm state={status!.telegram.state} />
      </div>
    );
  }

  return (
    <>
      <PageHeader title="Home" />
      {isNew ? (
        <EmptyState
          title="Your vault is empty"
          action={
            <Button variant="primary" onClick={() => setIsNaming(true)}>
              New folder
            </Button>
          }
        >
          <p>Make a folder and drop files into it, or send a build from the command line:</p>
          <div className="mt-3">
            <CopyLine text="fylo sync ./dist" label="Copy command" />
          </div>
        </EmptyState>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            <h2 className="text-heading font-semibold">Recently added</h2>
            <p className="text-ink-2">
              {`${count(totals.files, "file")}, ${formatBytes(totals.bytes)}, in `}
              <Link href="/folders" className="text-accent underline underline-offset-2 hover:text-accent-hover">
                {count(totals.folders, "folder")}
              </Link>
            </p>
          </div>
          {recentFiles.length > 0 ? (
            <FileList files={recentFiles} label="Recently added files" />
          ) : (
            <EmptyState title="No files yet">Open a folder and drop files into it.</EmptyState>
          )}
        </>
      )}
      {isNaming && <FolderNameDialog onClose={() => setIsNaming(false)} />}
    </>
  );
}
