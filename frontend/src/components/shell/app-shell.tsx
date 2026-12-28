"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import ConnectionNotice from "@/components/shell/connection-notice";
import { BottomNav, SideNav } from "@/components/shell/navigation";
import Shortcuts from "@/components/shell/shortcuts";
import UploadTray from "@/components/uploads/upload-tray";
import { useLiveLists } from "@/lib/queries";
import { startUploadQueue } from "@/lib/uploads";

export default function AppShell({ children }: { children: React.ReactNode }) {
  useLiveLists();
  useEffect(() => void startUploadQueue(), []);

  useEffect(() => {
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files");
    // Without this, dropping a file next to a drop area makes the browser leave Fylo and open the file
    const allow = (event: DragEvent) => hasFiles(event) && event.preventDefault();
    const drop = (event: DragEvent) => {
      if (!hasFiles(event) || event.defaultPrevented) return;
      event.preventDefault();
      toast("Open a folder, then drop the files on its list.");
    };
    window.addEventListener("dragover", allow);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", allow);
      window.removeEventListener("drop", drop);
    };
  }, []);

  return (
    <div className="flex min-h-dvh flex-1">
      <a
        href="#content"
        className="sr-only z-50 rounded-control bg-accent px-3 py-2 font-medium text-on-accent focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <SideNav />
      <div className="flex min-w-0 flex-1 flex-col pb-[calc(3.5rem+env(safe-area-inset-bottom))] wide:pb-0">
        <ConnectionNotice />
        <main id="content" tabIndex={-1} className="mx-auto w-full max-w-[90rem] flex-1 px-4 py-5 outline-none wide:px-6 wide:py-6">
          {children}
        </main>
      </div>
      <BottomNav />
      <UploadTray />
      <Shortcuts />
    </div>
  );
}
