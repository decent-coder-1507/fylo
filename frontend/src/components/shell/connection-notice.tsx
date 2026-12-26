"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { Button, buttonClass } from "@/components/ui/button";
import { errorMessage } from "@/lib/error-message";
import { useStatus } from "@/lib/queries";

/** Short reconnects are normal, so they are not worth a message. */
const PATIENCE_MS = 3_000;

export default function ConnectionNotice() {
  const { data: status, error, refetch, isFetching } = useStatus();
  const pathname = usePathname();
  const telegram = status?.telegram;
  const problem = error ? "server" : telegram && telegram.state !== "connected" ? telegram.state : null;

  // The problem that has lasted long enough to be shown
  const [lasting, setLasting] = useState<string | null>(null);
  useEffect(() => {
    if (!problem) return;
    const timer = setTimeout(() => setLasting(problem), problem === "connecting" || problem === "server" ? PATIENCE_MS : 0);
    return () => {
      clearTimeout(timer);
      setLasting(null);
    };
  }, [problem]);

  if (!problem || lasting !== problem) return null;

  // Settings shows the sign-in form itself
  const signIn = pathname !== "/settings" && (
    <Link href="/settings#telegram" className={buttonClass()}>
      {problem === "signed_out" ? "Sign in to Telegram" : "Continue signing in"}
    </Link>
  );
  const retry = (
    <Button onClick={() => refetch()} loading={isFetching}>
      Try now
    </Button>
  );
  const { text, action } = {
    server: { text: `${errorMessage(error)} What you see may be out of date.`, action: retry },
    connecting: { text: "Reconnecting to Telegram. You can browse, but uploads and downloads have to wait.", action: null },
    signed_out: { text: "Telegram is signed out. Your files are safe, but they can't be opened until you sign in.", action: signIn },
    waiting_code: { text: "Signing in to Telegram is not finished.", action: signIn },
    waiting_password: { text: "Signing in to Telegram is not finished.", action: signIn },
    error: { text: telegram?.error ?? "Telegram is not available right now.", action: signIn },
    connected: { text: "", action: null },
  }[problem];

  return (
    <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-warn-soft px-4 py-2 wide:px-6">
      <p className="flex min-w-0 flex-1 basis-64 items-start gap-2.5">
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
        <span className="wrap-anywhere">{text}</span>
      </p>
      {action}
    </div>
  );
}
