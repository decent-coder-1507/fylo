"use client";

import { useState, useSyncExternalStore } from "react";
import { isAxiosError } from "axios";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { getAccessToken, setAccessToken, subscribeToAccessToken } from "@/lib/access-token";

/** Asks for the server's access token before showing anything that reads files. */
export default function AccessGate({ children }: { children: React.ReactNode }) {
  // undefined while rendering on the server, where the browser's storage can't be read
  const token = useSyncExternalStore<string | null | undefined>(subscribeToAccessToken, getAccessToken, () => undefined);
  if (token === undefined) return null;
  return token ? children : <UnlockForm />;
}

function UnlockForm() {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const candidate = value.trim();
    if (!candidate) {
      setError("Enter the token first.");
      return;
    }
    setIsChecking(true);
    setError(null);
    try {
      await api.get("/auth/status", { headers: { Authorization: `Bearer ${candidate}` } });
      setAccessToken(candidate);
    } catch (failure) {
      if (isAxiosError(failure) && failure.response?.status === 401) {
        setError("That token doesn't match the one on your server.");
      } else if (isAxiosError(failure) && failure.response) {
        setError(`The server answered with an error (${failure.response.status}). Check its log and try again.`);
      } else {
        setError(`Can't reach the Fylo server at ${new URL(api.defaults.baseURL ?? "/", window.location.href)}. Is it running?`);
      }
    } finally {
      setIsChecking(false);
    }
  };

  return (
    <main className="flex flex-1 flex-col items-center justify-center px-5 py-10">
      <div className="w-full max-w-sm">
        <Logo className="h-10" />
        <h1 className="mt-10 text-title font-semibold">Unlock your vault</h1>
        <p className="mt-1.5 text-reading text-ink-2 text-pretty">
          Enter your server&apos;s access token. This browser will remember it.
        </p>

        <form onSubmit={handleSubmit} noValidate className="mt-6">
          <label htmlFor="access-token" className="block text-body font-medium">
            Access token
          </label>
          <input
            id="access-token"
            name="access-token"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={value}
            onChange={(event) => setValue(event.target.value)}
            aria-invalid={!!error}
            aria-describedby="access-token-note"
            className={`mt-1.5 h-11 w-full rounded-control border bg-surface px-3 text-reading ${error ? "border-bad" : "border-edge"}`}
          />
          <div id="access-token-note" className="mt-1.5 min-h-10 text-body">
            {error ? (
              <p role="alert" className="wrap-anywhere text-bad">
                {error}
              </p>
            ) : (
              <p className="text-ink-2">
                It is the <code className="font-mono text-caption">FYLO_ACCESS_TOKEN</code> setting. Without that
                setting, the server prints a temporary token when it starts.
              </p>
            )}
          </div>
          <Button type="submit" variant="primary" loading={isChecking} className="mt-4 h-11 w-full">
            Unlock
          </Button>
        </form>
      </div>
    </main>
  );
}
