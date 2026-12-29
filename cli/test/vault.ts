// A small in-memory Fylo server, so tests run the real CLI without Telegram or a database.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { blake3 } from "hash-wasm";

const CLI = fileURLToPath(new URL("../src/bin/fylo.ts", import.meta.url));
const TSX = import.meta.resolve("tsx");
const PART_SIZE = 10 * 1024 * 1024;
export const TOKEN = "token";

export interface StoredFile {
    id: string; name: string; size: number; checksum: string; folderId: string | null; createdAt: string;
    uploadSession: { plan: any } | null; data: Buffer; tags: string[]; [detail: string]: any;
}

/** What happens to a request instead of a normal answer. */
type Trouble = { status: number } | "connection lost" | "answer lost" | undefined;

const defaults = {
    /** Called with requests such as "POST /uploads" before they are handled. */
    disturb: (_request: string): Trouble => undefined,
    onSession: (_details: any) => {},
    onChunk: (_index: number) => {},
    refuseUpload: (_name: string) => false,
    /** Changes what arrives at the server. */
    transfer: (data: Buffer) => data,
    uploadDelay: 0,
    /** Runs when the server is asked to restore from the trash, before it looks. */
    beforeRestore: () => {},
    check: (_ids: string[]): { status?: number; body: any } => ({ body: [] }),
};

