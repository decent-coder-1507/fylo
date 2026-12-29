import prisma from "../../lib/db/prisma";

/** Finds a folder by its own ID, or by the ID of its Telegram channel. Folders in the trash are not found. */
export async function findFolder(id: string) {
    const folder = await prisma.folder.findUnique({ where: { id, deletedAt: null } });
    if (folder || !/^-?\d{1,18}$/.test(id)) return folder;
    return prisma.folder.findUnique({ where: { telegramId: BigInt(id), deletedAt: null } });
}

export const findFolders = () =>
    prisma.folder.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        include: { _count: { select: { files: { where: { deletedAt: null } } } } },
    });

export const findFolderWithFiles = (id: string) =>
    prisma.folder.findUnique({
        where: { id, deletedAt: null },
        include: {
            files: {
                where: { deletedAt: null },
                orderBy: { createdAt: "desc" },
                include: { uploadSession: true, aiProcessing: { omit: { extractedText: true } } },
            },
        },
    });
