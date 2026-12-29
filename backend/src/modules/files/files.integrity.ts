import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import zlib from "zlib";
import { createBLAKE3 } from "hash-wasm";
import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import { withFolderLock } from "../../lib/lock";
import { withTempDir } from "../../lib/temp-files";
import {
    ChannelGoneError, fetchMessages, findProblem, readStoredFile, storedParts, StoredFileError, withStorage,
} from "../../lib/telegram/stored-file";
import { scheduleAiProcessing } from "../ai-processing/ai-processing.service";
import { createPreviewJob, deleteUnusedImages, findPreviewImages } from "../previews/previews.service";
import { blake3File } from "../uploads/checksums";
import { StoredLocation, storeFile } from "../uploads/store-file";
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
        let messages: Map<number, any>;
        try {
            messages = await fetchMessages(group[0].folder, ids);
        } catch (error) {
            // One deleted channel must not hide the state of the files in the other folders
            if (!(error instanceof ChannelGoneError)) throw error;
            results.push(...group.map(({ id, name, folder }): FileCheck =>
                ({ id, name, folder: folder?.name ?? null, status: "missing", detail: error.message })));
            continue;
        }
        for (const file of group) {
            results.push(await checkFile(file, messages, deep));
        }
    }
    return results;
}

/** Points a record at new messages, and makes its preview and AI summary again from the new content. */
async function pointAt(file: LoadedFile, stored: StoredLocation, changes: object = {}, plan?: object) {
    const { chunks, ...location } = stored;
    const images = await findPreviewImages({ id: file.id });
    await prisma.$transaction([
        prisma.fileChunk.deleteMany({ where: { fileId: file.id } }),
        prisma.file.update({ where: { id: file.id }, data: { ...location, ...changes, chunks: { create: chunks } } }),
        prisma.uploadSession.updateMany({ where: { fileId: file.id }, data: plan ? { plan } : {} }),
        prisma.filePreview.deleteMany({ where: { fileId: file.id } }),
        prisma.fileAiProcessing.deleteMany({ where: { fileId: file.id } }),
        prisma.fileEmbedding.deleteMany({ where: { fileId: file.id } }),
    ]);
    await deleteUnusedImages(images);
    await createPreviewJob(file.id).catch((error) => console.error("⚠️ Failed to schedule a preview after repair:", error));
    scheduleAiProcessing(file.id);
}

const isChannelGoneFor = (file: LoadedFile) =>
    fetchMessages(file.folder, [file.telegramMessageId]).then(() => false, (error) => {
        if (error instanceof ChannelGoneError) return true;
        throw error;
    });

/** Corrects the record of a file that is intact, but whose size an older version recorded wrong. */
async function correctSize(file: LoadedFile): Promise<boolean> {
    if (!file.checksum || file.isChunked) return false;

    const message = (await fetchMessages(file.folder, [file.telegramMessageId])).get(file.telegramMessageId);
    const size = Number(message?.media.document?.size);
    // The message may be another file's, so only the checksum can prove that this is the right content
    if (!size || size === file.size || !(await isIntact({ ...file, size }))) return false;

    await prisma.file.update({ where: { id: file.id }, data: { size } });
    return true;
}

/** What changes in the records of a .gz file when it becomes the file that was uploaded. */
function unpackedRecord(file: LoadedFile, checksum: string) {
    const original = originalOf(file)!;
    const { name, size, mimeType = null } = original;
    return {
        changes: { name, size, mimeType, checksum },
        plan: {
            ...(file.uploadSession!.plan as object),
            metadata: { ...original, checksum },
            originalMetadata: null,
            compression: { shouldCompress: false, algorithm: null, expectedCompressionRatio: 1 },
        },
    };
}

/** Restores a file's content from another record that holds the same bytes. */
async function copyFromIntactFile(file: LoadedFile): Promise<boolean> {
    if (file.checksum && await copyFrom(file, file.checksum)) return true;

    // The good copy of a .gz file may have been unpacked already
    const unpacked = originalOf(file)?.checksum;
    if (!unpacked) return false;
    const { changes, plan } = unpackedRecord(file, unpacked);
    return copyFrom(file, unpacked, changes, plan);
}

async function copyFrom(file: LoadedFile, checksum: string, changes: { name?: string } = {}, plan?: object): Promise<boolean> {
    const copies = await loadFiles({ checksum, id: { not: file.id } });
    // A copy in the same folder can share its messages, so try those first
    copies.sort((a, b) => Number(b.folderId === file.folderId) - Number(a.folderId === file.folderId));

    for (const copy of copies) {
        if (copy.size === null || !(await isIntact(copy))) continue;
        // Older versions could record the wrong size. The same content has the same size.
        const corrected = { ...changes, size: copy.size };

        if (copy.folderId === file.folderId) {
            const { telegramMessageId, isChunked, totalChunks } = copy;
            const chunks = copy.chunks.map(({ chunkIndex, telegramMessageId, size }) => ({ chunkIndex, telegramMessageId, size }));
            const shared = await withFolderLock(copy.folderId, async () => {
                // It may have been deleted, along with its messages, while it was being checked
                if (!(await prisma.file.findUnique({ where: { id: copy.id } }))) return false;
                await pointAt(file, { telegramMessageId, isChunked, totalChunks, chunks }, corrected, plan);
                return true;
            });
            if (!shared) continue;
        } else {
            await withTempDir(async (dir) => {
                const local = path.join(dir, "content");
                await pipeline(Readable.from(readStoredFile(copy)), fs.createWriteStream(local));
                await pointAt(file, await storeFile(file.folder, changes.name ?? file.name, local, copy.size!), corrected, plan);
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
        const local = path.join(dir, "content");
        await pipeline(Readable.from(readStoredFile(file)), zlib.createGunzip(), fs.createWriteStream(local));

        const { size } = await fs.promises.stat(local);
        const checksum = await blake3File(local);
        if (size !== original.size || (original.checksum && checksum !== original.checksum)) {
            throw new StoredFileError(`Unpacking "${file.name}" did not give back the original file, so it was left as it is`);
        }

        const { changes, plan } = unpackedRecord(file, checksum);
        const stored = await storeFile(file.folder, original.name, local, size);
        // The .gz is the only other copy, and it is deleted below
        if (!(await isIntact({ ...file, ...changes, ...stored } as LoadedFile))) {
            throw new StoredFileError(`Telegram did not store "${original.name}" correctly, so "${file.name}" was left as it is`);
        }
        await pointAt(file, stored, changes, plan);
    });
    // The new copy is in place and was read back, and the .gz was verified as this file's own content, so it can go.
    await withFolderLock(file.folderId, () => deleteUnsharedMessages(file))
        .catch((error) => console.warn(`⚠️ The old copy of "${original.name}" is left over in Telegram:`, error));
}

/**
 * Repairs one file and returns its state afterwards. Nothing is removed from Telegram unless it was
 * proved to be this file's own content, because a damaged record can point at another file's message.
 */
export async function repairFile(id: string): Promise<FileCheck & { repaired: boolean }> {
    const load = async () => (await loadFiles({ id }))[0];
    const check = async () => (await checkFiles([id], true))[0];

    let file = await load();
    if (!file) throw new HttpError(404, "File not found");

    let result = await check();
    let repaired = false;
    if (result.status === "damaged" || result.status === "missing") {
        if (await isChannelGoneFor(file)) return { ...result, repaired };
        repaired = await correctSize(file) || await copyFromIntactFile(file);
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
