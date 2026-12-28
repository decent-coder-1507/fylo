"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { closeDialog, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { createFolder, renameFolder } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { useListMutation } from "@/lib/queries";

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
