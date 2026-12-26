"use client";

import { ErrorState } from "@/components/ui/states";

/** Catches mistakes in Fylo itself. Problems with the server are shown where they happen. */
export default function VaultError({ error, reset }: { error: Error; reset: () => void }) {
  return <ErrorState title="This page stopped working" error={error} onRetry={reset} />;
}
