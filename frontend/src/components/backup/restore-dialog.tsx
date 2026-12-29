"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { closeDialog, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { importIndex, restoreBackup, type ImportResult, type IndexBackup } from "@/lib/api";
import { errorCode, errorMessage } from "@/lib/error-message";
import { count, formatDate, formatFullDate } from "@/lib/format";
import { useFoundBackups, useListMutation, useTelegramProblem } from "@/lib/queries";

/** What the index is read from: a copy in Telegram, or a file that was downloaded before */
type Source = { backup: IndexBackup; password?: string } | { file: File };

async function restore(source: Source): Promise<ImportResult> {
  if ("backup" in source) return restoreBackup(source.backup.id, source.password);
  let index: unknown;
  try {
    index = JSON.parse(await source.file.text());
  } catch {
    throw new Error("This is not a Fylo index file.");
  }
  return importIndex(index);
}

export function RestoreDialog({ onClose }: { onClose: () => void }) {
  const telegramProblem = useTelegramProblem();
  const found = useFoundBackups(!telegramProblem);
  const [chosenId, setChosenId] = useState<number | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // Every list is read again afterwards, also after a failure, because a part may have been added
  const work = useListMutation(restore);

  const backups = found.data ?? [];
  // A new database may already have made a copy of the little that is in it
  const chosen = backups.find(({ id }) => id === chosenId) ?? backups.find(({ fromThisDatabase }) => !fromThisDatabase) ?? backups[0];

  const start = (source: Source) => {
    setProblem(null);
    work.mutate(source, {
      onSuccess: ({ added, skipped, missing }) => {
        const title = `Added ${count(added.files, "file")} and ${count(added.folders, "folder")}`;
        if (missing) {
          toast.warning(title, {
            description: `${missing === added.files ? "None of the files are" : `${missing} of the files are no longer`} in Telegram, so they can't be opened.`,
            duration: 20_000,
          });
        } else {
          toast.success(title, { description: skipped.files ? `${count(skipped.files, "file")} were already known.` : undefined });
        }
        onClose();
      },
      onError: (error) => {
        const code = errorCode(error);
        if (code === "PASSWORD_NEEDED" || code === "WRONG_PASSWORD") {
          // The first time, nobody has entered a password yet, so it is a question and not a mistake
          setProblem(needsPassword ? errorMessage(error) : null);
          setNeedsPassword(true);
        } else {
          setProblem(`${errorMessage(error)} You can safely try again: it only adds what is missing.`);
        }
      },
    });
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (needsPassword && !password.trim()) return setProblem("Enter the password first.");
    if (chosen) start({ backup: chosen, password: needsPassword ? password : undefined });
  };

  return (
    <Dialog title="Restore the index" onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        <p className="text-pretty">
          This adds the files and folders that are missing here. It never changes or removes anything. Files that were deleted for good
          can&apos;t come back.
        </p>

        {telegramProblem ? (
          <p className="mt-4 text-ink-2">{`${telegramProblem} to see the copies that are in your account.`}</p>
        ) : found.isPending ? (
          <p role="status" className="mt-4 text-ink-2">
            Looking for copies in your Telegram account
          </p>
        ) : found.error ? (
          <p role="alert" className="mt-4 text-bad">{`Couldn't look for copies in Telegram. ${errorMessage(found.error)}`}</p>
        ) : backups.length === 0 ? (
          <p className="mt-4 text-ink-2">There are no copies in your Telegram account.</p>
        ) : (
          <fieldset className="mt-4">
            <legend className="font-medium">Copies in your Telegram account</legend>
            <div className="mt-1 max-h-60 overflow-y-auto">
              {backups.map((backup) => (
                <label key={backup.id} className="flex min-h-9 cursor-pointer items-center gap-2 pointer-coarse:min-h-11">
                  <input
                    type="radio"
                    name="backup"
                    checked={backup === chosen}
                    onChange={() => {
                      setChosenId(backup.id);
                      setNeedsPassword(false);
                      setProblem(null);
                    }}
                    className="size-4 shrink-0 accent-accent"
                  />
                  <span title={formatFullDate(backup.createdAt)}>
                    {`${formatDate(backup.createdAt)}, ${count(backup.files, "file")}${backup.encrypted ? ", encrypted" : ""}`}
                    {backup.fromThisDatabase && <span className="text-ink-2">, made by the current database</span>}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {needsPassword ? (
          <div className="mt-4">
            <Field
              label="Password of this copy"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoFocus
              autoComplete="off"
              error={problem}
              help="This is the BACKUP_PASSWORD of the server that made it."
            />
          </div>
        ) : (
          problem && (
            <p role="alert" className="mt-4 wrap-anywhere text-bad">
              {problem}
            </p>
          )
        )}

        <DialogActions>
          <Button variant="quiet" className="mr-auto !px-2" onClick={() => input.current!.click()} disabled={work.isPending}>
            Use a file instead
          </Button>
          <Button variant="quiet" onClick={(event) => closeDialog(event.currentTarget)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={work.isPending} disabled={!chosen}>
            Restore
          </Button>
        </DialogActions>
        <input
          ref={input}
          type="file"
          accept=".json,application/json"
          hidden
          aria-label="Index file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) start({ file });
          }}
        />
      </form>
    </Dialog>
  );
}
