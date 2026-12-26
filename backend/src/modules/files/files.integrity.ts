import crypto, { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import zlib from "zlib";
import { createBLAKE3 } from "hash-wasm";
import prisma from "../../lib/db/prisma";
import {
    fetchMessages, findProblem, readStoredFile, storedParts, StoredFileError, telegramPeer, withStorage,
} from "../../lib/telegram/stored-file";
import { scheduleAiProcessing } from "../ai-processing/ai-processing.service";
import { createPreviewJob } from "../previews/previews.service";
import { globalChecksumService } from "../uploads/checksum.service";
import { TelegramUploadProvider } from "../uploads/providers/telegram.provider";
import { globalRetryEngine } from "../uploads/retry.engine";
import { extractChunkSlice } from "../uploads/strategies/upload.strategy";
import { deleteUnsharedMessages } from "./files.service";

export interface FileCheck {
    id: string;
    name: string;
    folder: string | null;
    /**
     * ok: what Telegram holds matches the record.
     * unverified: nothing looks wrong, but there is no checksum to compare the content with.
     * compressed: intact, but an older version stored it as .gz under a changed name.
     */
    status: "ok" | "unverified" | "compressed" | "missing" | "damaged";
    detail?: string;
}

const PART_SIZE = 10 * 1024 * 1024;
const storage = new TelegramUploadProvider();

const loadFiles = (where: object) =>
    prisma.file.findMany({ where, include: { ...withStorage, uploadSession: true } });
type LoadedFile = Awaited<ReturnType<typeof loadFiles>>[number];

/** For a file an older version stored as .gz, the details of the file that was uploaded. */
function originalOf(file: LoadedFile) {
    const plan = file.uploadSession?.plan as any;
    const original = plan?.originalMetadata;
    const isPacked = plan?.compression?.algorithm === "gzip" && original?.name && file.name === `${original.name}.gz`;
    return isPacked ? original as { name: string; size: number; mimeType?: string; checksum?: string } : null;
}

/** Older clients recorded SHA-256 for large files and the server records BLAKE3, so accept either. */
async function matchesChecksum(file: LoadedFile): Promise<boolean> {
    const blake3 = (await createBLAKE3()).init();
    const sha256 = crypto.createHash("sha256");
    for await (const part of readStoredFile(file)) {
        blake3.update(part);
        sha256.update(part);
    }
    return [blake3.digest("hex"), sha256.digest("hex")].includes(file.checksum!);
}

/** Whether a copy is good. A failure to reach Telegram is an error, not a "no". */
async function isIntact(file: LoadedFile): Promise<boolean> {
    try {
        return await matchesChecksum(file);
    } catch (error) {
        if (error instanceof StoredFileError) return false;
        throw error;
    }
}

async function checkFile(file: LoadedFile, messages: Map<number, any>, deep: boolean): Promise<FileCheck> {
    const result = { id: file.id, name: file.name, folder: file.folder?.name ?? null };

    const problem = findProblem(file, messages);
    if (problem) return { ...result, status: problem.missing ? "missing" : "damaged", detail: problem.detail };

    if (deep && file.checksum) {
        try {
            if (!(await matchesChecksum(file))) {
                return { ...result, status: "damaged", detail: "the content does not match its checksum" };
            }
        } catch (error) {
            if (!(error instanceof StoredFileError)) throw error;
            return { ...result, status: "damaged", detail: error.message };
        }
    }

    const original = originalOf(file);
    if (original) return { ...result, status: "compressed", detail: `stored as a compressed copy of ${original.name}` };
    return { ...result, status: deep && !file.checksum ? "unverified" : "ok" };
}

/**
 * Compares files with what Telegram holds. The quick check looks at messages and sizes only.
 * The deep check downloads every byte and compares checksums.
 */
export async function checkFiles(ids: string[], deep = false): Promise<FileCheck[]> {
    const files = await loadFiles({ id: { in: ids } });

    const byFolder = new Map<string | null, LoadedFile[]>();
    for (const file of files) {
        byFolder.set(file.folderId, [...(byFolder.get(file.folderId) ?? []), file]);
    }

    const results: FileCheck[] = [];
    for (const group of byFolder.values()) {
        const ids = group.flatMap((file) => storedParts(file).map((part) => part.messageId));
        const messages = await fetchMessages(group[0].folder, ids);
        for (const file of group) {
            results.push(await checkFile(file, messages, deep));
        }
    }
    return results;
}

/** Uploads a local file as new messages and returns where it went. */
async function storeFile(folder: LoadedFile["folder"], filePath: string, size: number) {
    const upload = async (source: string) =>
        (await globalRetryEngine.executeWithRetry("repair", () => storage.upload(telegramPeer(folder), source))).telegramMessageId;

    if (size <= PART_SIZE) {
        return { telegramMessageId: await upload(filePath), isChunked: false, totalChunks: 1, chunks: [] };
    }

    const chunks: { chunkIndex: number; telegramMessageId: number; size: number }[] = [];
    for (let offset = 0; offset < size; offset += PART_SIZE) {
        const chunkIndex = chunks.length;
        const partSize = Math.min(PART_SIZE, size - offset);
        const partPath = `${filePath}.part${chunkIndex}`;
        await extractChunkSlice(filePath, offset, partSize, partPath);
        chunks.push({ chunkIndex, telegramMessageId: await upload(partPath), size: partSize });
        await fs.promises.rm(partPath);
    }
    return { telegramMessageId: chunks[0].telegramMessageId, isChunked: true, totalChunks: chunks.length, chunks };
}

/** Runs a task with a private folder that is removed afterwards. */
async function withTempDir<T>(task: (dir: string) => Promise<T>): Promise<T> {
    const dir = path.join(process.cwd(), "uploads", `repair_${randomUUID()}`);
    await fs.promises.mkdir(dir, { recursive: true });
    try {
        return await task(dir);
    } finally {
        await fs.promises.rm(dir, { recursive: true, force: true });
    }
}

const safeName = (name: string) =>
    path.basename(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^\.+$/, "") || "file";

/** Points a record at new messages, and makes its preview and AI summary again from the new content. */
async function pointAt(file: LoadedFile, stored: Awaited<ReturnType<typeof storeFile>>, changes: object = {}, plan?: object) {
    const { chunks, ...location } = stored;
    await prisma.$transaction([
        prisma.fileChunk.deleteMany({ where: { fileId: file.id } }),
        prisma.file.update({ where: { id: file.id }, data: { ...location, ...changes, chunks: { create: chunks } } }),
        prisma.uploadSession.updateMany({ where: { fileId: file.id }, data: plan ? { plan } : {} }),
        prisma.filePreview.deleteMany({ where: { fileId: file.id } }),
        prisma.fileAiProcessing.deleteMany({ where: { fileId: file.id } }),
        prisma.fileEmbedding.deleteMany({ where: { fileId: file.id } }),
    ]);
    await createPreviewJob(file.id).catch((error) => console.error("⚠️ Failed to schedule a preview after repair:", error));
    scheduleAiProcessing(file.id);
}

/** Restores a file's content from another record that holds the same bytes. */
async function copyFromIntactFile(file: LoadedFile): Promise<boolean> {
    if (!file.checksum) return false;

    const copies = await loadFiles({ checksum: file.checksum, id: { not: file.id } });
    // A copy in the same folder can share its messages, so try those first
    copies.sort((a, b) => Number(b.folderId === file.folderId) - Number(a.folderId === file.folderId));

    for (const copy of copies) {
        if (copy.size === null || !(await isIntact(copy))) continue;

        if (copy.folderId === file.folderId) {
            const { telegramMessageId, isChunked, totalChunks } = copy;
            const chunks = copy.chunks.map(({ chunkIndex, telegramMessageId, size }) => ({ chunkIndex, telegramMessageId, size: size! }));
            await pointAt(file, { telegramMessageId, isChunked, totalChunks, chunks });
        } else {
            await withTempDir(async (dir) => {
                const local = path.join(dir, safeName(file.name));
                await pipeline(Readable.from(readStoredFile(copy)), fs.createWriteStream(local));
                await pointAt(file, await storeFile(file.folder, local, copy.size!));
            });
        }
        return true;
    }
    return false;
}

/** Replaces a .gz copy made by an older version with the file that was uploaded. */
async function unpack(file: LoadedFile) {
    const original = originalOf(file)!;
    await withTempDir(async (dir) => {
        const local = path.join(dir, safeName(original.name));
        await pipeline(Readable.from(readStoredFile(file)), zlib.createGunzip(), fs.createWriteStream(local));

        const { size } = await fs.promises.stat(local);
        const checksum = await globalChecksumService.generateBlake3(local);
        if (size !== original.size || (original.checksum && checksum !== original.checksum)) {
            throw new StoredFileError(`Unpacking "${file.name}" did not give back the original file, so it was left as it is`);
        }

        await pointAt(
            file,
            await storeFile(file.folder, local, size),
            { name: original.name, size, mimeType: original.mimeType ?? null, checksum },
            {
                ...(file.uploadSession!.plan as object),
                metadata: { ...original, checksum },
                originalMetadata: null,
                compression: { shouldCompress: false, algorithm: null, expectedCompressionRatio: 1 },
            },
        );
    });
    // The new copy is in place. The .gz was verified as this file's own content, so it can go.
    await deleteUnsharedMessages(file);
}

/**
 * Repairs one file and returns its state afterwards. Nothing is removed from Telegram unless it was
 * proved to be this file's own content, because a damaged record can point at another file's message.
 */
export async function repairFile(id: string): Promise<FileCheck & { repaired: boolean }> {
    const load = async () => (await loadFiles({ id }))[0];
    const check = async () => (await checkFiles([id], true))[0];

    let file = await load();
    if (!file) throw new Error("File not found in database");

    let result = await check();
    let repaired = false;
    if (result.status === "damaged" || result.status === "missing") {
        repaired = await copyFromIntactFile(file);
        if (!repaired) return { ...result, repaired };
        file = await load();
        result = await check();
    }
    if (result.status === "compressed") {
        await unpack(file);
        repaired = true;
        result = await check();
    }
    return { ...result, repaired: repaired && (result.status === "ok" || result.status === "unverified") };
}
