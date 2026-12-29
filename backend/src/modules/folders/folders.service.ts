import { Prisma } from "@prisma/client";
import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import { withFolderLock, withFolderNameLock } from "../../lib/lock";
import { createTelegramFolderChannel, deleteTelegramFolderChannel, renameTelegramFolderChannel } from "../../lib/telegram/channels";
import { isChannelGone } from "../../lib/telegram/stored-file";
import { deleteUnusedImages, findPreviewImages } from "../previews/previews.service";
import { findFolder } from "./folders.repository";

const MAX_NAME_LENGTH = 128; // Telegram's limit for a channel title

function requireName(name: unknown): string {
    const title = typeof name === "string" ? name.trim() : "";
    if (!title) throw new HttpError(400, "A folder name is required");
    if (title.length > MAX_NAME_LENGTH) throw new HttpError(400, `Folder names can be up to ${MAX_NAME_LENGTH} characters`);
    return title;
}

/**
 * Returns the folder with this name, or creates it. Safe to repeat, and two programs asking at the same
 * time get the same folder.
 */
export async function findOrCreateFolderService(name: unknown) {
    const title = requireName(name);
    return withFolderNameLock(title, async () => {
        const matches = await prisma.folder.findMany({ where: { name: { equals: title, mode: "insensitive" }, deletedAt: null }, take: 2 });
        if (matches.length > 1) throw new HttpError(409, `Several folders are called "${title}". Use the folder's ID instead.`, "NAME_NOT_UNIQUE");
        return matches.length ? { folder: matches[0], created: false } : { folder: await createFolderService(title), created: true };
    });
}

export async function createFolderService(name: unknown) {
    const title = requireName(name);
    // Fail before creating a channel that nothing would remember
    await prisma.$queryRaw`SELECT 1`;
    const channel = await createTelegramFolderChannel(title);
    const telegramId = channel.telegramId.toString();
    try {
        return await prisma.folder.create({ data: { name: title, telegramId: BigInt(telegramId), accessHash: channel.accessHash } });
    } catch (error) {
        await deleteTelegramFolderChannel(telegramId, channel.accessHash)
            .catch((cleanupError) => console.error(`⚠️ The channel "${title}" is left over in Telegram:`, cleanupError));
        throw error;
    }
}

/** Deletes a folder for good, with its channel and all its files, if it is still in the given state when its turn comes. */
export async function deleteFolderForever(id: string, state: Pick<Prisma.FolderWhereInput, "deletedAt">): Promise<boolean> {
    return withFolderLock(id, async () => {
        const folder = await prisma.folder.findFirst({ where: { id, ...state } });
        if (!folder) return false;
        const images = await findPreviewImages({ folderId: id });
        await deleteTelegramFolderChannel(folder.telegramId.toString(), folder.accessHash ?? undefined).catch((error) => {
            if (!isChannelGone(error)) throw error;
        });

        // The records go right after the channel, so that a folder whose files are gone can't be restored
        await prisma.$transaction([
            prisma.file.deleteMany({ where: { folderId: folder.id } }),
            prisma.folder.delete({ where: { id: folder.id } }),
        ]);
        await deleteUnusedImages(images);
        return true;
    });
}

export async function renameFolderService(id: string, name: unknown) {
    const title = requireName(name);
    const folder = await findFolder(id);
    if (!folder) throw new HttpError(404, "Folder not found");
    if (folder.name !== title) await renameTelegramFolderChannel(folder.telegramId.toString(), folder.accessHash ?? undefined, title);
    return prisma.folder.update({ where: { id: folder.id }, data: { name: title } });
}
