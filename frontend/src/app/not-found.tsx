import type { Metadata } from "next";
import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/states";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="flex flex-1 items-center">
      <h1 className="sr-only">Page not found</h1>
      <EmptyState
        title="There is nothing at this address"
        action={
          <Link href="/dashboard" className={buttonClass("primary")}>
            Open your vault
          </Link>
        }
      >
        The page may have moved, or the address has a typo.
      </EmptyState>
    </main>
  );
}
