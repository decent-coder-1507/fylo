import fs from "fs";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { getConfig } from "../config/config.js";
import { ArtifactMetadata } from "../utils/artifact.js";

/** One part of a large file. The server keeps the SHA-256 of each part it has stored. */
export interface UploadPart {
    index: number;
    offset: number;
    size: number;
    status: string;
    checksum?: string;
}

export interface UploadSession {
    id: string;
    fileName: string;
    size: number;
    folderId?: string | null;
    status: string;
    checksum?: string | null;
    isChunked: boolean;
    totalChunks: number;
    plan?: { chunks?: UploadPart[] } | null;
    deduplicated: boolean;
    fileId?: string | null;
    createdAt: string;
}

export interface RemoteFile {
    id: string;
    name: string;
    size: number | null;
    checksum?: string | null;
    folderId: string | null;
    folder?: { name: string } | null;
    createdAt: string;
    projectName?: string | null;
    projectVersion?: string | null;
    tags?: string[];
    deduplicated?: boolean;
    uploadSession?: { plan?: any } | null;
}

export interface Folder {
    id: string;
    name: string;
    _count?: { files: number };
}

export interface FileCheck {
    id: string;
    name: string;
    folder: string | null;
    status: "ok" | "unverified" | "compressed" | "missing" | "damaged";
    detail?: string;
}

/** What was deleted, and is kept for a while. */
export interface Trash {
    days: number;
    folders: { id: string; name: string; deletedAt: string; fileCount: number; bytes: number }[];
    files: { id: string; path: string; size: number | null; deletedAt: string; folder: { id: string; name: string } | null }[];
}

/** A copy of the index that a server saved in Telegram. */
export interface IndexBackup {
    id: number;
    createdAt: string;
    files: number;
    size: number;
    encrypted: boolean;
    /** Made by the database that is in use now, so it has nothing that is missing from it. */
    fromThisDatabase: boolean;
}

export interface ImportResult {
    added: { files: number; folders: number };
    skipped: { files: number; folders: number };
    /** How many of the added files are not in Telegram. Null if there were too many to check. */
    missing: number | null;
}

/** With its old name, if another one has that by now. */
export interface Restored {
    id: string;
    name: string;
    oldName?: string;
}

export interface ShareLink {
    id: string;
    fileId: string;
    shareUrl: string;
    expiresAt: string | null;
    maxUses: number | null;
    useCount: number;
    file?: { name: string };
}

/** For a file an older version stored as .gz, the details of the file that was uploaded. Otherwise null. */
export function packedOriginal(file: RemoteFile): { name: string; size: number; checksum?: string } | null {
    const plan = file.uploadSession?.plan;
    const original = plan?.originalMetadata;
    const isPacked = plan?.compression?.algorithm === "gzip" && original?.name && file.name === `${original.name}.gz`;
    return isPacked ? original : null;
}

const FILES_PER_PAGE = 200;
/** Long enough for a server to restart. */
const RETRY_DELAYS_S = [1, 2, 4, 8, 16];
/** A proxy's way of saying that the server is away or slow. 524 is Cloudflare's version of 504. */
const RETRY_STATUSES = [502, 503, 504, 524];

const CONNECTION_PROBLEMS: Record<string, string> = {
    ECONNREFUSED: "nothing is running there. Start the server, or check the address with: fylo config get apiUrl",
    ENOTFOUND: "there is no such address. Check it with: fylo config get apiUrl",
    ERR_INVALID_URL: "this is not a valid address. Change it with: fylo config set apiUrl <address>",
    ECONNRESET: "the connection was cut off",
    UND_ERR_SOCKET: "the connection was cut off",
    UND_ERR_HEADERS_TIMEOUT: "it took longer than 5 minutes to answer",
};

/** The server understood the request and refused it. */
class ApiError extends Error {
    constructor(public readonly status: number, message: string, public readonly code?: string) {
        super(message);
    }
}

class ConnectionError extends Error {}

const wait = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const url = (endpoint: string) => `${getConfig().apiUrl.replace(/\/+$/, "")}${endpoint}`;
const id = encodeURIComponent;

const notFylo = (response: Response) =>
    new ApiError(response.status, `${response.url} did not answer like a Fylo server. The address must end in /api`);

async function readError(response: Response): Promise<Error> {
    const body = await response.json().catch(() => null) as { error?: string; code?: string } | null;
    if (body?.code === "ACCESS_TOKEN_REQUIRED") {
        return new ApiError(401, `${url("")} refused the access token. Run "fylo login", or check FYLO_TOKEN and FYLO_API_KEY`);
    }
    if (body?.error) return new ApiError(response.status, body.error, body.code);
    if (response.status === 404) return notFylo(response);
    const message = `${response.url} answered with HTTP ${response.status}`;
    return RETRY_STATUSES.includes(response.status) ? new ConnectionError(message) : new ApiError(response.status, message);
}

