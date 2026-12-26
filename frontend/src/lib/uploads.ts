"use client";

import { createBLAKE3 } from "hash-wasm";
import { useStore } from "zustand";
import { api } from "@/lib/api";
import { createUploadQueue, isActive, type Upload, type UploadTransport } from "@/lib/upload-queue";

const STORAGE_KEY = "fylo-uploads";
const TAB_KEY = "fylo-tab";
const SAVE_EVERY_MS = 5_000;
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

/** The same after a reload, and different in every tab */
function tabId(): string {
  try {
    const id = sessionStorage.getItem(TAB_KEY) ?? Math.random().toString(36).slice(2);
    sessionStorage.setItem(TAB_KEY, id);
    return id;
  } catch {
    return "tab";
  }
}

const save = (uploads: Upload[]) =>
  writeSaved((saved) => {
    if (uploads.length) saved[tabId()] = { savedAt: Date.now(), uploads };
    else delete saved[tabId()];
  });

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
  save,
};

export const uploadQueue = createUploadQueue(transport);
export const useUploads = () => useStore(uploadQueue.store, (state) => state.uploads);

let isWatching = false;

/** Picks up what an earlier page left behind, and keeps this tab's list fresh so other tabs leave it alone. */
export function startUploadQueue() {
  if (isWatching) return;
  isWatching = true;

  const saved = readSaved();
  const abandoned = Object.entries(saved).filter(([tab, { savedAt }]) => tab === tabId() || Date.now() - savedAt > 6 * SAVE_EVERY_MS);
  if (abandoned.length) {
    const uploads = abandoned.flatMap(([, entry]) => entry.uploads);
    writeSaved((all) => {
      abandoned.forEach(([tab]) => delete all[tab]);
      all[tabId()] = { savedAt: Date.now(), uploads };
    });
    void uploadQueue.restore(uploads);
  }

  setInterval(() => {
    const unfinished = uploadQueue.store.getState().uploads.filter(({ sessionId, status }) => sessionId && status !== "done");
    if (unfinished.length) save(unfinished);
  }, SAVE_EVERY_MS);
  window.addEventListener("beforeunload", (event) => {
    if (uploadQueue.store.getState().uploads.some(isActive)) event.preventDefault();
  });
}
