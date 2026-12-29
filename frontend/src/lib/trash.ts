"use client";

import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { moveToTrash, restoreFromTrash, type TrashSelection } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { count } from "@/lib/format";
import { forgetDeleted, refreshLists, refreshRestored } from "@/lib/queries";

const UNDO_MS = 10_000;
const ELSEWHERE = "It was restored or deleted for good somewhere else.";

interface Named {
  id: string;
  name: string;
}

interface Change extends TrashSelection {
  /** What it is about, such as "report.pdf" or "3 files" */
  name: string;
}

/** "report.pdf", "3 files", "1 folder and 2 files" */
export function describeItems(files: Named[], folders: Named[] = []): string {
  if (files.length + folders.length === 1) return (files[0] ?? folders[0]).name;
  const parts = [folders.length && count(folders.length, "folder"), files.length && count(files.length, "file")];
  return parts.filter(Boolean).join(" and ");
}

export const changeOf = (files: Named[], folders: Named[] = []): Change => ({
  name: describeItems(files, folders),
  files: files.map(({ id }) => id),
  folders: folders.map(({ id }) => id),
});

/** Takes files and folders out of the trash. */
export function useRestore() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ files, folders }: Change) => restoreFromTrash({ files, folders }),
    onSuccess: (restored, { name, files, folders }) => {
      const asked = files.length + folders.length;
      if (!restored.length) return toast.error(`Couldn't restore ${name}`, { description: `Nothing of it is in the trash. ${ELSEWHERE}` });
      if (restored.length < asked) {
        return toast(`Restored ${restored.length} of ${asked}`, { description: `The rest is no longer in the trash. ${ELSEWHERE}` });
      }

      const renamed = restored.filter(({ oldName }) => oldName);
      toast(`Restored ${name}`, {
        description:
          renamed.length === 1
            ? `It is now called ${renamed[0].name}, because its old name was taken.`
            : renamed.length > 1
              ? `${renamed.length} of them got a new name, because the old one was taken.`
              : undefined,
      });
    },
    onError: (error, { name }) => toast.error(`Couldn't restore ${name}`, { description: errorMessage(error) }),
    onSettled: (_, __, change) => Promise.all([refreshLists(queryClient), refreshRestored(queryClient, change)]),
  });
}

interface Deletion extends Change {
  /** The page of what is deleted, and where to go from there */
  page?: string;
  parentPage?: string;
}

/** Moves files and folders to the trash. It asks nothing first, because all of it can be undone. */
export function useDelete() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const restore = useRestore();
  return useMutation({
    mutationFn: ({ files, folders }: Deletion) => moveToTrash({ files, folders }),
    onSuccess: (_, { page, parentPage, ...change }) => {
      // The person may be somewhere else by now
      if (page && parentPage && window.location.pathname === page) router.replace(parentPage);
      forgetDeleted(queryClient, change);
      toast(`Moved ${change.name} to the trash`, {
        duration: UNDO_MS,
        action: { label: "Undo", onClick: () => restore.mutate(change) },
      });
    },
    onError: (error, { name }) => toast.error(`Couldn't delete ${name}`, { description: errorMessage(error) }),
    onSettled: (_, error, { folders }) => refreshLists(queryClient, error ? undefined : folders[0]),
  });
}
