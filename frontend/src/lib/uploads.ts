"use client";

import { createBLAKE3 } from "hash-wasm";
import { useStore } from "zustand";
import { api } from "@/lib/api";
import { createUploadQueue, isUnfinished, wouldBeLost, type Upload, type UploadTransport } from "@/lib/upload-queue";

const STORAGE_KEY = "fylo-uploads";
const TAB_KEY = "fylo-tab";
const REFRESH_EVERY_MS = 5_000;
const SAVE_DELAY_MS = 1_000;
const CLAIM_LIMIT_MS = 1_000;
const READ_BYTES = 4 * 1024 * 1024;

interface SavedUploads {
  /** Several tabs can upload at the same time, and none should offer the uploads another one is busy with. */
  [tab: string]: { savedAt: number; uploads: Upload[] };
}

function readSaved(): SavedUploads {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function writeSaved(change: (saved: SavedUploads) => void) {
  try {
    const saved = readSaved();
    change(saved);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // Without storage, an interrupted upload has to begin again
  }
}

const lockName = (id: string) => `fylo-tab-${id}`;

/** Holds a lock for as long as this tab is open. False means that another open tab has the same ID. */
const holdLock = (id: string) =>
  new Promise<boolean>((resolve) => {
    // Only on https and localhost. A reload can come a moment before the old page has let go, so this waits a little.
    if (!navigator.locks) return resolve(true);
    navigator.locks
      .request(lockName(id), { signal: AbortSignal.timeout(CLAIM_LIMIT_MS) }, () => {
        resolve(true);
        return new Promise(() => {});
      })
      .catch(() => resolve(false));
  });

/** Tells which saved lists belong to a tab that is still open. Browsers slow down the timers of hidden tabs, so the time alone can't tell. */
async function findOpenTabs(saved: SavedUploads): Promise<string[]> {
  const { held } = (await navigator.locks?.query()) ?? {};
  const isOpen = ([id, { savedAt }]: [string, SavedUploads[string]]) =>
    held ? held.some(({ name }) => name === lockName(id)) : Date.now() - savedAt < 6 * REFRESH_EVERY_MS;
  return Object.entries(saved).filter(isOpen).map(([id]) => id);
}

/** An ID that stays the same after a reload. Duplicating a tab copies it, and the copy then needs its own. */
async function claimTabId(): Promise<string> {
  const newId = () => Math.random().toString(36).slice(2);
  try {
    let id = sessionStorage.getItem(TAB_KEY) ?? newId();
    if (!(await holdLock(id))) {
      id = newId();
      await holdLock(id);
    }
    sessionStorage.setItem(TAB_KEY, id);
    return id;
  } catch {
    return newId();
  }
}

/** Unknown for a moment after the page opens. Nothing is saved until then. */
let tab: string | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!tab) return;
  const id = tab;
  const uploads = uploadQueue.store.getState().uploads.filter(isUnfinished);
  writeSaved((saved) => {
    if (uploads.length) saved[id] = { savedAt: Date.now(), uploads };
    else delete saved[id];
  });
}

const sha256 = async (data: Blob) => {
  const digest = await crypto.subtle.digest("SHA-256", await data.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const post = async <T>(path: string, body: FormData, onProgress: (bytes: number) => void, signal: AbortSignal, headers = {}) =>
  (await api.post<T>(path, body, { headers, signal, onUploadProgress: ({ loaded }) => onProgress(loaded) })).data;

const transport: UploadTransport = {
  async checksum(file, onProgress, signal) {
    const hash = (await createBLAKE3()).init();
    for (let offset = 0; offset < file.size; offset += READ_BYTES) {
      signal.throwIfAborted();
      hash.update(new Uint8Array(await file.slice(offset, offset + READ_BYTES).arrayBuffer()));
      onProgress(Math.min(file.size, offset + READ_BYTES));
    }
    return hash.digest("hex");
  },
  createSession: async (details) => (await api.post("/uploads/sessions", details)).data,
  getSession: async (id) => (await api.get(`/uploads/sessions/${id}`)).data,
  deleteSession: (id) => api.delete(`/uploads/sessions/${id}`),
  sendWhole(sessionId, file, onProgress, signal) {
    const body = new FormData();
    body.append("sessionId", sessionId);
    body.append("file", file);
    return post("/uploads", body, onProgress, signal);
  },
  async sendPart(sessionId, index, part, onProgress, signal) {
    const body = new FormData();
    body.append("chunk", part);
    // Browsers have crypto.subtle only on https and localhost. Elsewhere the server just can't check this part.
    const headers = globalThis.crypto?.subtle ? { "X-Chunk-Checksum": await sha256(part) } : {};
    return post(`/uploads/sessions/${sessionId}/chunks/${index}`, body, onProgress, signal, headers);
  },
  verify: async (sessionId) => (await api.post(`/uploads/sessions/${sessionId}/verify`)).data,
  wait: (ms) =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        window.removeEventListener("online", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      window.addEventListener("online", done);
    }),
  // Many small files change their state many times a second
  save: () => {
    saveTimer ??= setTimeout(saveNow, SAVE_DELAY_MS);
  },
};

export const uploadQueue = createUploadQueue(transport);
export const useUploads = () => useStore(uploadQueue.store, (state) => state.uploads);

let isWatching = false;

/** Picks up what an earlier page left behind, and keeps this tab's list fresh so other tabs leave it alone. */
export async function startUploadQueue() {
  if (isWatching) return;
  isWatching = true;

  window.addEventListener("beforeunload", (event) => {
    if (uploadQueue.store.getState().uploads.some(wouldBeLost)) event.preventDefault();
  });
  window.addEventListener("pagehide", saveNow);

  const id = await claimTabId();
  const saved = readSaved();
  const open = await findOpenTabs(saved);
  const abandoned = Object.entries(saved).filter(([other]) => other === id || !open.includes(other));
  const uploads = abandoned.flatMap(([, entry]) => entry.uploads);
  if (abandoned.length) {
    writeSaved((all) => {
      abandoned.forEach(([other]) => delete all[other]);
      all[id] = { savedAt: Date.now(), uploads };
    });
    await uploadQueue.restore(uploads);
  }
  tab = id;
  saveNow();
  setInterval(() => {
    if (uploadQueue.store.getState().uploads.some(isUnfinished)) saveNow();
  }, REFRESH_EVERY_MS);
}
