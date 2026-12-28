"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ShareDialog } from "@/components/share/share-dialog";
import { Button } from "@/components/ui/button";
import { closeDialog, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { renameFile, type FileSummary } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { refreshLists } from "@/lib/queries";

export interface FileDialog {
  kind: "share" | "rename";
  file: FileSummary;
}

interface FileDialogsProps {
  dialog: FileDialog | null;
  onClose: () => void;
}

/** The dialogs that act on files, wherever files are shown */
export function FileDialogs({ dialog, onClose }: FileDialogsProps) {
  if (dialog?.kind === "share") return <ShareDialog file={dialog.file} onClose={onClose} />;
  if (dialog?.kind === "rename") return <RenameDialog file={dialog.file} onClose={onClose} />;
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
