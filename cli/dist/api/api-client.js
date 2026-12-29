import fs from "fs";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { getConfig } from "../config/config.js";
/** For a file an older version stored as .gz, the details of the file that was uploaded. Otherwise null. */
export function packedOriginal(file) {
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
const CONNECTION_PROBLEMS = {
    ECONNREFUSED: "nothing is running there. Start the server, or check the address with: fylo config get apiUrl",
    ENOTFOUND: "there is no such address. Check it with: fylo config get apiUrl",
    ERR_INVALID_URL: "this is not a valid address. Change it with: fylo config set apiUrl <address>",
    ECONNRESET: "the connection was cut off",
    UND_ERR_SOCKET: "the connection was cut off",
    UND_ERR_HEADERS_TIMEOUT: "it took longer than 5 minutes to answer",
};
/** The server understood the request and refused it. */
class ApiError extends Error {
    status;
    code;
    constructor(status, message, code) {
        super(message);
        this.status = status;
        this.code = code;
    }
}
class ConnectionError extends Error {
}
const wait = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const url = (endpoint) => `${getConfig().apiUrl.replace(/\/+$/, "")}${endpoint}`;
const id = encodeURIComponent;
const notFylo = (response) => new ApiError(response.status, `${response.url} did not answer like a Fylo server. The address must end in /api`);
async function readError(response) {
    const body = await response.json().catch(() => null);
    if (body?.code === "ACCESS_TOKEN_REQUIRED") {
        return new ApiError(401, `${url("")} refused the access token. Run "fylo login", or check FYLO_TOKEN and FYLO_API_KEY`);
    }
    if (body?.error)
        return new ApiError(response.status, body.error, body.code);
    if (response.status === 404)
        return notFylo(response);
    const message = `${response.url} answered with HTTP ${response.status}`;
    return RETRY_STATUSES.includes(response.status) ? new ConnectionError(message) : new ApiError(response.status, message);
}
async function readJson(response) {
    const text = await response.text();
    try {
        return JSON.parse(text);
    }
    catch {
        throw notFylo(response);
    }
}
class ApiClient {
    /** Whether the server has answered. Until then it is more likely to be off than restarting, so waiting is no use. */
    isReachable = false;
    /** Sends a request, waits out short interruptions, and turns any failure into a readable error. */
    async request(endpoint, options = {}) {
        const delays = options.repeatable === false ? [] : this.isReachable ? RETRY_DELAYS_S : RETRY_DELAYS_S.slice(0, 1);
        for (let attempt = 0;; attempt++) {
            try {
                return await this.send(endpoint, options);
            }
            catch (error) {
                if (!(error instanceof ConnectionError))
                    throw error;
                if (attempt >= delays.length) {
                    this.isReachable = false;
                    throw error;
                }
                await wait(delays[attempt]);
            }
        }
    }
    async send(endpoint, { method = "GET", json, body, headers, token, read = readJson }) {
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
            if (!response.ok)
                throw await readError(response);
            this.isReachable = true;
            return await read(response);
        }
        catch (error) {
            // fetch reports every network problem as "fetch failed" or "terminated", with the reason in its cause
            if (!(error instanceof TypeError) || !error.cause)
                throw error;
            const { code, message } = error.cause;
            throw new ConnectionError(`Can't reach ${url("")}: ${CONNECTION_PROBLEMS[code ?? ""] ?? code ?? message}`);
        }
    }
    /** Slow work answers 200 early to keep the connection open, so a failure can also be in the body. */
    async slowRequest(endpoint, options) {
        const result = await this.request(endpoint, { method: "POST", ...options });
        if (result.error)
            throw Object.assign(new Error(result.error), { code: result.code });
        return result;
    }
    checkStatus(token) {
        return this.request("/auth/status", { token });
    }
    /** Lists the files that match, or every file in the vault. Throws rather than return a partial list. */
    async listFiles(filter = {}) {
        const given = Object.entries(filter).filter((entry) => Boolean(entry[1]));
        const files = new Map();
        for (let page = 1;; page++) {
            const query = new URLSearchParams([...given, ["page", String(page)], ["limit", String(FILES_PER_PAGE)]]);
            const { files: batch, pagination } = await this.request(`/files?${query}`);
            for (const file of batch)
                files.set(file.id, file);
            if (page >= pagination.totalPages) {
                if (files.size !== pagination.total) {
                    throw new Error("The vault changed while its files were being listed. Try again");
                }
                return [...files.values()];
            }
        }
    }
    searchFiles(query, limit, folderId) {
        return this.request(`/files/search?${new URLSearchParams({ query, limit: String(limit), ...(folderId && { folderId }) })}`);
    }
    getFile(fileId) {
        return this.request(`/files/${id(fileId)}`);
    }
    /** Streams a file to disk. */
    downloadFile(fileId, destination) {
        return this.request(`/files/${id(fileId)}/download`, {
            read: (response) => pipeline(response.body ? Readable.fromWeb(response.body) : Readable.from([]), fs.createWriteStream(destination)),
        });
    }
    /** Moves a file to the trash. Succeeds if it is already gone, for example because the answer to an earlier try was lost. */
    async deleteFile(fileId, { permanent = false } = {}) {
        await this.request(`/files/${id(fileId)}${permanent ? "?permanent=true" : ""}`, { method: "DELETE" }).catch((error) => {
            if (!(error instanceof ApiError && error.status === 404))
                throw error;
        });
    }
    async listTrash() {
        const { nextPage, ...trash } = await this.request("/trash?limit=200");
        for (let page = nextPage; page;) {
            const more = await this.request(`/trash?limit=200&page=${page}`);
            trash.files.push(...more.files);
            page = more.nextPage;
        }
        return trash;
    }
    restoreFromTrash(selection) {
        return this.slowRequest("/trash/restore", { json: selection, repeatable: false });
    }
    emptyTrash() {
        return this.slowRequest("/trash", { method: "DELETE", repeatable: false });
    }
    checkFiles(ids, deep = false) {
        return this.slowRequest("/files/check", { json: { ids, deep } });
    }
    repairFile(fileId) {
        return this.slowRequest(`/files/${id(fileId)}/repair`, { repeatable: false });
    }
    exportIndex() {
        return this.request("/index", { read: (response) => response.text() });
    }
    importIndex(index) {
        return this.slowRequest("/index", { body: index, headers: { "Content-Type": "application/json" }, repeatable: false });
    }
    /** Saves a copy of the index in Telegram now. */
    backUpIndex() {
        return this.slowRequest("/index/backup", { repeatable: false });
    }
    listIndexBackups() {
        return this.request("/index/backups");
    }
    restoreIndexBackup(backupId, password) {
        return this.slowRequest(`/index/backups/${backupId}/restore`, { json: { password }, repeatable: false });
    }
    createSession(details) {
        return this.request("/uploads/sessions", { method: "POST", json: details });
    }
    getSession(sessionId) {
        return this.request(`/uploads/sessions/${id(sessionId)}`);
    }
    listSessions(filter = {}) {
        return this.request(`/uploads/sessions?${new URLSearchParams(filter)}`);
    }
    /** Drops an upload that will not be finished, with the parts that were already stored. */
    deleteSession(sessionId) {
        return this.request(`/uploads/sessions/${id(sessionId)}`, { method: "DELETE" });
    }
    /** Sends a whole file. The server stores a session's file only once, so this can be repeated. */
    uploadFile(session, content) {
        const body = new FormData();
        body.append("sessionId", session.id);
        body.append("file", new Blob([content]), session.fileName);
        return this.request("/uploads", { method: "POST", body });
    }
    async uploadPart(sessionId, index, content, checksum) {
        const body = new FormData();
        body.append("chunk", new Blob([content]), `part-${index}`);
        await this.request(`/uploads/sessions/${id(sessionId)}/chunks/${index}`, { method: "POST", body, headers: { "x-chunk-checksum": checksum } });
    }
    /** Turns the parts of a large file into a file. */
    completeSession(sessionId) {
        return this.request(`/uploads/sessions/${id(sessionId)}/verify`, { method: "POST" });
    }
    listFolders() {
        return this.request("/folders");
    }
    getFolder(folderId) {
        return this.request(`/folders/${id(folderId)}`);
    }
    /** Asks the server to reuse a folder with this name, in case another machine creates it at the same moment. */
    createFolder(name) {
        return this.request("/folders", { method: "POST", json: { name, reuse: true } });
    }
    createShareLink(details) {
        return this.request("/share", { method: "POST", json: details, repeatable: false });
    }
    listShareLinks(fileId) {
        return this.request(`/share?${new URLSearchParams(fileId ? { fileId } : {})}`);
    }
    async deleteShareLink(linkId) {
        await this.request(`/share/${id(linkId)}`, { method: "DELETE" });
    }
    getProjects() {
        return this.request("/artifacts/projects");
    }
    getProjectVersions(projectName) {
        return this.request(`/artifacts/projects/${id(projectName)}/versions`);
    }
    getArtifactTags() {
        return this.request("/artifacts/tags");
    }
}
export const api = new ApiClient();