export async function createVault() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fylo-cli-test-"));
    const sessions = new Map<string, any>();
    const vault = {
        ...defaults,
        root,
        folders: [] as { id: string; name: string }[],
        files: [] as StoredFile[],
        links: [] as any[],
        trash: [] as StoredFile[],
        backups: [] as { id: number; createdAt: string; files: number; size: number; encrypted: boolean; fromThisDatabase: boolean; password?: string }[],
        /** Every request so far, such as "POST /uploads". */
        requests: [] as string[],
        mostUploadsAtOnce: 0,
        sessions,
        url: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`,

        reset() {
            Object.assign(vault, defaults, { folders: [], files: [], links: [], trash: [], backups: [], requests: [], mostUploadsAtOnce: 0 });
            sessions.clear();
        },
        folder(name: string, id: string = randomUUID()) {
            const folder = { id, name };
            vault.folders.push(folder);
            return folder;
        },
        async store(folder: { id: string } | null, name: string, content: string | Buffer, details: Partial<StoredFile> = {}) {
            const data = Buffer.from(content);
            const file: StoredFile = {
                id: randomUUID(), name, size: data.length, checksum: await blake3(data), folderId: folder?.id ?? null,
                createdAt: new Date().toISOString(), uploadSession: null, tags: [], data, ...details,
            };
            vault.files.push(file);
            return file;
        },
        names: () => vault.files.map((file) => file.name).sort(),
        contents: () => Object.fromEntries(vault.files.map((file) => [file.name, file.data.toString()])),

        /** Writes files to a new local directory. */
        local(files: Record<string, string | Buffer>) {
            const dir = fs.mkdtempSync(path.join(root, "local-"));
            for (const [name, content] of Object.entries(files)) {
                fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
                fs.writeFileSync(path.join(dir, name), content);
            }
            return dir;
        },
        /** Runs the CLI with --json and returns its exit code and result. */
        async run(...args: string[]) {
            const { stdout, ...rest } = await vault.runPlain(["--json", ...args]);
            return { ...rest, result: stdout ? JSON.parse(stdout) : null };
        },
        runPlain(args: string[], options: { env?: Record<string, string | undefined>; cwd?: string; input?: string } = {}) {
            const env = {
                ...process.env, HOME: root, USERPROFILE: root, NO_COLOR: "1", FYLO_TOKEN: TOKEN, FYLO_API_URL: vault.url(), ...options.env,
            };
            return new Promise<{ code: number; stdout: string; log: string }>((resolve) => {
                const child = execFile(process.execPath, ["--import", TSX, CLI, ...args], { env, cwd: options.cwd ?? root }, (error, stdout, stderr) => {
                    resolve({ code: Number(error?.code ?? 0), stdout, log: stderr });
                });
                child.stdin!.end(options.input ?? "");
            });
        },
        close() {
            server.close();
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        },
    };

    const view = ({ data, ...file }: StoredFile) => ({ ...file, folder: vault.folders.find((f) => f.id === file.folderId) ?? null });
    const newestFirst = (files: StoredFile[]) => [...files].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(view);
    const notFound = { status: 404, body: { error: "Not found" } };

    /** Files over 10 MB are sent in parts. So are small files named *.big, to keep the tests fast. */
    function planParts(name: string, size: number) {
        const partSize = name.endsWith(".big") ? Math.ceil(size / 2) : PART_SIZE;
        return Array.from({ length: Math.max(1, Math.ceil(size / partSize)) }, (_, index) => ({
            index, offset: index * partSize, size: Math.min(partSize, size - index * partSize), status: "pending",
        }));
    }

    /** Like the real server, a finished session returns its file instead of storing it again. */
    async function finish(session: any, data: Buffer, details: Partial<StoredFile> = {}) {
        const existing = vault.files.find((file) => file.id === session.fileId);
        if (existing) return { body: view(existing) };
        const file = await vault.store(session.folderId ? { id: session.folderId } : null, session.fileName, data, { ...session.artifactMetadata, ...details });
        Object.assign(session, { fileId: file.id, status: "COMPLETED", checksum: file.checksum });
        return { body: view(file) };
    }

    async function handleSessions(method: string, url: URL, request: Request): Promise<{ status?: number; body: any }> {
        const [, , , , id, action, index] = url.pathname.split("/");
        if (!id && method === "GET") {
            const checksum = url.searchParams.get("checksum");
            const unfinished = url.searchParams.get("unfinished") === "true";
            return { body: [...sessions.values()].filter((s) => (!checksum || s.checksum === checksum) && !(unfinished && s.fileId)) };
        }
        if (!id) {
            const details = await request.json();
            const chunks = planParts(details.fileName, details.size);
            const session = { ...details, id: randomUUID(), status: "CREATED", fileId: null, isChunked: chunks.length > 1, totalChunks: chunks.length, plan: { chunks }, parts: [] };
            sessions.set(session.id, session);
            vault.onSession(details);
            return { body: session };
        }
        const session = sessions.get(id);
        if (!session) return notFound;
        if (method === "GET") return { body: session };
        if (method === "DELETE") return { body: { success: sessions.delete(id) } };
        if (action === "verify") return finish(session, Buffer.concat(session.parts), { checksum: session.checksum });

        const chunk = session.plan.chunks[Number(index)];
        const data = Buffer.from(await ((await request.formData()).get("chunk") as Blob).arrayBuffer());
        const checksum = createHash("sha256").update(data).digest("hex");
        if (chunk.status === "completed" && chunk.checksum !== checksum) return { status: 409, body: { error: "This part was already sent with other content" } };
        session.parts[chunk.index] = data;
        Object.assign(chunk, { status: "completed", checksum });
        vault.onChunk(chunk.index);
        return { body: { success: true } };
    }

    async function handle(method: string, url: URL, request: Request): Promise<{ status?: number; body: any }> {
        const [, , area, id, action] = url.pathname.split("/");
        const route = `${method} ${area}`;
        const query = (name: string) => url.searchParams.get(name);

        if (area === "uploads" && id === "sessions") return handleSessions(method, url, request);
        if (area === "auth") return { body: { authenticated: true, status: "authenticated" } };
        if (route === "GET folders" && !id) return { body: vault.folders };
        if (route === "POST folders") {
            const { name, reuse } = await request.json();
            const existing = vault.folders.find((folder) => folder.name.toLowerCase() === name.toLowerCase());
            return { body: (reuse && existing) || vault.folder(name) };
        }
        if (route === "GET folders") {
            const folder = vault.folders.find((f) => f.id === id);
            return folder ? { body: { ...folder, files: newestFirst(vault.files.filter((f) => f.folderId === id)) } } : notFound;
        }

        if (route === "POST share") {
            const link = { id: randomUUID(), token: randomUUID(), useCount: 0, ...await request.json() };
            vault.links.push(link);
            return { body: { ...link, shareUrl: `http://fylo.test/share/${link.token}` } };
        }
        if (route === "GET share") {
            return { body: vault.links.filter((link) => !query("fileId") || link.fileId === query("fileId")).map((link) => ({
                ...link, shareUrl: `http://fylo.test/share/${link.token}`, file: vault.files.find((file) => file.id === link.fileId),
            })) };
        }
        if (route === "DELETE share") {
            const index = vault.links.findIndex((link) => link.id === id);
            if (index < 0) return notFound;
            vault.links.splice(index, 1);
            return { body: { success: true } };
        }

        if (route === "GET trash") {
            const files = vault.trash.map(({ data, ...file }) => ({
                ...file, path: file.name, deletedAt: file.createdAt, folder: vault.folders.find((f) => f.id === file.folderId) ?? null,
            }));
            // In pages of one, to see that all of them are read
            const page = Number(query("page") ?? 1);
            return { body: { days: 30, folders: [], files: files.slice(page - 1, page), nextPage: page < files.length ? page + 1 : null } };
        }
        if (route === "POST trash" && id === "restore") {
            vault.beforeRestore();
            const { files } = await request.json();
            const restored = vault.trash.filter((file) => files.includes(file.id));
            vault.trash = vault.trash.filter((file) => !files.includes(file.id));
            vault.files.push(...restored);
            return { body: { folders: [], files: restored.map(({ id, name }) => ({ id, name })) } };
        }
        if (route === "DELETE trash") return { body: { deleted: vault.trash.splice(0).length, failed: 0 } };

        if (route === "POST index" && id === "backup") return { body: { newest: { createdAt: new Date().toISOString(), files: vault.files.length, folders: vault.folders.length, size: 100, encrypted: false } } };
        if (route === "GET index" && id === "backups") return { body: vault.backups.map(({ password, ...backup }) => backup) };
        if (route === "POST index" && id === "backups") {
            const backup = vault.backups.find((candidate) => candidate.id === Number(action))!;
            const { password } = await request.json();
            if (backup.password && password !== backup.password) {
                return { status: 400, body: { error: "Wrong", code: password ? "WRONG_PASSWORD" : "PASSWORD_NEEDED" } };
            }
            return { body: { added: { files: backup.files, folders: 1 }, skipped: { files: 0, folders: 0 }, missing: backup.id === 5 ? 2 : null } };
        }

        if (route === "POST files" && id === "check") return vault.check((await request.json()).ids);
        if (route === "GET files" && id === "search") {
            const files = vault.files.filter((file) => file.name.includes(query("query")!) && (!query("folderId") || file.folderId === query("folderId")));
            return { body: { files: newestFirst(files).slice(0, Number(query("limit"))), mode: "keyword", count: files.length } };
        }
        if (route === "GET files" && !id) {
            const files = newestFirst(vault.files.filter((file) => ["folderId", "projectName", "projectVersion"].every((field) => !query(field) || file[field] === query(field))));
            return { body: { files, pagination: { total: files.length, totalPages: 1 } } };
        }
        const file = vault.files.find((f) => f.id === id);
        if (area === "files" && !file) return notFound;
        if (route === "GET files") return { body: action === "download" ? file!.data : view(file!) };
        if (route === "DELETE files") {
            vault.files.splice(vault.files.indexOf(file!), 1);
            if (query("permanent") !== "true") vault.trash.push(file!);
            // The session stays, marked as completed, but its parts are gone from Telegram
            for (const session of sessions.values()) if (session.fileId === id) Object.assign(session, { fileId: null, parts: [] });
            return { body: { success: true } };
        }

        if (route === "POST uploads") {
            const form = await request.formData();
            const upload = form.get("file") as File;
            const session = sessions.get(String(form.get("sessionId"))) ?? { fileName: upload.name, folderId: form.get("folderId") };
            if (vault.refuseUpload(session.fileName)) return { status: 500, body: { error: "Telegram refused the file" } };
            return finish(session, vault.transfer(Buffer.from(await upload.arrayBuffer())));
        }
        return notFound;
    }

    let uploads = 0;
    const server = http.createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const url = new URL(req.url!, "http://localhost");
        const name = `${req.method} ${url.pathname.replace("/api", "")}`;
        const isUpload = name === "POST /uploads";
        vault.requests.push(name);
        if (isUpload) vault.mostUploadsAtOnce = Math.max(vault.mostUploadsAtOnce, ++uploads);
        try {
            if (!url.pathname.startsWith("/api/")) return void res.writeHead(404).end("<html>A web page</html>");
            const trouble = vault.disturb(name);
            if (trouble === "connection lost") return void req.socket.destroy();
            if (typeof trouble === "object") return void res.writeHead(trouble.status).end("<html>proxy error</html>");
            if (req.headers.authorization !== `Bearer ${TOKEN}`) {
                return void res.writeHead(401).end(JSON.stringify({ error: "A valid access token is required.", code: "ACCESS_TOKEN_REQUIRED" }));
            }

            if (isUpload && vault.uploadDelay) await new Promise((resolve) => setTimeout(resolve, vault.uploadDelay));
            const hasBody = chunks.length > 0;
            const request = new Request(url, {
                method: hasBody ? "POST" : "GET", headers: req.headers as any, body: hasBody ? Buffer.concat(chunks) : undefined,
            });
            const { status = 200, body } = await handle(req.method!, url, request);
            if (trouble === "answer lost") return void req.socket.destroy();
            res.writeHead(status).end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
        } catch (error: any) {
            res.writeHead(500).end(JSON.stringify({ error: `test server: ${error.stack}` }));
        } finally {
            if (isUpload) uploads--;
        }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return vault;
}

/** The record of a text file as older versions stored it. */
export const packedAs = async (name: string, content: string) => ({
    uploadSession: {
        plan: {
            compression: { algorithm: "gzip" },
            originalMetadata: { name, size: Buffer.byteLength(content), checksum: await blake3(content) },
        },
    },
});
