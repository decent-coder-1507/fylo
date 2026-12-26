import Link from "next/link";
import { ChevronRight } from "lucide-react";

export const folderHref = (id: string, path = "") => `/folders/${id}${path ? `?path=${encodeURIComponent(path)}` : ""}`;

/** The way to a file or a subfolder. The last part is the page's own heading, so it is left out. */
export function Breadcrumbs({ folder, directory }: { folder?: { id: string; name: string }; directory?: string }) {
  const segments = directory?.split("/").filter(Boolean) ?? [];
  const links = [
    { name: "Files", href: "/folders" },
    ...(folder ? [{ name: folder.name, href: folderHref(folder.id) }] : []),
    ...segments.map((name, index) => ({ name, href: folderHref(folder!.id, `${segments.slice(0, index + 1).join("/")}/`) })),
  ];
  return (
    <nav aria-label="Path" className="mb-1">
      <ol className="flex flex-wrap items-center gap-x-1 text-ink-2">
        {links.map(({ name, href }, index) => (
          <li key={href} className="flex min-w-0 items-center gap-1">
            {index > 0 && <ChevronRight aria-hidden className="size-3.5 shrink-0 text-ink-3" />}
            <Link href={href} className="max-w-60 truncate rounded-control py-1 hover:text-ink hover:underline">
              {name}
            </Link>
          </li>
        ))}
      </ol>
    </nav>
  );
}
