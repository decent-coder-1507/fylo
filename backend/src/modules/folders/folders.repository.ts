import prisma from "../../lib/db/prisma";

/** Finds a folder by its own ID, or by the ID of its Telegram channel. */
export async function findFolder(id: string) {
    const folder = await prisma.folder.findUnique({ where: { id } });
    if (folder || !/^-?\d{1,18}$/.test(id)) return folder;
    return prisma.folder.findUnique({ where: { telegramId: BigInt(id) } });
}

export const findFolders = () =>
    prisma.folder.findMany({ orderBy: { createdAt: "desc" }, include: { _count: { select: { files: true } } } });

export const findFolderWithFiles = (id: string) =>
    prisma.folder.findUnique({
        where: { id },
        include: {
            files: {
                orderBy: { createdAt: "desc" },
                include: { uploadSession: true, aiProcessing: { omit: { extractedText: true } } },
            },
        },
    });
