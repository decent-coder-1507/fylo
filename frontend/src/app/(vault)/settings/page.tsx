"use client";

import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import SignInForm from "@/components/telegram/sign-in-form";
import { Button } from "@/components/ui/button";
import { closeDialog, Dialog, DialogActions } from "@/components/ui/dialog";
import { exportIndex, importIndex, signOutOfTelegram } from "@/lib/api";
import { setAccessToken } from "@/lib/access-token";
import { errorMessage } from "@/lib/error-message";
import { count, formatBytes } from "@/lib/format";
import { setSingleKeyShortcuts, singleKeyShortcutsEnabled } from "@/lib/shortcuts";
import { refreshLists, useOverview, useStatus } from "@/lib/queries";
import { setTheme, useTheme, type ThemeChoice } from "@/lib/theme";

export default function SettingsPage() {
  return (
    <div className="max-w-3xl">
      <PageHeader title="Settings" />
      <TelegramSection />
      <StorageSection />
      <BackupSection />
      <AiSection />
      <BrowserSection />
      <AboutSection />
    </div>
  );
}

const Section = ({ id, title, children }: { id: string; title: string; children: React.ReactNode }) => (
  <section id={id} aria-labelledby={`${id}-title`} className="grid scroll-mt-4 gap-x-8 gap-y-3 border-t border-line py-6 wide:grid-cols-[11rem_minmax(0,1fr)]">
    <h2 id={`${id}-title`} className="text-heading font-semibold">
      {title}
    </h2>
    <div className="min-w-0">{children}</div>
  </section>
);

