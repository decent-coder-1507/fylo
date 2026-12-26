import { Response } from "express";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import { withFolderLock } from "../../lib/lock";
import { client } from "../../lib/telegram/client";
import { withStallLimit, withTelegramRetries } from "../../lib/telegram/requests";
import { findOwnMessages, readStoredFile, storedParts, StoredFile, telegramPeer, withStorage } from "../../lib/telegram/stored-file";
import { findFolder } from "../folders/folders.repository";
import { deletePreviewAssets } from "../previews/previews.service";
import { findFiles } from "./files.repository";
import { ListFilesQuery } from "./files.types";

const getStoredFile = async (fileId: string) => {
    const file = await prisma.file.findUnique({ where: { id: fileId }, include: withStorage });
    if (!file) {
        throw new HttpError(404, "File not found");
    }
    return file;
};

/**
 * Streams a file to the response one stored part at a time, waiting for slow clients.
 * If a later part fails, the connection is closed so the client can tell the file is incomplete.
 */
export const streamFileService = async (fileId: string, res: Response, options?: { inline?: boolean }) => {
    const file = await getStoredFile(fileId);
    const parts = readStoredFile(file);

    // Fetch the first part before sending headers, so a missing file is reported as an error
    const first = await parts.next();
    const length = storedParts(file).length > 1 ? file.size : first.done ? 0 : first.value.length;

    const disposition = options?.inline ? "inline" : "attachment";
    const encodedName = encodeURIComponent(file.name);
    res.setHeader("Content-Disposition", `${disposition}; filename="${encodedName}"; filename*=UTF-8''${encodedName}`);
    res.setHeader("Content-Type", file.mimeType || "application/octet-stream");
    if (length !== null) {
        res.setHeader("Content-Length", length);
    }

    await pipeline(Readable.from((async function* () {
        if (first.done) return;
        yield first.value;
        yield* parts;
    })()), res);
};

export const getFileService = async (fileId: string) => {
    return prisma.file.findUnique({
        where: { id: fileId },
        include: { folder: true, uploadSession: true },
    });
};

export const listFilesService = async (query: ListFilesQuery) => {
    if (!query.folderId) return findFiles(query);
    const folder = await findFolder(query.folderId);
    return findFiles({ ...query, folderId: folder?.id ?? query.folderId });
};

/**
 * Deletes a file's messages from Telegram, except those another file in the same folder still uses.
 * Deduplicated files share messages.
 */
export const deleteUnsharedMessages = async (file: StoredFile & { id: string; folderId: string | null; createdAt: Date }) => {
    const recordedIds = storedParts(file).map((part) => part.messageId);
    const sharing = await prisma.file.findMany({
        where: {
            id: { not: file.id },
            folderId: file.folderId,
            OR: [
                { telegramMessageId: { in: recordedIds } },
                { chunks: { some: { telegramMessageId: { in: recordedIds } } } },
            ],
        },
        include: { chunks: true },
    });
    const stillNeeded = new Set(sharing.flatMap(f => [f.telegramMessageId, ...f.chunks.map(c => c.telegramMessageId)]));

    const messageIds = (await findOwnMessages(file)).filter((id) => !stillNeeded.has(id));
    if (messageIds.length > 0) {
        await withTelegramRetries(() => withStallLimit(() => client.deleteMessages(telegramPeer(file.folder), messageIds, { revoke: true })));
    }
};

/**
 * Deletes a file and the messages only it uses. If Telegram can't be reached the file stays, because without
 * its record nothing would know which messages to remove later.
 */
export const deleteFileService = async (fileId: string) => {
    const { folderId } = await getStoredFile(fileId);
    await withFolderLock(folderId, async () => {
        await deleteUnsharedMessages(await getStoredFile(fileId));
        await deletePreviewAssets(fileId);
        await prisma.file.delete({ where: { id: fileId } });
    });
};
