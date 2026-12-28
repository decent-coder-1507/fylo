"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { closeDialog, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { createFolder, deleteFolder, renameFolder } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { count } from "@/lib/format";
import { forgetDeleted, refreshLists, useListMutation } from "@/lib/queries";

const MAX_NAME = 128; // Telegram's limit for the name of a channel

interface FolderNameDialogProps {
  /** Renames this folder. Without it, a new folder is made. */
  folder?: { id: string; name: string };
  onClose: () => void;
}

export function FolderNameDialog({ folder, onClose }: FolderNameDialogProps) {
  const router = useRouter();
  const [name, setName] = useState(folder?.name ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const save = useListMutation((value: string) => (folder ? renameFolder(folder.id, value) : createFolder(value)));

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const value = name.trim();
    if (!value) return setProblem("Enter a name first.");
    setProblem(null);
    save.mutate(value, {
      onSuccess: ({ id }) => {
        closeDialog(form);
        if (!folder) router.push(`/folders/${id}`);
      },
      onError: (error) => setProblem(errorMessage(error)),
    });
  };

  return (
    <Dialog title={folder ? "Rename folder" : "New folder"} onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        <Field
          label="Name"
          value={name}
          maxLength={MAX_NAME}
          onChange={(event) => setName(event.target.value)}
          onFocus={(event) => event.target.select()}
          autoFocus
          autoComplete="off"
          error={problem}
          help={
            folder
              ? "The channel in Telegram gets the new name too."
              : "Fylo makes a private channel with this name in your Telegram account."
          }
        />
        <DialogActions>
          <Button variant="quiet" onClick={(event) => closeDialog(event.currentTarget)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={save.isPending}>
            {folder ? "Rename" : "Create folder"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

interface DeleteFolderDialogProps {
  folder: { id: string; name: string };
  fileCount: number;
  onClose: () => void;
}

export function DeleteFolderDialog({ folder, fileCount, onClose }: DeleteFolderDialogProps) {
  const router = useRouter();
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => deleteFolder(folder.id),
    // These also run when the dialog was closed in the meantime. Callbacks given to mutate() don't.
    onSuccess: () => {
      toast(`Deleted the folder ${folder.name}`);
      if (window.location.pathname === `/folders/${folder.id}`) router.push("/folders");
      void forgetDeleted(queryClient, "folder", [folder.id], { isLeaving: true });
    },
    onSettled: (_, error) => refreshLists(queryClient, error ? undefined : folder.id),
  });

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (typed.trim() !== folder.name) return setProblem("This is not the folder's name.");
    setProblem(null);
    remove.mutate(undefined, {
      onSuccess: onClose,
      onError: (error) => setProblem(errorMessage(error)),
    });
  };

  return (
    <Dialog title={`Delete ${folder.name}?`} onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        <p className="mb-4 text-pretty">
          {fileCount > 0
            ? `This permanently deletes ${count(fileCount, "file")}, their share links and the folder's channel in Telegram. It can't be undone.`
            : "This permanently deletes the folder and its channel in Telegram. It can't be undone."}
        </p>
        <Field
          label={`Enter ${folder.name} to confirm`}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          autoFocus
          autoComplete="off"
          error={problem}
        />
        <DialogActions>
          <Button variant="quiet" onClick={(event) => closeDialog(event.currentTarget)}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" loading={remove.isPending}>
            Delete folder
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
