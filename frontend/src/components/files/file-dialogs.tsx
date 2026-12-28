"use client";

import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ShareDialog } from "@/components/share/share-dialog";
import { Button } from "@/components/ui/button";
import { closeDialog, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { deleteFile, isNotFound, renameFile, type FileSummary } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { count, formatBytes } from "@/lib/format";
import { forgetDeleted, refreshLists } from "@/lib/queries";
import { runLimited } from "@/lib/run-limited";

const DELETES_AT_A_TIME = 3;
const LISTED_FAILURES = 20;

export type FileDialog =
  | { kind: "share" | "rename"; file: FileSummary }
  | { kind: "delete"; files: FileSummary[] };

interface FileDialogsProps {
  dialog: FileDialog | null;
  onClose: () => void;
  /** `wasClosed` when the person closed the dialog before the deletes were done, and may be somewhere else by now */
  onDeleted?: (ids: string[], wasClosed: boolean) => void;
}

/** The dialogs that act on files, wherever files are shown */
export function FileDialogs({ dialog, onClose, onDeleted }: FileDialogsProps) {
  if (dialog?.kind === "share") return <ShareDialog file={dialog.file} onClose={onClose} />;
  if (dialog?.kind === "rename") return <RenameDialog file={dialog.file} onClose={onClose} />;
  if (dialog?.kind === "delete") return <DeleteFilesDialog files={dialog.files} onClose={onClose} onDeleted={onDeleted} />;
  return null;
}

/** Selects the name without its folder and extension, which is the part people usually change. */
function selectName(input: HTMLInputElement) {
  const start = input.value.lastIndexOf("/") + 1;
  const dot = input.value.lastIndexOf(".");
  input.setSelectionRange(start, dot > start ? dot : input.value.length);
}

function RenameDialog({ file, onClose }: { file: FileSummary; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [path, setPath] = useState(file.path);
  const [problem, setProblem] = useState<string | null>(null);
  const rename = useMutation({
    mutationFn: (value: string) => renameFile(file.id, value),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["file", file.id] });
      return refreshLists(queryClient);
    },
  });

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const value = path.trim();
    if (!value) return setProblem("Enter a name first.");
    if (value === file.path) return closeDialog(form);
    setProblem(null);
    rename.mutate(value, { onSuccess: () => closeDialog(form), onError: (error) => setProblem(errorMessage(error)) });
  };

  // Files from `fylo sync` have a path or a project. The next sync looks for them under the old name.
  const mayBeSynced = file.path.includes("/") || file.projectName;

  return (
    <Dialog title="Rename or move" onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        <Field
          label="Path in this folder"
          value={path}
          onChange={(event) => setPath(event.target.value)}
          onFocus={(event) => selectName(event.target)}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          error={problem}
          help="A slash makes a subfolder, as in assets/logo.svg."
        />
        {mayBeSynced && (
          <p className="mt-3 text-ink-2 text-pretty">
            If this file came from <code className="font-mono text-caption">fylo sync</code>, the next sync uploads it
            again under its old name.
          </p>
        )}
        <DialogActions>
          <Button variant="quiet" onClick={(event) => closeDialog(event.currentTarget)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={rename.isPending}>
            Save
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

interface DeleteFilesDialogProps {
  files: FileSummary[];
  onClose: () => void;
  onDeleted?: FileDialogsProps["onDeleted"];
}

function DeleteFilesDialog({ files, onClose, onDeleted }: DeleteFilesDialogProps) {
  const queryClient = useQueryClient();
  const [remaining, setRemaining] = useState(files);
  const [failures, setFailures] = useState<{ file: FileSummary; reason: string }[]>([]);
  const [finished, setFinished] = useState<number | null>(null);
  const isStopped = useRef(false);
  const isDeleting = finished !== null;
  const bytes = remaining.reduce((sum, { size }) => sum + (size ?? 0), 0);

  const handleDelete = async () => {
    const deleted: string[] = [];
    const failed: typeof failures = [];
    setFinished(0);
    setFailures([]);
    await runLimited(remaining, DELETES_AT_A_TIME, async (file) => {
      if (isStopped.current) return;
      try {
        await deleteFile(file.id);
        deleted.push(file.id);
      } catch (error) {
        // Someone else deleted it already, which is what was asked for
        if (isNotFound(error)) deleted.push(file.id);
        else failed.push({ file, reason: errorMessage(error) });
      }
      setFinished(deleted.length + failed.length);
    });
    void refreshLists(queryClient);

    const summary =
      deleted.length === remaining.length ? `Deleted ${count(deleted.length, "file")}` : `Deleted ${deleted.length} of ${count(remaining.length, "file")}`;
    if (failed.length && !isStopped.current) {
      setFinished(null);
      setFailures(failed);
      setRemaining(failed.map(({ file }) => file));
    } else {
      toast(summary, { description: failed.length ? `${count(failed.length, "file")} could not be deleted.` : undefined });
      // Another dialog may be open by now
      if (!isStopped.current) onClose();
    }
    if (deleted.length) {
      onDeleted?.(deleted, isStopped.current);
      void forgetDeleted(queryClient, "file", deleted, { isLeaving: !isStopped.current });
    }
  };

  const title = remaining.length === 1 ? `Delete ${remaining[0].name}?` : `Delete ${count(remaining.length, "file")}?`;

  return (
    <Dialog
      title={title}
      onClosing={() => {
        isStopped.current = true;
      }}
      onClose={onClose}
    >
      {failures.length > 0 ? (
        <div role="alert">
          <p>{`${count(failures.length, "file")} could not be deleted and ${failures.length === 1 ? "is" : "are"} still in your vault.`}</p>
          <ul className="mt-3 max-h-60 space-y-2 overflow-y-auto">
            {failures.slice(0, LISTED_FAILURES).map(({ file, reason }) => (
              <li key={file.id} className="wrap-anywhere">
                <span className="font-medium">{file.path}</span>
                <span className="block text-ink-2">{reason}</span>
              </li>
            ))}
            {failures.length > LISTED_FAILURES && <li>{`and ${failures.length - LISTED_FAILURES} more`}</li>}
          </ul>
        </div>
      ) : (
        <p className="text-pretty">
          {`This permanently deletes ${remaining.length === 1 ? "the file" : "them"} from Telegram (${formatBytes(bytes)}), together with ${remaining.length === 1 ? "its" : "their"} share links. It can't be undone.`}
        </p>
      )}
      {isDeleting && remaining.length > 1 && (
        <p role="status" className="mt-3 text-ink-2 tabular-nums">
          {`Deleted ${finished} of ${remaining.length}`}
        </p>
      )}
      <DialogActions>
        <Button variant="quiet" onClick={(event) => closeDialog(event.currentTarget)}>
          {isDeleting ? "Stop" : failures.length ? "Close" : "Cancel"}
        </Button>
        <Button variant="danger" loading={isDeleting} onClick={handleDelete}>
          {failures.length ? "Try again" : "Delete"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
