"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { closeDialog, Dialog, DialogActions } from "@/components/ui/dialog";
import { deleteShareLink, type ShareLink } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { splitPath } from "@/lib/format";
import { whyEnded } from "@/lib/share-state";

export function TurnOffLinkDialog({ link, onClose }: { link: ShareLink; onClose: () => void }) {
  const queryClient = useQueryClient();
  const turnOff = useMutation({
    mutationFn: () => deleteShareLink(link.id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["shares"] }),
  });

  const hasEnded = whyEnded(link) !== null;
  const { name } = splitPath(link.file.name);

  return (
    <Dialog title={hasEnded ? "Remove this link?" : "Turn off this link?"} onClose={onClose}>
      <p className="wrap-anywhere text-pretty">
        {hasEnded
          ? `This only removes the link from the list. It already stopped working, and ${name} stays in your vault.`
          : `People who have it can no longer download ${name}. A link that is turned off can't be turned on again, but you can create a new one.`}
      </p>
      {turnOff.error && (
        <p role="alert" className="mt-3 text-bad">
          {errorMessage(turnOff.error)}
        </p>
      )}
      <DialogActions>
        <Button variant="quiet" onClick={(event) => closeDialog(event.currentTarget)}>
          Keep it
        </Button>
        <Button variant="danger" loading={turnOff.isPending} onClick={() => turnOff.mutate(undefined, { onSuccess: onClose })}>
          {hasEnded ? "Remove" : "Turn off"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
