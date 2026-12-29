import { Prisma } from "@prisma/client";
import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import { withFolderLock } from "../../lib/lock";
import { client } from "../../lib/telegram/client";
import { withStallLimit, withTelegramRetries } from "../../lib/telegram/requests";
import { ChannelGoneError, findOwnMessages, storedParts, StoredFile, telegramPeer, withStorage } from "../../lib/telegram/stored-file";
import { findFolder } from "../folders/folders.repository";
import { deleteUnusedImages, findPreviewImages } from "../previews/previews.service";
import { requireValidPath } from "./file-name";
import { summarize, summaryFields } from "./file-summary";
import { findFiles } from "./files.repository";
import { ListFilesQuery } from "./files.types";

export const getStoredFile = async (fileId: string) => {
    const file = await prisma.file.findUnique({ where: { id: fileId, deletedAt: null }, include: withStorage });
    if (!file) {
        throw new HttpError(404, "File not found");
    }
    return file;
};

export const getFileService = async (fileId: string) => {
    return prisma.file.findUnique({
        where: { id: fileId, deletedAt: null },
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
 * Deletes a file for good, with the messages only it uses. If Telegram can't be reached the file stays, because
 * without its record nothing would know which messages to remove later.
 * It must still be in the given state when its turn comes. Otherwise nothing happens and the answer is false.
 */
export const deleteFileForever = async (id: string, state: Pick<Prisma.FileWhereInput, "deletedAt">): Promise<boolean> => {
    const find = () => prisma.file.findFirst({ where: { id, ...state }, include: withStorage });
    const found = await find();
    if (!found) return false;
    return withFolderLock(found.folderId, async () => {
        const file = await find();
        if (!file) return false;
        // Nothing is left to remove from a channel that is gone
        await deleteUnsharedMessages(file).catch((error) => { if (!(error instanceof ChannelGoneError)) throw error; });
        // The record goes right after the messages, so that what can't be opened any more can't be restored either
        const images = await findPreviewImages({ id });
        await prisma.file.delete({ where: { id } });
        await deleteUnusedImages(images);
        return true;
    });
};

/** Changes a file's path within its folder. Only the record changes: Telegram keeps the name it was sent with. */
export const renameFileService = async (fileId: string, newPath: unknown) => {
    const name = requireValidPath(newPath);
    const { folderId } = await getStoredFile(fileId);
    return withFolderLock(folderId, async () => {
        const taken = await prisma.file.findFirst({ where: { folderId, name, id: { not: fileId }, deletedAt: null } });
        if (taken) throw new HttpError(409, `There is already a file called "${name}" here.`, "NAME_TAKEN");
        return summarize(await prisma.file.update({ where: { id: fileId }, data: { name }, select: summaryFields }));
    });
};
