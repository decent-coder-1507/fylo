"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RestoreDialog } from "@/components/backup/restore-dialog";
import { Button } from "@/components/ui/button";
import { backUpIndex, exportIndex } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { count, formatDate, formatFullDate } from "@/lib/format";
import { useBackupState, useTelegramProblem } from "@/lib/queries";

async function downloadCopy() {
  const url = URL.createObjectURL(await exportIndex());
  const link = document.createElement("a");
  link.href = url;
  link.download = `fylo-index-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** What the settings say about the backups of the index, and what can be done with them */
export function BackupSection() {
  const queryClient = useQueryClient();
  const telegramProblem = useTelegramProblem();
  const { data: state, error } = useBackupState();
  const [isRestoring, setIsRestoring] = useState(false);

  const backUp = useMutation({
    mutationFn: backUpIndex,
    onSuccess: (newState) => {
      queryClient.setQueryData(["backup-state"], newState);
      void queryClient.invalidateQueries({ queryKey: ["found-backups"] });
      toast.success("Saved a copy of the index in Telegram");
    },
    onError: (failure) => {
      toast.error("Couldn't back up the index", { description: errorMessage(failure) });
      void queryClient.invalidateQueries({ queryKey: ["backup-state"] });
    },
  });
  const download = useMutation({ mutationFn: downloadCopy, onError: (failure) => toast.error(errorMessage(failure)) });

  const newest = state?.newest;
  return (
    <>
      <p className="text-pretty">
        Telegram holds your files, but only this server&apos;s database knows which message belongs to which file. After
        changes, at most once an hour, Fylo saves a copy of that index in your Saved Messages. If the database is ever
        lost, a new server can restore everything from it.
      </p>
      <p className="mt-3 font-medium" title={newest ? formatFullDate(newest.createdAt) : undefined}>
        {newest
          ? `Last copy: ${formatDate(newest.createdAt)}, with ${count(newest.files, "file")} in ${count(newest.folders, "folder")}. ${newest.encrypted ? "Encrypted." : "Not encrypted."}`
          : state
            ? "There is no copy yet."
            : error
              ? errorMessage(error)
              : "Asking the server"}
      </p>
      {state?.problem && (
        <p role="alert" className="mt-1 wrap-anywhere text-bad">
          {`The last try failed: ${state.problem}`}
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => backUp.mutate()} loading={backUp.isPending} disabled={!!telegramProblem} title={telegramProblem ?? undefined}>
          Back up now
        </Button>
        <Button onClick={() => download.mutate()} loading={download.isPending}>
          Download a copy
        </Button>
        <Button variant="quiet" onClick={() => setIsRestoring(true)}>
          Restore
        </Button>
      </div>
      {state && (
        <p className="mt-3 text-ink-2 text-pretty">
          {state.willEncrypt ? (
            <>
              Copies in Telegram are encrypted with <code className="font-mono text-caption">BACKUP_PASSWORD</code>. Keep that
              password outside this server too. Without it, nobody can use them.
            </>
          ) : (
            <>
              Whoever can open your Telegram account can read these copies, just like your files. To encrypt them, set{" "}
              <code className="font-mono text-caption">BACKUP_PASSWORD</code> in the server&apos;s settings and restart it.
            </>
          )}
        </p>
      )}
      {isRestoring && <RestoreDialog onClose={() => setIsRestoring(false)} />}
    </>
  );
}