async function readJson(response: Response): Promise<any> {
    const text = await response.text();
    try {
        return JSON.parse(text);
    } catch {
        throw notFylo(response);
    }
}

interface RequestOptions<T> {
    method?: string;
    json?: unknown;
    body?: string | FormData;
    headers?: Record<string, string>;
    token?: string;
    read?: (response: Response) => Promise<T>;
    /** Set to false when sending the request twice could do its work twice. */
    repeatable?: boolean;
}

class ApiClient {
    /** Whether the server has answered. Until then it is more likely to be off than restarting, so waiting is no use. */
    private isReachable = false;

    /** Sends a request, waits out short interruptions, and turns any failure into a readable error. */
    private async request<T = any>(endpoint: string, options: RequestOptions<T> = {}): Promise<T> {
        const delays = options.repeatable === false ? [] : this.isReachable ? RETRY_DELAYS_S : RETRY_DELAYS_S.slice(0, 1);
        for (let attempt = 0; ; attempt++) {
            try {
                return await this.send(endpoint, options);
            } catch (error) {
                if (!(error instanceof ConnectionError)) throw error;
                if (attempt >= delays.length) {
                    this.isReachable = false;
                    throw error;
                }
                await wait(delays[attempt]);
            }
        }
    }

    private async send<T>(endpoint: string, { method = "GET", json, body, headers, token, read = readJson }: RequestOptions<T>): Promise<T> {
        const accessToken = token ?? getConfig().token;
        try {
            const response = await fetch(url(endpoint), {
                method,
                headers: {
                    ...(json !== undefined && { "Content-Type": "application/json" }),
                    ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
                    ...headers,
                },
                body: json === undefined ? body : JSON.stringify(json),
            });
            if (!response.ok) throw await readError(response);
            this.isReachable = true;
            return await read(response);
        } catch (error: any) {
            // fetch reports every network problem as "fetch failed" or "terminated", with the reason in its cause
            if (!(error instanceof TypeError) || !error.cause) throw error;
            const { code, message } = error.cause as { code?: string; message?: string };
            throw new ConnectionError(`Can't reach ${url("")}: ${CONNECTION_PROBLEMS[code ?? ""] ?? code ?? message}`);
        }
    }

    /** Slow work answers 200 early to keep the connection open, so a failure can also be in the body. */
    private async slowRequest(endpoint: string, options: RequestOptions<any>): Promise<any> {
        const result = await this.request(endpoint, { method: "POST", ...options });
        if (result.error) throw Object.assign(new Error(result.error), { code: result.code });
        return result;
    }

    public checkStatus(token?: string): Promise<{ authenticated: boolean; status: string }> {
        return this.request("/auth/status", { token });
    }

    /** Lists the files that match, or every file in the vault. Throws rather than return a partial list. */
    public async listFiles(filter: Record<string, string | undefined> = {}): Promise<RemoteFile[]> {
        const given = Object.entries(filter).filter((entry): entry is [string, string] => Boolean(entry[1]));
        const files = new Map<string, RemoteFile>();
        for (let page = 1; ; page++) {
            const query = new URLSearchParams([...given, ["page", String(page)], ["limit", String(FILES_PER_PAGE)]]);
            const { files: batch, pagination } = await this.request(`/files?${query}`);
            for (const file of batch) files.set(file.id, file);
            if (page >= pagination.totalPages) {
                if (files.size !== pagination.total) {
                    throw new Error("The vault changed while its files were being listed. Try again");
                }
                return [...files.values()];
            }
        }
    }

    public searchFiles(query: string, limit: number, folderId?: string): Promise<{ files: RemoteFile[]; mode: string }> {
        return this.request(`/files/search?${new URLSearchParams({ query, limit: String(limit), ...(folderId && { folderId }) })}`);
    }

    public getFile(fileId: string): Promise<RemoteFile> {
        return this.request(`/files/${id(fileId)}`);
    }

    /** Streams a file to disk. */
    public downloadFile(fileId: string, destination: string): Promise<void> {
        return this.request(`/files/${id(fileId)}/download`, {
            read: (response) => pipeline(response.body ? Readable.fromWeb(response.body as any) : Readable.from([]), fs.createWriteStream(destination)),
        });
    }

    /** Moves a file to the trash. Succeeds if it is already gone, for example because the answer to an earlier try was lost. */
    public async deleteFile(fileId: string, { permanent = false } = {}): Promise<void> {
        await this.request(`/files/${id(fileId)}${permanent ? "?permanent=true" : ""}`, { method: "DELETE" }).catch((error) => {
            if (!(error instanceof ApiError && error.status === 404)) throw error;
        });
    }

    public async listTrash(): Promise<Trash> {
        const { nextPage, ...trash } = await this.request("/trash?limit=200");
        for (let page = nextPage; page;) {
            const more = await this.request(`/trash?limit=200&page=${page}`);
            trash.files.push(...more.files);
            page = more.nextPage;
        }
        return trash;
    }

