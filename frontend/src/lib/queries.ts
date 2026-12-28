"use client";

import { useEffect, useRef } from "react";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import * as api from "@/lib/api";
import { useDelayed } from "@/lib/use-delayed";

export const useStatus = () =>
  useQuery({ queryKey: ["status"], queryFn: api.getStatus, refetchInterval: 10_000, staleTime: 5_000, retry: false });

/** Everything that lists files or folders. Other keys, such as previews, don't change when a file is added. */
export const refreshLists = (queryClient: QueryClient, deletedFolder?: string) =>
  Promise.all(
    ["folders", "folder", "entries", "overview", "search", "shares"].map((key) =>
      queryClient.invalidateQueries({ queryKey: [key], predicate: ({ queryKey }) => !deletedFolder || queryKey[1] !== deletedFolder }),
    ),
  );

const FILE_KEYS = ["file", "preview", "text", "made-image", "inline-url"];
const FOLDER_KEYS = ["folder", "entries"];

/**
 * Forgets what was deleted, so that going back doesn't show it again. What is still on screen asks the server
 * once more, unless that page is about to be left: it would say "doesn't exist" for a moment.
 */
export async function forgetDeleted(queryClient: QueryClient, kind: "file" | "folder", ids: string[], { isLeaving }: { isLeaving: boolean }) {
  const keys = kind === "file" ? FILE_KEYS : FOLDER_KEYS;
  const isDeleted = ({ queryKey }: { queryKey: readonly unknown[] }) => keys.includes(queryKey[0] as string) && ids.includes(queryKey[1] as string);
  queryClient.removeQueries({ predicate: isDeleted, type: "inactive" });
  await queryClient.invalidateQueries({ predicate: isDeleted, refetchType: isLeaving ? "none" : "active" });
}

/** Uploads from the command line change the server's revision, which refreshes what is on screen. */
export function useLiveLists() {
  const queryClient = useQueryClient();
  const revision = useStatus().data?.revision;
  const seen = useRef<string>(undefined);
  useEffect(() => {
    if (!revision) return;
    if (seen.current && seen.current !== revision) void refreshLists(queryClient);
    seen.current = revision;
  }, [revision, queryClient]);
}

export const useOverview = () => useQuery({ queryKey: ["overview"], queryFn: api.getOverview });
export const useFolders = () => useQuery({ queryKey: ["folders"], queryFn: api.getFolders });
/** "none" stands for the files that are in no folder */
export const useFolder = (id: string) => useQuery({ queryKey: ["folder", id], queryFn: () => api.getFolder(id) });

export const useEntries = (folderId: string, query: api.EntryQuery) =>
  useInfiniteQuery({
    queryKey: ["entries", folderId, query],
    queryFn: ({ pageParam, signal }) => api.getEntries(folderId, query, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    placeholderData: keepPreviousData,
  });

export const useFile = (id: string) => useQuery({ queryKey: ["file", id], queryFn: () => api.getFile(id) });
export const useShareLinks = (fileId?: string) =>
  useQuery({ queryKey: ["shares", fileId ?? "all"], queryFn: () => api.getShareLinks(fileId) });

/** Why files can't be sent or opened right now. Null while Telegram is connected, or about to be. */
export function useTelegramProblem(): string | null {
  const state = useStatus().data?.telegram.state;
  return !state || state === "connected" || state === "connecting" ? null : "Sign in to Telegram first";
}

/** A change to files or folders, after which every list is read again. */
export function useListMutation<Input, Output>(change: (input: Input) => Promise<Output>) {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: change, onSettled: () => refreshLists(queryClient) });
}

const FEW = 8;
const MANY = 50;

/**
 * Files that match by name come first. With AI on, files with similar content follow a little later,
 * and never move the ones that are already shown.
 */
export function useSearch(query: string, { all = false, folderId }: { all?: boolean; folderId?: string } = {}) {
  const canUseMeaning = useStatus().data?.ai.enabled ?? false;
  const slowQuery = useDelayed(query, 400);
  const limit = all ? MANY : FEW;
  const isLongEnough = query.length >= 2;

  const names = useQuery({
    queryKey: ["search", "names", query, folderId, limit],
    queryFn: ({ signal }) => api.search(query, { byMeaning: false, limit, folderId }, signal),
    enabled: isLongEnough,
    placeholderData: isLongEnough ? keepPreviousData : undefined,
  });
  const meaning = useQuery({
    queryKey: ["search", "meaning", slowQuery, folderId, limit],
    queryFn: ({ signal }) => api.search(slowQuery, { byMeaning: true, limit, folderId }, signal),
    enabled: canUseMeaning && isLongEnough && slowQuery === query,
  });

  const byName = names.data?.files ?? [];
  const known = new Set(byName.map(({ id }) => id));
  return {
    isLongEnough,
    byName,
    // Until the slower search has caught up, its matches belong to an earlier text
    similar: (slowQuery === query ? meaning.data?.files : undefined)?.filter(({ id, searchScore }) => searchScore < 1 && !known.has(id)) ?? [],
    isLimited: byName.length >= limit,
    isLoading: names.isPending,
    /** These are still the matches of an earlier text */
    isOutdated: names.isPlaceholderData,
    isLookingForSimilar: meaning.isFetching,
    /** AI is on, but the server could only compare names */
    meaningFailed: meaning.isError || meaning.data?.mode === "keyword",
    error: names.error,
    retry: names.refetch,
  };
}