function TelegramSection() {
  const queryClient = useQueryClient();
  const { data: status, error } = useStatus();
  const [isSigningOut, setIsSigningOut] = useState(false);
  const signOut = useMutation({
    mutationFn: signOutOfTelegram,
    onSuccess: () => {
      setIsSigningOut(false);
      return queryClient.invalidateQueries({ queryKey: ["status"] });
    },
  });

  const telegram = status?.telegram;
  const user = telegram?.user;
  const name = user && [user.firstName, user.lastName].filter(Boolean).join(" ");

  return (
    <Section id="telegram" title="Telegram">
      {!telegram ? (
        <p className="text-ink-2">{error ? errorMessage(error) : "Asking the server"}</p>
      ) : telegram.state === "connecting" ? (
        <p className="text-ink-2">Connecting to Telegram.</p>
      ) : telegram.state === "connected" ? (
        <>
          <p>
            Signed in{name ? " as " : ""}
            {name && <strong className="font-semibold">{name}</strong>}
            {user?.username ? ` (@${user.username})` : ""}. Your files are kept in this account.
          </p>
          <Button className="mt-4" onClick={() => setIsSigningOut(true)}>
            Sign out of Telegram
          </Button>
        </>
      ) : (
        <>
          {telegram.state === "error" && telegram.error && (
            <p role="alert" className="mb-4 wrap-anywhere text-bad">
              {telegram.error}
            </p>
          )}
          <SignInForm state={telegram.state} />
        </>
      )}
      {isSigningOut && (
        <Dialog title="Sign out of Telegram?" onClose={() => setIsSigningOut(false)}>
          <p className="text-pretty">
            Your files stay in Telegram, but nobody can upload, open or download them here until you sign in again. Share
            links and the command line stop working too.
          </p>
          {signOut.error && (
            <p role="alert" className="mt-3 text-bad">
              {errorMessage(signOut.error)}
            </p>
          )}
          <DialogActions>
            <Button variant="quiet" onClick={(event) => closeDialog(event.currentTarget)}>
              Stay signed in
            </Button>
            <Button variant="danger" loading={signOut.isPending} onClick={() => signOut.mutate()}>
              Sign out
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </Section>
  );
}

function StorageSection() {
  const { data: overview, error } = useOverview();
  return (
    <Section id="storage" title="Storage">
      {overview ? (
        <p>
          {`${count(overview.totals.files, "file")} in ${count(overview.totals.folders, "folder")}, ${formatBytes(overview.totals.bytes)}.`}
        </p>
      ) : (
        <p className="text-ink-2">{error ? errorMessage(error) : "Counting"}</p>
      )}
      <p className="mt-2 text-ink-2 text-pretty">
        To check that every stored file is still complete, run <code className="font-mono text-caption">fylo doctor</code>{" "}
        on the command line. With <code className="font-mono text-caption">--deep</code> it also reads the content of each file.
      </p>
    </Section>
  );
}

function BackupSection() {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);

  const backUp = useMutation({
    mutationFn: async () => {
      const url = URL.createObjectURL(await exportIndex());
      const link = document.createElement("a");
      link.href = url;
      link.download = `fylo-index-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const restore = useMutation({
    mutationFn: async (file: File) => {
      let index: unknown;
      try {
        index = JSON.parse(await file.text());
      } catch {
        throw new Error("This is not a Fylo index file.");
      }
      return importIndex(index);
    },
    onSuccess: ({ added, skipped }) => {
      toast.success(`Added ${count(added.files, "file")} and ${count(added.folders, "folder")}`, {
        description: skipped.files ? `${count(skipped.files, "file")} were already known.` : undefined,
      });
    },
    onError: (error) =>
      toast.error("The restore did not finish", {
        description: `${errorMessage(error)} You can safely start it again: it only adds what is missing.`,
        duration: 12_000,
      }),
    // After a failure too, because a part may have been added
    onSettled: () => refreshLists(queryClient),
  });

  return (
    <Section id="backup" title="Index backup">
      <p className="text-pretty">
        Telegram holds your files, but only this server&apos;s database knows which message belongs to which file. Keep a
        copy of that index somewhere else. Without it, a lost database means files without names or folders.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => backUp.mutate()} loading={backUp.isPending}>
          Download backup
        </Button>
        <Button variant="quiet" onClick={() => input.current!.click()} loading={restore.isPending}>
          Restore from a backup
        </Button>
        <input
          ref={input}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) restore.mutate(file);
          }}
        />
      </div>
      <p className="mt-2 text-ink-2">Restoring only adds what is missing. It never changes or removes anything.</p>
    </Section>
  );
}

function AiSection() {
  const { data: status } = useStatus();
  return (
    <Section id="ai" title="AI">
      <p className="text-pretty">
        {!status
          ? "Asking the server"
          : status.ai.enabled
            ? "On. File names, the text of your documents and your questions are sent to Google Gemini, to write summaries, to search by meaning and to answer questions."
            : "Off. Nothing is sent to an AI service."}
      </p>
      {status && (
        <p className="mt-2 text-ink-2 text-pretty">
          {`To turn it ${status.ai.enabled ? "off, remove" : "on, set"} `}
          <code className="font-mono text-caption">GEMINI_API_KEY</code>
          {status.ai.enabled ? " from the server's settings and restart it." : " in the server's settings and restart it."}
        </p>
      )}
    </Section>
  );
}

const THEMES: { value: ThemeChoice; name: string }[] = [
  { value: "system", name: "Same as this device" },
  { value: "light", name: "Light" },
  { value: "dark", name: "Dark" },
];

function BrowserSection() {
  const { choice } = useTheme();
  const [hasShortcuts, setHasShortcuts] = useState(singleKeyShortcutsEnabled);

  return (
    <Section id="browser" title="This browser">
      <fieldset>
        <legend className="font-medium">Theme</legend>
        <div className="mt-1 flex flex-wrap gap-x-5">
          {THEMES.map(({ value, name }) => (
            <label key={value} className="flex min-h-9 cursor-pointer items-center gap-2 pointer-coarse:min-h-11">
              <input type="radio" name="theme" checked={choice === value} onChange={() => setTheme(value)} className="size-4 accent-accent" />
              {name}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="mt-3 flex min-h-9 cursor-pointer items-center gap-2 pointer-coarse:min-h-11">
        <input
          type="checkbox"
          checked={hasShortcuts}
          onChange={(event) => {
            setSingleKeyShortcuts(event.target.checked);
            setHasShortcuts(event.target.checked);
          }}
          className="size-4 accent-accent"
        />
        Shortcuts that are a single key, such as U to upload
      </label>
      <p className="mt-5 text-pretty">
        Locking makes this browser forget the access token. You need the token to open your vault here again.
      </p>
      <Button className="mt-3" onClick={() => setAccessToken(null)}>
        Lock this browser
      </Button>
    </Section>
  );
}

function AboutSection() {
  const { data: status } = useStatus();
  return (
    <Section id="about" title="About">
      {status && (
        <p>{`Fylo ${status.version}. Files can be up to ${formatBytes(status.limits.maxFileBytes)} each.`}</p>
      )}
      <p className="mt-2 text-ink-2">Fylo uses the Telegram API. It is not made or endorsed by Telegram.</p>
    </Section>
  );
}