    public restoreFromTrash(selection: { files: string[]; folders: string[] }): Promise<{ files: Restored[]; folders: Restored[] }> {
        return this.slowRequest("/trash/restore", { json: selection, repeatable: false });
    }

    public emptyTrash(): Promise<{ deleted: number; failed: number; reason?: string }> {
        return this.slowRequest("/trash", { method: "DELETE", repeatable: false });
    }

    public checkFiles(ids: string[], deep = false): Promise<FileCheck[]> {
        return this.slowRequest("/files/check", { json: { ids, deep } });
    }

    public repairFile(fileId: string): Promise<FileCheck> {
        return this.slowRequest(`/files/${id(fileId)}/repair`, { repeatable: false });
    }

    public exportIndex(): Promise<string> {
        return this.request("/index", { read: (response) => response.text() });
    }

    public importIndex(index: string): Promise<ImportResult> {
        return this.slowRequest("/index", { body: index, headers: { "Content-Type": "application/json" }, repeatable: false });
    }

    /** Saves a copy of the index in Telegram now. */
    public backUpIndex(): Promise<{ newest: Omit<IndexBackup, "id" | "fromThisDatabase"> & { folders: number } }> {
        return this.slowRequest("/index/backup", { repeatable: false });
    }

    public listIndexBackups(): Promise<IndexBackup[]> {
        return this.request("/index/backups");
    }

    public restoreIndexBackup(backupId: number, password?: string): Promise<ImportResult> {
        return this.slowRequest(`/index/backups/${backupId}/restore`, { json: { password }, repeatable: false });
    }

    public createSession(details: {
        fileName: string; size: number; folderId?: string; checksum: string; artifactMetadata: ArtifactMetadata;
    }): Promise<UploadSession> {
        return this.request("/uploads/sessions", { method: "POST", json: details });
    }

    public getSession(sessionId: string): Promise<UploadSession> {
        return this.request(`/uploads/sessions/${id(sessionId)}`);
    }

    public listSessions(filter: Record<string, string> = {}): Promise<UploadSession[]> {
        return this.request(`/uploads/sessions?${new URLSearchParams(filter)}`);
    }

    /** Drops an upload that will not be finished, with the parts that were already stored. */
    public deleteSession(sessionId: string): Promise<void> {
        return this.request(`/uploads/sessions/${id(sessionId)}`, { method: "DELETE" });
    }

    /** Sends a whole file. The server stores a session's file only once, so this can be repeated. */
    public uploadFile(session: UploadSession, content: Buffer): Promise<RemoteFile> {
        const body = new FormData();
        body.append("sessionId", session.id);
        body.append("file", new Blob([content as BlobPart]), session.fileName);
        return this.request("/uploads", { method: "POST", body });
    }

    public async uploadPart(sessionId: string, index: number, content: Buffer, checksum: string): Promise<void> {
        const body = new FormData();
        body.append("chunk", new Blob([content as BlobPart]), `part-${index}`);
        await this.request(`/uploads/sessions/${id(sessionId)}/chunks/${index}`, { method: "POST", body, headers: { "x-chunk-checksum": checksum } });
    }

    /** Turns the parts of a large file into a file. */
    public completeSession(sessionId: string): Promise<RemoteFile> {
        return this.request(`/uploads/sessions/${id(sessionId)}/verify`, { method: "POST" });
    }

    public listFolders(): Promise<Folder[]> {
        return this.request("/folders");
    }

    public getFolder(folderId: string): Promise<Folder & { files: RemoteFile[] }> {
        return this.request(`/folders/${id(folderId)}`);
    }

    /** Asks the server to reuse a folder with this name, in case another machine creates it at the same moment. */
    public createFolder(name: string): Promise<Folder> {
        return this.request("/folders", { method: "POST", json: { name, reuse: true } });
    }

    public createShareLink(details: { fileId: string; expiresInHours?: number; maxUses?: number }): Promise<ShareLink> {
        return this.request("/share", { method: "POST", json: details, repeatable: false });
    }

    public listShareLinks(fileId?: string): Promise<ShareLink[]> {
        return this.request(`/share?${new URLSearchParams(fileId ? { fileId } : {})}`);
    }

    public async deleteShareLink(linkId: string): Promise<void> {
        await this.request(`/share/${id(linkId)}`, { method: "DELETE" });
    }

    public getProjects(): Promise<any[]> {
        return this.request("/artifacts/projects");
    }

    public getProjectVersions(projectName: string): Promise<any[]> {
        return this.request(`/artifacts/projects/${id(projectName)}/versions`);
    }

    public getArtifactTags(): Promise<{ name: string; count: number }[]> {
        return this.request("/artifacts/tags");
    }
}

export const api = new ApiClient();
