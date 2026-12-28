"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { FileList } from "@/components/files/file-list";
import { PageHeader } from "@/components/page-header";
import { inputClass } from "@/components/ui/field";
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/ui/states";
import { count } from "@/lib/format";
import { useFolders, useSearch } from "@/lib/queries";
import { useDelayed } from "@/lib/use-delayed";

const TYPING_MS = 200;

export default function SearchView() {
  const queryInAddress = useSearchParams().get("q") ?? "";
  const [text, setText] = useState(queryInAddress);
  const [folderId, setFolderId] = useState("");
  const { data: folders } = useFolders();
  const query = useDelayed(text.trim(), TYPING_MS);
  const search = useSearch(query, { all: true, folderId: folderId || undefined });
  const { byName, similar } = search;

  // The search dialog can lead here again with other words
  const [seenAddress, setSeenAddress] = useState(queryInAddress);
  if (seenAddress !== queryInAddress) {
    setSeenAddress(queryInAddress);
    if (queryInAddress !== query) setText(queryInAddress);
  }

  // Keeps the address right for a reload or a bookmark, without a step in the history for every letter
  useEffect(() => {
    window.history.replaceState(window.history.state, "", query ? `/search?q=${encodeURIComponent(query)}` : "/search");
  }, [query]);

  return (
    <>
      <PageHeader title="Search" />
      <div className="mb-5 flex flex-wrap gap-3">
        <input
          type="text"
          role="searchbox"
          aria-label="Search names, projects and tags"
          placeholder="Names, projects, versions, tags"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(event) => setText(event.target.value)}
          className={`${inputClass} min-w-0 flex-1 basis-60`}
        />
        <select aria-label="Search in" value={folderId} onChange={(event) => setFolderId(event.target.value)} className={`${inputClass} max-w-60`}>
          <option value="">All folders</option>
          {folders?.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </div>

      {!search.isLongEnough ? (
        <p className="text-ink-2">Enter at least two characters.</p>
      ) : search.error ? (
        <ErrorState title="Couldn't search" error={search.error} onRetry={search.retry} />
      ) : search.isLoading ? (
        <RowsSkeleton label="Searching" />
      ) : (
        <>
          {byName.length > 0 && (
            <>
              <p role="status" className="mb-2 text-ink-2">
                {search.isLimited ? `The first ${byName.length} matches. Add another word to see fewer.` : count(byName.length, "match", "matches")}
              </p>
              <FileList files={byName} label="Files that match" />
            </>
          )}
          {similar.length > 0 && (
            <section className="mt-8">
              <h2 className="mb-2 text-heading font-semibold">Files with similar content</h2>
              <FileList files={similar} label="Files with similar content" />
            </section>
          )}
          {byName.length + similar.length === 0 && !search.isLookingForSimilar && (
            <EmptyState title={`Nothing matches "${query}"`}>
              {folderId ? "You are searching in one folder. Choose All folders to look everywhere." : "Check the spelling, or try a part of the name."}
            </EmptyState>
          )}
          <p role="status" className="mt-3 text-ink-2">
            {search.isLookingForSimilar
              ? "Looking for files with similar content"
              : search.meaningFailed
                ? "Search by content is not available right now. These are matches by name."
                : ""}
          </p>
        </>
      )}
    </>
  );
}
