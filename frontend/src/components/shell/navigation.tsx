"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Folder, Home, Link2, Search, Settings, Trash2 } from "lucide-react";
import { Logo } from "@/components/logo";
import { openSearch } from "@/components/search/search-dialog";
import { useFolders } from "@/lib/queries";

const SHOWN_FOLDERS = 8;

const isCurrent = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

function SideLink({ href, icon, exact, children }: { href: string; icon?: React.ReactNode; exact?: boolean; children: React.ReactNode }) {
  const pathname = usePathname();
  const current = exact ? pathname === href : isCurrent(pathname, href);
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={`flex h-9 min-w-0 items-center gap-2.5 rounded-control px-2.5 transition-colors duration-150 [&_svg]:size-4.5 [&_svg]:shrink-0 ${
        current ? "bg-selected font-medium text-ink" : "text-ink-2 hover:bg-sunken hover:text-ink"
      }`}
    >
      {icon}
      <span className="truncate">{children}</span>
    </Link>
  );
}

export function SideNav() {
  const { data: folders } = useFolders();
  const newest = folders?.slice(0, SHOWN_FOLDERS) ?? [];

  return (
    <nav
      aria-label="Main"
      className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col overflow-y-auto border-r border-line bg-surface px-3 py-4 wide:flex"
    >
      <Link href="/dashboard" className="self-start rounded-control px-2.5">
        <Logo className="h-8" />
      </Link>
      <button
        type="button"
        onClick={openSearch}
        className="mt-5 flex h-9 shrink-0 items-center gap-2.5 rounded-control border border-edge px-2.5 text-ink-2 transition-colors duration-150 hover:bg-sunken"
      >
        <Search aria-hidden className="size-4.5" />
        Search
        <kbd className="ml-auto font-sans text-caption text-ink-3">Ctrl K</kbd>
      </button>

      <div className="mt-4 space-y-0.5">
        <SideLink href="/dashboard" icon={<Home aria-hidden />}>
          Home
        </SideLink>
        <SideLink href="/folders" exact icon={<Folder aria-hidden />}>
          Files
        </SideLink>
        {newest.length > 0 && (
          <ul aria-label="Newest folders" className="ml-4.5 space-y-0.5 border-l border-line pl-2">
            {newest.map((folder) => (
              <li key={folder.id}>
                <SideLink href={`/folders/${folder.id}`}>{folder.name}</SideLink>
              </li>
            ))}
          </ul>
        )}
        <SideLink href="/shares" icon={<Link2 aria-hidden />}>
          Share links
        </SideLink>
        <SideLink href="/trash" icon={<Trash2 aria-hidden />}>
          Trash
        </SideLink>
      </div>

      <div className="mt-auto pt-4">
        <SideLink href="/settings" icon={<Settings aria-hidden />}>
          Settings
        </SideLink>
      </div>
    </nav>
  );
}

const BOTTOM_LINKS = [
  { href: "/dashboard", label: "Home", icon: Home },
  { href: "/folders", label: "Files", icon: Folder },
  { href: "/search", label: "Search", icon: Search },
  { href: "/shares", label: "Links", icon: Link2 },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function BottomNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-10 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] wide:hidden"
    >
      {BOTTOM_LINKS.map(({ href, label, icon: Icon }) => {
        const current = isCurrent(pathname, href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? "page" : undefined}
            className={`flex h-14 flex-col items-center justify-center gap-0.5 text-caption ${current ? "font-medium text-accent" : "text-ink-2"}`}
          >
            <Icon aria-hidden className="size-5" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
