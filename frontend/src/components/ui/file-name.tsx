import { splitName, splitPath } from "@/lib/format";

/**
 * A stored name that may be a long path. When there isn't enough room, the directory shrinks first and then
 * the middle of the name, so the end and the extension stay readable.
 */
export function FileName({ path, showDirectory = false }: { path: string; showDirectory?: boolean }) {
  const { directory, name } = splitPath(path);
  const { start, end } = splitName(name);
  return (
    <span title={path} className="flex min-w-0 whitespace-pre">
      {showDirectory && directory && (
        <bdi aria-hidden className="min-w-0 shrink-[1000] truncate text-ink-3">{directory}</bdi>
      )}
      {/* One name for screen readers, which would otherwise read two halves */}
      <span className="sr-only">{showDirectory ? path : name}</span>
      <bdi aria-hidden className="min-w-0 truncate">
        {start}
      </bdi>
      <bdi aria-hidden className="shrink-0">
        {end}
      </bdi>
    </span>
  );
}
