import { createStore } from "zustand/vanilla";
import { errorMessage } from "./error-message.ts";
import { formatBytes } from "./format.ts";

export type UploadStatus =
  | "waiting"
  | "checking" // The browser is calculating the checksum
  | "sending"
  | "saving" // Every byte was sent, and the server has not answered yet
  | "paused"
  | "interrupted" // The page was closed, so the file must be chosen again
  | "failed"
  | "done";

export interface Upload {
  key: string;
  /** The name to store. It holds the relative path when a whole directory was dropped. */
  path: string;
  size: number;
  folderId: string | null;
  folderName: string;
  status: UploadStatus;
  /** 0 to 1. Only the server's answers can complete it. */
  progress: number;
  /** Set while a large file is sent in parts */
  part?: { number: number; total: number };
  pausing?: boolean;
  /** Too large to be stored, so trying again can't help */
  refused?: boolean;
  /** Why it failed, or what to know about a finished upload */
  note?: string;
  sessionId?: string;
  checksum?: string;
  fileId?: string;
}

export interface UploadSession {
  id: string;
  /** "COMPLETED" without a file means that the file was deleted later. Its parts are gone, although the plan still lists them. */
  status?: string;
  fileId?: string | null;
  plan: { chunks: { index: number; offset: number; size: number; status: "pending" | "completed" }[] };
}

type OnProgress = (bytes: number) => void;

/** What the queue needs from the outside. Tests replace it. */
export interface UploadTransport {
  checksum(file: File, onProgress: OnProgress, signal: AbortSignal): Promise<string>;
  createSession(details: { fileName: string; size: number; mimeType: string; folderId: string | null; checksum?: string }): Promise<UploadSession>;
  getSession(id: string): Promise<UploadSession>;
  deleteSession(id: string): Promise<unknown>;
  sendWhole(sessionId: string, file: File, onProgress: OnProgress, signal: AbortSignal): Promise<{ id: string; deduplicated: boolean }>;
  sendPart(sessionId: string, index: number, part: Blob, onProgress: OnProgress, signal: AbortSignal): Promise<unknown>;
  verify(sessionId: string): Promise<{ id: string; deduplicated: boolean }>;
  wait(ms: number): Promise<void>;
  /** Remembers uploads that can go on after the page is closed */
  save(uploads: Upload[]): void;
}

/** Files up to this size are sent in one request. The server cuts larger ones into parts of this size. */
export const PART_BYTES = 10 * 1024 * 1024;
const FILES_AT_A_TIME = 2;
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];

const ACTIVE: UploadStatus[] = ["waiting", "checking", "sending", "saving"];
export const isActive = (upload: Upload) => ACTIVE.includes(upload.status);

const responseOf = (error: unknown) => (error as { response?: { status?: number; data?: { code?: string } } })?.response;
const statusOf = (error: unknown) => responseOf(error)?.status;
/** Nothing can continue from this session, because the server forgot it or its file was deleted. */
const isSessionGone = (error: unknown) => statusOf(error) === 404 || responseOf(error)?.data?.code === "FILE_DELETED";
/** A lost connection or a server problem may pass. An answer such as "file too large" stays the same. */
const mayPass = (error: unknown) => {
  const status = statusOf(error);
  return status === undefined || status >= 500 || status === 408 || status === 429;
};

