"use client";

import React, { useState, useSyncExternalStore } from "react";
import { isAxiosError } from "axios";
import { Loader2 } from "lucide-react";
import { api } from "@/app/lib/axios";
import { getAccessToken, setAccessToken, subscribeToAccessToken } from "@/lib/access-token";

/** Asks for the server's access token before showing anything that reads files. */
export default function AccessGate({ children }: { children: React.ReactNode }) {
  // undefined while rendering on the server, where the browser's storage can't be read
  const token = useSyncExternalStore<string | null | undefined>(subscribeToAccessToken, getAccessToken, () => undefined);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);

  if (token === undefined) return null;
  if (token) return <>{children}</>;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = value.trim();
    if (!candidate) return;

    setIsChecking(true);
    setError(null);
    try {
      await api.get("/auth/status", { headers: { Authorization: `Bearer ${candidate}` } });
      setAccessToken(candidate);
      setValue("");
    } catch (err) {
      if (isAxiosError(err) && err.response?.status === 401) {
        setError("That token doesn't match the one on your server.");
      } else if (isAxiosError(err) && err.response) {
        setError(`The server answered with an error (${err.response.status}). Check its logs and try again.`);
      } else {
        setError(`Can't reach the Fylo server at ${new URL(api.defaults.baseURL ?? "/", window.location.href)}. Is it running?`);
      }
    } finally {
      setIsChecking(false);
    }
  };

  return (
    <main className="flex-1 flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm space-y-5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6"
      >
        <div className="space-y-1.5">
          <h1 className="text-lg font-semibold">Unlock your vault</h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Enter the access token for your Fylo server. This browser will remember it.
          </p>
        </div>

        <div className="space-y-2">
          <label htmlFor="access-token" className="block text-sm font-medium">
            Access token
          </label>
          <input
            id="access-token"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={!!error}
            aria-describedby={error ? "access-token-error" : "access-token-help"}
            className="w-full h-11 px-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-base focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          {error ? (
            <p id="access-token-error" role="alert" className="text-sm text-red-700 dark:text-red-400">
              {error}
            </p>
          ) : (
            <p id="access-token-help" className="text-sm text-zinc-600 dark:text-zinc-400">
              It&apos;s the <code>FYLO_ACCESS_TOKEN</code>{" "}
              setting. If you haven&apos;t set one, the server prints a
              temporary token when it starts.
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={isChecking || !value.trim()}
          className="w-full h-11 rounded-lg bg-zinc-900 text-zinc-50 hover:bg-zinc-800 dark:bg-zinc-50 dark:text-zinc-950 dark:hover:bg-zinc-200 text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isChecking && <Loader2 className="w-4 h-4 animate-spin" />}
          {isChecking ? "Checking…" : "Unlock"}
        </button>
      </form>
    </main>
  );
}
