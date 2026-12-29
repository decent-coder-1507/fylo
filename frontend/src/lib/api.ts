import axios, { isAxiosError } from "axios";
import { getAccessToken, setAccessToken } from "@/lib/access-token";
import { splitPath } from "@/lib/format";

export const api = axios.create({
  // A built web app is normally served by the Fylo server itself, so the API is at the same address
  baseURL:
    process.env.NEXT_PUBLIC_API_URL || (process.env.NODE_ENV === "production" ? "/api" : "http://localhost:5000/api"),
});

api.interceptors.request.use((config) => {
  const token = getAccessToken();
  if (token && !config.headers.Authorization) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Forget the saved token once the server rejects it, which brings the unlock screen back.
// Requests that were sent with an older token are ignored.
api.interceptors.response.use(undefined, (error) => {
  const rejected = error.response?.data?.code === "ACCESS_TOKEN_REQUIRED";
  if (rejected && error.config?.headers?.Authorization === `Bearer ${getAccessToken()}`) {
    setAccessToken(null);
  }
  return Promise.reject(error);
});

/** The API answers with paths such as /api/files/…, which may be on another address during development. */
const absoluteUrl = (path: string) => new URL(path, new URL(api.defaults.baseURL!, window.location.href)).href;

export const isNotFound = (error: unknown) => isAxiosError(error) && error.response?.status === 404;

export interface FolderSummary {
  id: string;
  name: string;
  createdAt: string;
  _count: { files: number };
}

export interface FolderDetails {
  id: string;
  name: string;
  createdAt: string;
  fileCount: number;
  bytes: number;
}

export interface FileSummary {
  id: string;
  name: string;
  /** The whole stored name. `fylo sync` keeps the relative path in it. */
  path: string;
  folder: { id: string; name: string } | null;
  size: number | null;
  mimeType: string | null;
  createdAt: string;
  projectName: string | null;
  projectVersion: string | null;
  commitHash: string | null;
  branchName: string | null;
  buildEnv: string | null;
  tags: string[];
}

export interface FileDetails extends FileSummary {
  checksum: string | null;
  uploaderName: string | null;
}

export interface Subfolder {
  name: string;
  path: string;
  fileCount: number;
  bytes: number;
  changedAt: string;
}

export type SortKey = "name" | "size" | "date";
export type SortDirection = "asc" | "desc";

export interface Entries {
  /** Only in the first page */
  folders?: Subfolder[];
  items: FileSummary[];
  total: number;
  totalBytes: number;
  nextCursor: string | null;
}

export type TelegramState = "connecting" | "connected" | "waiting_code" | "waiting_password" | "signed_out" | "error";

export interface ServerStatus {
  version: string;
  telegram: {
    state: TelegramState;
    user?: { firstName?: string | null; lastName?: string | null; username?: string | null; phone?: string | null } | null;
    error?: string;
  };
  ai: { enabled: boolean };
  limits: { maxFileBytes: number; partBytes: number };
  /** Changes whenever a file or folder does */
  revision: string;
}

export interface SignInStatus {
  authenticated: boolean;
  status: "idle" | "waiting_code" | "waiting_password" | "authenticated" | "error";
  error?: string;
}

export interface Overview {
  totals: { folders: number; files: number; bytes: number };
  recentFiles: FileSummary[];
}

export interface SearchAnswer {
  files: (FileSummary & { searchScore: number })[];
  /** "keyword" when the search by meaning was left out or was not possible */
  mode: "keyword" | "semantic" | "hybrid";
}

export type JobStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED" | "SKIPPED";

export interface Preview {
  status: JobStatus;
  error: string | null;
  attempts: number;
  maxAttempts: number;
  /** Set when there is an image of the first page, or a version of the image that browsers can show */
  thumbnailUrl: string | null;
  previewUrl: string | null;
  metadata: { pageCount?: number; width?: number; height?: number } | null;
  aiProcessing: {
    status: JobStatus;
    summary: string | null;
    suggestedTags: string[];
    result: { category?: string; programmingLanguage?: string } | null;
    error: string | null;
  } | null;
}

export interface TextContent {
  type: "markdown" | "json" | "code" | "text";
  content: string;
  isTruncated: boolean;
  size: number | null;
}

export interface Answer {
  answer: string;
  confidence: "high" | "medium" | "low" | "none";
  citations: { fileId: string; fileName: string; snippet: string }[];
}

export interface ShareLink {
  id: string;
  token: string;
  shareUrl: string;
  createdAt: string;
  expiresAt: string | null;
  maxUses: number | null;
  useCount: number;
  file: { id: string; name: string; size: number | null };
}

export interface SharedFile {
  name: string;
  size: number | null;
  expiresAt: string | null;
  maxUses: number | null;
  useCount: number;
  downloadUrl: string;
}

/** What was deleted, and is kept for a while */
export interface Trash {
  days: number;
  folders: { id: string; name: string; deletedAt: string; fileCount: number; bytes: number }[];
  files: (FileSummary & { deletedAt: string })[];
  nextPage: number | null;
}

export interface TrashSelection {
  files: string[];
  folders: string[];
}

export interface DeleteResult {
  deleted: number;
  failed: number;
  /** Why the last of the failed ones could not be deleted */
  reason?: string;
}

/** What the server knows about its own copies of the index in Telegram */
export interface BackupState {
  newest: { createdAt: string; files: number; folders: number; size: number; encrypted: boolean } | null;
  willEncrypt: boolean;
  /** Why the last try failed */
  problem: string | null;
}

export interface IndexBackup {
  id: number;
  createdAt: string;
  files: number;
  size: number;
  encrypted: boolean;
  /** Made by the database that is in use now, so it has nothing that is missing from it */
  fromThisDatabase: boolean;
}

export interface ImportResult {
  added: { folders: number; files: number };
  skipped: { folders: number; files: number };
  /** How many of the added files are not in Telegram. Null if there were too many to check */
  missing: number | null;
}

/** With its old name, if another one has that by now */
export interface Restored {
  id: string;
  name: string;
  oldName?: string;
}

const data = async <T>(request: Promise<{ data: T }>) => (await request).data;

/** Requests that can take minutes are answered with status 200 before the result is known, so a late failure is in the body. */
async function lateData<T extends object>(request: Promise<{ data: T | { error: string } }>): Promise<T> {
  const answer = await data(request);
  if ("error" in answer && typeof answer.error === "string") {
    throw Object.assign(new Error(answer.error), { code: "code" in answer ? answer.code : undefined });
  }
  return answer as T;
}

export const getStatus = () => data<ServerStatus>(api.get("/status", { timeout: 15_000 }));
export const getOverview = () => data<Overview>(api.get("/overview", { params: { recent: 10 } }));

export const getFolders = () => data<FolderSummary[]>(api.get("/folders"));
export const getFolder = (id: string) => data<FolderDetails>(api.get(`/folders/${id}`, { params: { files: false } }));
export const createFolder = (name: string) => data<FolderSummary>(api.post("/folders", { name }));
export const renameFolder = (id: string, name: string) => data<FolderSummary>(api.patch(`/folders/${id}`, { name }));

export interface EntryQuery {
  path: string;
  sort: SortKey;
  dir: SortDirection;
  q: string;
}
export const getEntries = (folderId: string, query: EntryQuery, cursor: string | null, signal?: AbortSignal) =>
  data<Entries>(
    api.get(`/folders/${folderId}/entries`, {
      params: { ...query, q: query.q || undefined, cursor: cursor ?? undefined, limit: 200 },
      signal,
    }),
  );

/** Some answers have only `name`, which is then the whole path. */
const withPath = <T extends { name: string }>(file: T) => ({ ...file, path: file.name, name: splitPath(file.name).name });

export const getFile = async (id: string) => withPath(await data<FileDetails>(api.get(`/files/${id}`)));
export const renameFile = (id: string, path: string) => data<FileSummary>(api.patch(`/files/${id}`, { path }));
/** Compares the file's record with what Telegram holds. */
export async function checkFile(id: string) {
  const [result] = await lateData<{ status: "ok" | "unverified" | "compressed" | "missing" | "damaged"; detail?: string }[]>(
    api.post("/files/check", { ids: [id] }),
  );
  if (!result) throw new Error("This file doesn't exist any more.");
  return result;
}

/** An address that works without the access token for a few minutes, so the browser can fetch the file itself. */
export async function getDownloadUrl(fileId: string, inline = false): Promise<string> {
  const { url } = await data<{ url: string }>(api.post(`/files/${fileId}/download-link`, { inline }));
  return absoluteUrl(url);
}

export async function search(query: string, options: { byMeaning: boolean; limit: number; folderId?: string }, signal?: AbortSignal) {
  const answer = await data<SearchAnswer>(
    api.get("/files/search", {
      params: { query, mode: options.byMeaning ? "hybrid" : "keyword", limit: options.limit, folderId: options.folderId },
      signal,
    }),
  );
  return { ...answer, files: answer.files.map(withPath) };
}

export const getPreview = (id: string) => data<Preview>(api.get(`/files/${id}/preview`));
export const retryPreview = (id: string) => data(api.post(`/files/${id}/preview/retry`));
export const getTextContent = (id: string) => data<TextContent>(api.get(`/files/${id}/preview/content`));
export const getImage = (id: string, kind: "thumbnail" | "content") =>
  data<Blob>(api.get(`/files/${id}/preview/${kind}`, { responseType: "blob" }));
export const retryAi = (id: string) => data(api.post(`/ai/files/${id}/retry`));
export const ask = (query: string, fileId: string) => data<Answer>(api.post("/chat", { query, fileId }));

const MAX_IDS = 1000;

/** The server takes a limited number of IDs at once. */
function* inParts({ files, folders }: TrashSelection): Generator<TrashSelection> {
  for (let start = 0; start < Math.max(files.length, folders.length); start += MAX_IDS) {
    yield { files: files.slice(start, start + MAX_IDS), folders: folders.slice(start, start + MAX_IDS) };
  }
}

export const getTrash = (page: number) => data<Trash>(api.get("/trash", { params: { page, limit: 100 } }));
export async function moveToTrash({ files, folders }: TrashSelection) {
  for (const id of folders) await api.delete(`/folders/${id}`);
  for (const part of inParts({ files, folders: [] })) await api.post("/trash", { files: part.files });
}
export async function restoreFromTrash(selection: TrashSelection) {
  const restored: Restored[] = [];
  for (const part of inParts(selection)) {
    const { files, folders } = await lateData<{ files: Restored[]; folders: Restored[] }>(api.post("/trash/restore", part));
    restored.push(...folders, ...files);
  }
  return restored;
}
export async function deleteFromTrash(selection: TrashSelection) {
  const total: DeleteResult = { deleted: 0, failed: 0 };
  for (const part of inParts(selection)) {
    const { deleted, failed, reason } = await lateData<DeleteResult>(api.post("/trash/delete", part));
    total.deleted += deleted;
    total.failed += failed;
    total.reason = reason ?? total.reason;
  }
  return total;
}
export const emptyTrash = () => lateData<DeleteResult>(api.delete("/trash"));

export const exportIndex = () => data<Blob>(api.get("/index", { responseType: "blob" }));
export const importIndex = (index: unknown) =>
  lateData<ImportResult>(api.post("/index", index));
export const getBackupState = () => data<BackupState>(api.get("/index/backup"));
export const backUpIndex = () => lateData<BackupState>(api.post("/index/backup"));
export const findBackups = () => data<IndexBackup[]>(api.get("/index/backups"));
export const restoreBackup = (id: number, password?: string) =>
  lateData<ImportResult>(api.post(`/index/backups/${id}/restore`, { password }));

export const getShareLinks = (fileId?: string) => data<ShareLink[]>(api.get("/share", { params: { fileId } }));
export const createShareLink = (link: { fileId: string; expiresInHours: number; maxUses?: number }) =>
  data<ShareLink>(api.post("/share", link));
export const deleteShareLink = (id: string) => data(api.delete(`/share/${id}`));
export const getSharedFile = (token: string) => data<SharedFile>(api.get(`/share/${encodeURIComponent(token)}`));

export const sendCode = (phoneNumber: string) => data<SignInStatus>(api.post("/auth/send-code", { phoneNumber }));
export const submitCode = (code: string) => data<SignInStatus>(api.post("/auth/submit-code", { code }));
export const submitPassword = (password: string) => data<SignInStatus>(api.post("/auth/submit-password", { password }));
export const signOutOfTelegram = () => data(api.post("/auth/logout"));