export function createUploadQueue(transport: UploadTransport) {
  const store = createStore<{ uploads: Upload[] }>(() => ({ uploads: [] }));
  const files = new Map<string, File>();
  const running = new Map<string, AbortController>();
  let lastKey = 0;

  const find = (key: string) => store.getState().uploads.find((upload) => upload.key === key);
  const remember = () => {
    transport.save(store.getState().uploads.filter((upload) => upload.sessionId && upload.status !== "done"));
  };
  const update = (key: string, change: Partial<Upload>) => {
    store.setState(({ uploads }) => ({
      uploads: uploads.map((upload) => (upload.key === key ? { ...upload, ...change } : upload)),
    }));
    if (change.status || change.sessionId) remember();
  };

  async function withRetries<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await work();
      } catch (error) {
        if (signal.aborted || !mayPass(error) || attempt === RETRY_DELAYS_MS.length) throw error;
        await transport.wait(RETRY_DELAYS_MS[attempt]);
        if (signal.aborted) throw error;
      }
    }
  }

  /** Sends one file. Returns early when it was paused. */
  async function send(key: string, file: File, signal: AbortSignal) {
    const { path, size, folderId, checksum: expected } = find(key)!;
    const inParts = size > PART_BYTES;

    // Later checks compare against this. The server calculates it itself for files that arrive in one piece.
    let checksum = expected;
    if (inParts && !find(key)!.sessionId) {
      update(key, { status: "checking", progress: 0 });
      checksum = await transport.checksum(file, (bytes) => update(key, { progress: bytes / size }), signal);
    }
    signal.throwIfAborted();
    update(key, { status: "sending", progress: 0, checksum });

    let { sessionId } = find(key)!;
    const session = await withRetries(signal, () =>
      sessionId
        ? transport.getSession(sessionId)
        : transport.createSession({ fileName: path, size, mimeType: file.type || "application/octet-stream", folderId, checksum }),
    );
    sessionId = session.id;
    update(key, { sessionId });
    if (session.fileId) return update(key, { status: "done", progress: 1, fileId: session.fileId });

    if (!inParts) {
      const stored = await withRetries(signal, () =>
        transport.sendWhole(sessionId, file, (bytes) => {
          const isSent = bytes >= size;
          update(key, { status: isSent ? "saving" : "sending", progress: size ? Math.min(0.95, bytes / size) : 0.95 });
        }, signal),
      );
      return finish(key, stored);
    }

    const { chunks } = session.plan;
    let confirmed = chunks.reduce((sum, chunk) => sum + (chunk.status === "completed" ? chunk.size : 0), 0);
    for (const chunk of chunks) {
      if (chunk.status === "completed") continue;
      if (find(key)!.pausing) return update(key, { status: "paused", pausing: false, part: undefined });

      const part = { number: chunk.index + 1, total: chunks.length };
      await withRetries(signal, () =>
        transport.sendPart(sessionId, chunk.index, file.slice(chunk.offset, chunk.offset + chunk.size), (bytes) => {
          // Part of the bar is kept for the server's answer
          const sent = Math.min(bytes, chunk.size) * 0.9;
          update(key, { status: bytes >= chunk.size ? "saving" : "sending", part, progress: (confirmed + sent) / size });
        }, signal),
      );
      confirmed += chunk.size;
      update(key, { status: "sending", part, progress: confirmed / size });
    }
    update(key, { status: "saving", part: undefined, progress: 0.99 });
    finish(key, await withRetries(signal, () => transport.verify(sessionId)));
  }

  function finish(key: string, stored: { id: string; deduplicated: boolean }) {
    update(key, {
      status: "done",
      progress: 1,
      part: undefined,
      fileId: stored.id,
      note: stored.deduplicated ? "The same content was already stored here" : undefined,
    });
  }

  function start(key: string) {
    const controller = new AbortController();
    running.set(key, controller);
    send(key, files.get(key)!, controller.signal)
      .catch((error) => {
        if (controller.signal.aborted) return;
        // Then the next try begins again
        const startOver = isSessionGone(error) && { sessionId: undefined };
        update(key, { status: "failed", pausing: false, note: errorMessage(error), ...startOver });
      })
      .finally(() => {
        running.delete(key);
        if (find(key)?.status === "done") files.delete(key);
        startWaiting();
      });
  }

  function startWaiting() {
    for (const { key, status } of store.getState().uploads) {
      if (running.size >= FILES_AT_A_TIME) return;
      if (status === "waiting" && !running.has(key)) start(key);
    }
  }

  return {
    store,

    add(chosen: { file: File; path: string }[], folder: { id: string | null; name: string }, maxBytes: number) {
      const added = chosen.map(({ file, path }): Upload => {
        const key = `upload-${++lastKey}`;
        const tooLarge = file.size > maxBytes;
        if (!tooLarge) files.set(key, file);
        return {
          key,
          path,
          size: file.size,
          folderId: folder.id,
          folderName: folder.name,
          status: tooLarge ? "failed" : "waiting",
          progress: 0,
          refused: tooLarge,
          note: tooLarge ? `This file is ${formatBytes(file.size)}. The limit is ${formatBytes(maxBytes)}.` : undefined,
        };
      });
      store.setState(({ uploads }) => ({ uploads: [...uploads, ...added] }));
      startWaiting();
    },

    /** A part that is on its way is finished first, so nothing is sent twice. */
    pause(key: string) {
      const upload = find(key);
      if (upload?.status === "waiting") update(key, { status: "paused" });
      else if (upload && isActive(upload)) update(key, { pausing: true });
    },

    /** After a pause or a failure. Parts that the server already has are not sent again. */
    resume(key: string) {
      const upload = find(key);
      if (!upload || !files.has(key)) return;
      if (upload.pausing) return update(key, { pausing: false });
      if (running.has(key)) return;
      update(key, { status: "waiting", note: undefined });
      startWaiting();
    },

    /** Goes on with an interrupted upload, once the person has chosen the same file again. */
    async resumeWith(key: string, file: File) {
      const upload = find(key)!;
      if (file.size !== upload.size) return update(key, { note: "This is a different file. Its size is not the same." });
      if (upload.checksum) {
        update(key, { status: "checking", progress: 0, note: undefined });
        const checksum = await transport
          .checksum(file, (bytes) => update(key, { progress: bytes / file.size }), new AbortController().signal)
          .catch(() => null);
        if (checksum !== upload.checksum) {
          return update(key, { status: "interrupted", note: "This is a different file. Its content is not the same." });
        }
      }
      files.set(key, file);
      update(key, { status: "waiting", note: undefined });
      startWaiting();
    },

    /** Stops an upload and removes the parts that are already stored. */
    cancel(key: string) {
      const upload = find(key);
      running.get(key)?.abort();
      files.delete(key);
      store.setState(({ uploads }) => ({ uploads: uploads.filter((other) => other.key !== key) }));
      remember();
      // If this fails, the parts stay in Telegram without a file. The next upload is not affected.
      if (upload?.sessionId && upload.status !== "done") transport.deleteSession(upload.sessionId).catch(() => {});
    },

    clearFinished() {
      store.setState(({ uploads }) => ({ uploads: uploads.filter(({ status }) => status !== "done") }));
    },

    /** Shows uploads that an earlier page did not finish. */
    async restore(saved: Upload[]) {
      const unfinished = await Promise.all(
        saved.map(async (upload) => {
          try {
            const session = await transport.getSession(upload.sessionId!);
            return !session.fileId && session.status !== "COMPLETED";
          } catch (error) {
            return statusOf(error) !== 404;
          }
        }),
      );
      const uploads = saved
        .filter((_, index) => unfinished[index])
        .map((upload): Upload => ({
          ...upload, key: `upload-${++lastKey}`, status: "interrupted", part: undefined, pausing: false, note: undefined,
        }));
      store.setState((state) => ({ uploads: [...uploads, ...state.uploads] }));
      remember();
    },
  };
}

export type UploadQueue = ReturnType<typeof createUploadQueue>;
