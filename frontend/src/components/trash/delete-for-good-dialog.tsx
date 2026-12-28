"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { closeDialog, Dialog, DialogActions } from "@/components/ui/dialog";
import { deleteFromTrash, emptyTrash, type TrashSelection } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { useListMutation } from "@/lib/queries";

interface DeleteForGoodDialogProps {
  /** Without it, everything in the trash is deleted */
  selection?: TrashSelection & { name: string };
  onClose: () => void;
}

export function DeleteForGoodDialog({ selection, onClose }: DeleteForGoodDialogProps) {
  const [problem, setProblem] = useState<string | null>(null);
  const remove = useListMutation(() => (selection ? deleteFromTrash(selection) : emptyTrash()));

  const handleDelete = () => {
    setProblem(null);
    remove.mutate(undefined, {
      onSuccess: ({ failed, reason }) => {
        if (failed) return setProblem(`${failed} could not be deleted and ${failed === 1 ? "stays" : "stay"} in the trash. ${reason ?? ""}`);
        toast(selection ? `Deleted ${selection.name} for good` : "The trash is empty");
        onClose();
      },
      onError: (error) => setProblem(errorMessage(error)),
    });
  };

  const amount = selection ? selection.files.length + selection.folders.length : 0;
  return (
    <Dialog title={selection ? `Delete ${selection.name} for good?` : "Empty the trash?"} onClose={onClose}>
      <p className="text-pretty">
        {`This removes ${!selection ? "everything in the trash" : amount === 1 ? "it" : "them"} from Telegram, together with all share links to ${amount === 1 ? "it" : "them"}. It can't be undone.`}
      </p>
      {problem && (
        <p role="alert" className="mt-3 wrap-anywhere text-bad">
          {problem}
        </p>
      )}
      <DialogActions>
        <Button variant="quiet" onClick={(event) => closeDialog(event.currentTarget)}>
          {problem ? "Close" : "Cancel"}
        </Button>
        <Button variant="danger" loading={remove.isPending} onClick={handleDelete}>
          {problem ? "Try again" : selection ? "Delete for good" : "Empty trash"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
