import { getConfig } from "../config/config.js";
import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
/** For a file an older version stored as .gz, the details of the file that was uploaded. Otherwise null. */
export function packedOriginal(file) {
    const plan = file.uploadSession?.plan;
    const original = plan?.originalMetadata;
    const isPacked = plan?.compression?.algorithm === "gzip" && original?.name && file.name === `${original.name}.gz`;
    return isPacked ? original : null;
}
const FILES_PER_PAGE = 200;
class ApiClient {
    getHeaders() {
        const config = getConfig();
        const headers = {};
        if (config.token) {
            headers["Authorization"] = `Bearer ${config.token}`;
        }
        return headers;
    }
    getApiUrl(endpoint) {
        const config = getConfig();
        // Ensure no double slashes
        const base = config.apiUrl.endsWith("/") ? config.apiUrl.slice(0, -1) : config.apiUrl;
        const sub = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
        return `${base}${sub}`;
    }
    /** Sends a request and turns an error response into a readable error. */
    async request(endpoint, method = "GET", body) {
        const res = await fetch(this.getApiUrl(endpoint), {
            method,
            headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...this.getHeaders() },
            body,
        });
        if (!res.ok) {
            const details = await res.json().catch(() => ({}));
            throw new Error(details.error || `Request failed (HTTP ${res.status})`);
        }
        return res;
    }
    /** Lists every file in a folder, or in the whole vault. Throws rather than return a partial list. */
    async listFiles(folderId) {
        const files = new Map();
        for (let page = 1;; page++) {
            const query = new URLSearchParams({ page: String(page), limit: String(FILES_PER_PAGE), ...(folderId && { folderId }) });
            const { files: batch, pagination } = await (await this.request(`/files?${query}`)).json();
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
    async getFile(id) {
        return (await this.request(`/files/${encodeURIComponent(id)}`)).json();
    }
    /** Streams a file to disk. */
    async downloadFile(id, destination) {
        const res = await this.request(`/files/${encodeURIComponent(id)}/download`);
        await pipeline(res.body ? Readable.fromWeb(res.body) : Readable.from([]), fs.createWriteStream(destination));
    }
    /** Slow work answers 200 early to keep the connection open, so a failure can also be in the body. */
    async slowRequest(endpoint, body) {
        const result = await (await this.request(endpoint, "POST", body)).json();
        if (result.error)
            throw new Error(result.error);
        return result;
    }
    async checkFiles(ids, deep = false) {
        return this.slowRequest("/files/check", JSON.stringify({ ids, deep }));
    }
    async repairFile(id) {
        return this.slowRequest(`/files/${encodeURIComponent(id)}/repair`);
    }
    async exportIndex() {
        return (await this.request("/index")).text();
    }
    async importIndex(index) {
        return (await this.request("/index", "POST", index)).json();
    }
    /**
     * Verifies connection and checks auth status.
     */
    async checkStatus() {
        const url = this.getApiUrl("/auth/status");
        const res = await fetch(url, {
            headers: this.getHeaders(),
        });
        if (!res.ok) {
            throw new Error(`Server returned HTTP ${res.status}: ${res.statusText}`);
        }
        return res.json();
    }
    async createSession(fileName, size, mimeType, folderId, checksum, artifactMetadata) {
        const url = this.getApiUrl("/uploads/sessions");
        const res = await fetch(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.getHeaders(),
            },
            body: JSON.stringify({ fileName, size, mimeType, folderId, checksum, artifactMetadata }),
        });
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.error || `Failed to create session (HTTP ${res.status})`);
        }
        return res.json();
    }
    /**
     * Gets session status and details.
     */
    async getSession(id) {
        const url = this.getApiUrl(`/uploads/sessions/${id}`);
        const res = await fetch(url, {
            headers: this.getHeaders(),
        });
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.error || `Failed to retrieve session (HTTP ${res.status})`);
        }
        return res.json();
    }
    /**
     * Lists recent upload sessions.
     */
    async listSessions() {
        const url = this.getApiUrl("/uploads/sessions");
        const res = await fetch(url, {
            headers: this.getHeaders(),
        });
        if (!res.ok) {
            throw new Error(`Failed to list sessions (HTTP ${res.status})`);
        }
        return res.json();
    }
    async uploadFile(filePath, folderId, sessionId, artifactMetadata, customFileName) {
        const absolutePath = path.resolve(filePath);
        if (!fs.existsSync(absolutePath)) {
            throw new Error(`File not found: ${filePath}`);
        }
        const stats = fs.statSync(absolutePath);
        const fileName = customFileName || path.basename(absolutePath);
        const fileBuffer = fs.readFileSync(absolutePath);
        const blob = new Blob([fileBuffer]);
        const formData = new FormData();
        formData.append("file", blob, fileName);
        if (folderId) {
            formData.append("folderId", folderId);
        }
        if (sessionId) {
            formData.append("sessionId", sessionId);
        }
        if (artifactMetadata) {
            formData.append("artifactMetadata", JSON.stringify(artifactMetadata));
        }
        const url = this.getApiUrl("/uploads");
        const res = await fetch(url, {
            method: "POST",
            headers: this.getHeaders(),
            body: formData,
        });
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.error || `Upload failed (HTTP ${res.status})`);
        }
        return res.json();
    }
    /**
     * Uploads a specific chunk of a session with integrity header.
     */
    async uploadChunk(sessionId, index, buffer, checksum) {
        const formData = new FormData();
        const blob = new Blob([buffer]);
        formData.append("chunk", blob, `part-${index}`);
        const url = this.getApiUrl(`/uploads/sessions/${sessionId}/chunks/${index}`);
        const res = await fetch(url, {
            method: "POST",
            headers: {
                "x-chunk-checksum": checksum,
                ...this.getHeaders(),
            },
            body: formData,
        });
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.error || `Chunk ${index} upload failed (HTTP ${res.status})`);
        }
        return res.json();
    }
    /**
     * Verifies and completes a chunked upload session.
     */
    async verifySession(sessionId) {
        const url = this.getApiUrl(`/uploads/sessions/${sessionId}/verify`);
        const res = await fetch(url, {
            method: "POST",
            headers: this.getHeaders(),
        });
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.error || `Session verification failed (HTTP ${res.status})`);
        }
        return res.json();
    }
    /**
     * Retrieves all grouped developer projects.
     */
    async getProjects() {
        const url = this.getApiUrl("/artifacts/projects");
        const res = await fetch(url, {
            headers: this.getHeaders(),
        });
        if (!res.ok) {
            throw new Error(`Failed to fetch projects (HTTP ${res.status})`);
        }
        return res.json();
    }
    /**
     * Retrieves all versions for a project.
     */
    async getProjectVersions(projectName) {
        const url = this.getApiUrl(`/artifacts/projects/${encodeURIComponent(projectName)}/versions`);
        const res = await fetch(url, {
            headers: this.getHeaders(),
        });
        if (!res.ok) {
            throw new Error(`Failed to fetch project versions (HTTP ${res.status})`);
        }
        return res.json();
    }
    /**
     * Retrieves tags summary.
     */
    async getArtifactTags() {
        const url = this.getApiUrl("/artifacts/tags");
        const res = await fetch(url, {
            headers: this.getHeaders(),
        });
        if (!res.ok) {
            throw new Error(`Failed to fetch tags (HTTP ${res.status})`);
        }
        return res.json();
    }
    /**
     * Gets a folder details including its files.
     */
    async getFolder(folderId) {
        const url = this.getApiUrl(`/folders/${folderId}`);
        const res = await fetch(url, {
            headers: this.getHeaders(),
        });
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.error || `Failed to retrieve folder details (HTTP ${res.status})`);
        }
        return res.json();
    }
    /**
     * Creates a new folder.
     */
    async createFolder(name) {
        const url = this.getApiUrl("/folders");
        const res = await fetch(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...this.getHeaders(),
            },
            body: JSON.stringify({ name }),
        });
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.error || `Failed to create folder (HTTP ${res.status})`);
        }
        return res.json();
    }
    /**
     * Lists all folders.
     */
    async listFolders() {
        const url = this.getApiUrl("/folders");
        const res = await fetch(url, {
            headers: this.getHeaders(),
        });
        if (!res.ok) {
            throw new Error(`Failed to list folders (HTTP ${res.status})`);
        }
        return res.json();
    }
    /**
     * Deletes a remote file by ID.
     */
    async deleteFile(fileId) {
        const url = this.getApiUrl(`/files/${fileId}`);
        const res = await fetch(url, {
            method: "DELETE",
            headers: this.getHeaders(),
        });
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.error || `Failed to delete file (HTTP ${res.status})`);
        }
        return res.json();
    }
}
export const api = new ApiClient();
