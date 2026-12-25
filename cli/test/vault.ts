// A small in-memory Fylo server, so tests run the real CLI without Telegram or a database.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { blake3 } from "hash-wasm";

const CLI = fileURLToPath(new URL("../src/bin/fylo.ts", import.meta.url));
const TSX = import.meta.resolve("tsx");

export interface StoredFile {
    id: string; name: string; size: number; checksum: string; folderId: string; createdAt: string;
    uploadSession: { plan: any } | null; data: Buffer;
}

export async function createVault() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fylo-cli-test-"));
    const vault = {
        folders: [] as { id: string; name: string }[],
        files: [] as StoredFile[],
        /** Set to change how the server behaves. */
        onChunk: (_index: number) => {},
        refuseUpload: (_name: string) => false,
        check: (_ids: string[]): { status?: number; body: any } => ({ body: [] }),
        root,

        folder(name: string) {
            const folder = { id: randomUUID(), name };
            vault.folders.push(folder);
            return folder;
        },
        async store(folder: { id: string }, name: string, content: string | Buffer, details: Partial<StoredFile> = {}) {
            const data = Buffer.from(content);
            const file: StoredFile = {
                id: randomUUID(), name, size: data.length, checksum: await blake3(data), folderId: folder.id,
                createdAt: new Date().toISOString(), uploadSession: null, data, ...details,
            };
            vault.files.push(file);
            return file;
        },
        names: () => vault.files.map((file) => file.name).sort(),

        /** Writes files to a new local directory. */
        local(files: Record<string, string | Buffer>) {
            const dir = fs.mkdtempSync(path.join(root, "local-"));
            for (const [name, content] of Object.entries(files)) {
                fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
                fs.writeFileSync(path.join(dir, name), content);
            }
            return dir;
        },
        /** Runs the CLI and returns its exit code and JSON result. */
        run(...args: string[]): Promise<{ code: number; result: any; log: string }> {
            const env = {
                ...process.env, HOME: root, USERPROFILE: root, NO_COLOR: "1", FYLO_TOKEN: "token",
                FYLO_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`,
            };
            return new Promise((resolve) => {
                execFile(process.execPath, ["--import", TSX, CLI, "--json", ...args], { env, cwd: root }, (error, stdout, stderr) => {
                    resolve({ code: Number(error?.code ?? 0), result: stdout ? JSON.parse(stdout) : null, log: stderr });
                });
            });
        },
        close() {
            server.close();
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        },
    };

    const sessions = new Map<string, any>();
    const view = ({ data, ...file }: StoredFile) => ({ ...file, folder: vault.folders.find((f) => f.id === file.folderId) });

    async function handle(method: string, url: URL, request: Request): Promise<{ status?: number; body: any }> {
        const [, , area, id, action, index] = url.pathname.split("/");
        const route = `${method} ${area}`;
        if (route === "GET folders" && !id) return { body: vault.folders };
        if (route === "POST folders") return { body: vault.folder((await request.json()).name) };
        if (route === "GET folders") {
            return { body: { ...vault.folders.find((f) => f.id === id), files: vault.files.filter((f) => f.folderId === id).map(view) } };
        }
        if (route === "POST files" && id === "check") return vault.check((await request.json()).ids);
        if (route === "GET files" && !id) {
            const folderId = url.searchParams.get("folderId");
            const files = vault.files.filter((f) => !folderId || f.folderId === folderId)
                .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(view);
            return { body: { files, pagination: { total: files.length, totalPages: 1 } } };
        }
        const file = vault.files.find((f) => f.id === id);
        if (route === "GET files") return { body: action === "download" ? file!.data : view(file!) };
        if (route === "DELETE files") {
            vault.files.splice(vault.files.indexOf(file!), 1);
            return { body: { success: true } };
        }
        if (route === "POST uploads" && !id) {
            const form = await request.formData();
            const session = sessions.get(String(form.get("sessionId")));
            if (vault.refuseUpload(session.fileName)) return { status: 500, body: { error: "Telegram refused the file" } };
            const data = Buffer.from(await (form.get("file") as Blob).arrayBuffer());
            return { body: view(await vault.store({ id: session.folderId }, session.fileName, data)) };
        }
        // Files named *.big are sent in two parts
        if (route === "POST uploads" && !action) {
            const { fileName, size, folderId, checksum } = await request.json();
            const half = Math.ceil(size / 2);
            const chunks = [{ index: 0, offset: 0, size: half }, { index: 1, offset: half, size: size - half }];
            const session = { id: randomUUID(), fileName, folderId, checksum, status: "CREATED", isChunked: fileName.endsWith(".big"), plan: { chunks }, parts: [] };
            sessions.set(session.id, session);
            return { body: session };
        }
        // /uploads/sessions/<id>/chunks/<n> and /uploads/sessions/<id>/verify
        const session = sessions.get(action);
        if (index === "verify") {
            return { body: view(await vault.store({ id: session.folderId }, session.fileName, Buffer.concat(session.parts), { checksum: session.checksum })) };
        }
        const part = Number(url.pathname.split("/").pop());
        session.parts[part] = Buffer.from(await ((await request.formData()).get("chunk") as Blob).arrayBuffer());
        vault.onChunk(part);
        return { body: {} };
    }

    const server = http.createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const url = new URL(req.url!, "http://localhost");
        const hasBody = chunks.length > 0;
        const request = new Request(url, {
            method: hasBody ? "POST" : "GET", headers: req.headers as any, body: hasBody ? Buffer.concat(chunks) : undefined,
        });
        try {
            const { status = 200, body } = await handle(req.method!, url, request);
            res.statusCode = status;
            res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
        } catch (error: any) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: `test server: ${error.message}` }));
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
