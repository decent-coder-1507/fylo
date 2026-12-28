"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { ErrorState } from "@/components/ui/states";
import { getTextContent } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { formatJson } from "@/lib/format-json";

export function TextPreview({ fileId }: { fileId: string }) {
  const { data, error, refetch } = useQuery({ queryKey: ["text", fileId], queryFn: () => getTextContent(fileId), staleTime: Infinity });
  const [wantsWrap, setWantsWrap] = useState<boolean | null>(null);
  const [showSource, setShowSource] = useState(false);

  if (error) return <ErrorState title="Couldn't load the text" error={error} onRetry={refetch} />;
  if (!data) return <TextSkeleton />;
  if (!data.content) return <p className="p-6 text-center text-ink-2">This file is empty.</p>;

  const isMarkdown = data.type === "markdown" && !showSource;
  const isWrapped = wantsWrap ?? data.type === "text";
  const content = data.type === "json" ? formatJson(data.content) : data.content;
  const lines = content.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");

  return (
    <>
      <div className="flex min-h-11 flex-wrap items-center justify-end gap-x-2 border-b border-line px-2">
        {data.isTruncated && (
          <p className="mr-auto px-2 py-1.5 text-ink-2">
            {`Only the beginning of ${formatBytes(data.size)}. Download the file to see all of it.`}
          </p>
        )}
        {data.type === "markdown" && (
          <Button variant="quiet" aria-pressed={showSource} onClick={() => setShowSource(!showSource)}>
            {showSource ? "Show formatted" : "Show source"}
          </Button>
        )}
        {!isMarkdown && (
          <Button variant="quiet" aria-pressed={isWrapped} onClick={() => setWantsWrap(!isWrapped)}>
            {isWrapped ? "Don't wrap lines" : "Wrap lines"}
          </Button>
        )}
        <CopyButton text={data.content} label={data.isTruncated ? "Copy this part" : "Copy text"} />
      </div>
      {isMarkdown ? (
        <div className="markdown mx-auto px-5 py-6">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ href, children }) => (
                <a href={href} target="_blank" rel="noreferrer">
                  {children}
                </a>
              ),
              // Loading a picture from another server would tell that server who opened this file, and when
              img: ({ src, alt }) => (
                <a href={typeof src === "string" ? src : undefined} target="_blank" rel="noreferrer">
                  {`Picture: ${alt || src}`}
                </a>
              ),
            }}
          >
            {data.content}
          </ReactMarkdown>
        </div>
      ) : (
        // It can be scrolled, so the keyboard has to reach it
        <pre
          tabIndex={0}
          aria-label="Content of the file"
          className={`max-h-[75dvh] overflow-auto py-3 font-mono text-caption leading-5 ${isWrapped ? "whitespace-pre-wrap wrap-anywhere" : ""}`}
        >
          <code
            className={`code block ${isWrapped ? "" : "w-max min-w-full"}`}
            style={{ "--gutter": `${String(lines.length).length + 3}ch` } as React.CSSProperties}
          >
            {lines.map((line, index) => (
              <span key={index}>{`${line}\n`}</span>
            ))}
          </code>
        </pre>
      )}
    </>
  );
}

const TextSkeleton = () => (
  <div className="p-5">
    <p role="status" className="sr-only">
      Loading the text
    </p>
    <div aria-hidden className="space-y-3">
      {[70, 45, 60, 82, 38, 55, 74, 30].map((width) => (
        <div key={width} className="skeleton h-3.5" style={{ width: `${width}%` }} />
      ))}
    </div>
  </div>
);
