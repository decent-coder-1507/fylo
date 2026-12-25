import prisma from "../../lib/db/prisma";
import { withStorage } from "../../lib/telegram/stored-file";

/**
 * The index is the database's map of which Telegram messages hold which files. With a saved copy, a
 * lost database can be rebuilt. It holds names and locations, not file contents or share links.
 */
const FORMAT = "fylo-index";
const VERSION = 1;
const PAGE_SIZE = 500;

const FILE_FIELDS = [
    "id", "name", "mimeType", "size", "checksum", "telegramMessageId", "folderId", "isChunked", "totalChunks",
    "projectName", "projectVersion", "commitHash", "branchName", "buildEnv", "tags", "uploaderName", "uploaderEmail",
    "createdAt",
] as const;

const pick = (source: any, fields: readonly string[]) =>
    Object.fromEntries(fields.filter((field) => source[field] !== undefined).map((field) => [field, source[field]]));

export async function exportIndex() {
    // One snapshot, so files added or deleted meanwhile can't shift the pages or refer to a folder that is not listed
    return prisma.$transaction((tx) => readIndex(tx as typeof prisma), {
        isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 5 * 60_000,
    });
}

async function readIndex(db: typeof prisma) {
    const folders = await db.folder.findMany({ orderBy: { id: "asc" } });

    const files: object[] = [];
    for (let skip = 0; ; skip += PAGE_SIZE) {
        const page = await db.file.findMany({
            orderBy: { id: "asc" }, skip, take: PAGE_SIZE,
            include: { chunks: withStorage.chunks, uploadSession: true },
        });
        for (const { chunks, uploadSession, ...file } of page) {
            const plan = uploadSession?.plan as any;
            files.push({
                ...pick(file, FILE_FIELDS),
                chunks: chunks.map(({ chunkIndex, telegramMessageId, size }) => ({ chunkIndex, telegramMessageId, size })),
                // Needed to reuse duplicates safely and to unpack files older versions compressed
                upload: uploadSession && {
                    deduplicated: uploadSession.deduplicated,
                    metadata: plan?.metadata ?? null,
                    originalMetadata: plan?.originalMetadata ?? null,
                    compression: plan?.compression ?? null,
                },
            });
        }
        if (page.length < PAGE_SIZE) break;
    }

    return {
        format: FORMAT,
        version: VERSION,
        exportedAt: new Date().toISOString(),
        folders: folders.map((folder) => ({
            ...pick(folder, ["id", "name", "accessHash", "description", "createdAt"]),
            telegramId: folder.telegramId.toString(),
        })),
        files,
    };
}

export class InvalidIndexError extends Error {}

/** Adds what the database is missing. Folders and files that are already there are never changed. */
export async function importIndex(index: any) {
    if (index?.format !== FORMAT || !Array.isArray(index.folders) || !Array.isArray(index.files)) {
        throw new InvalidIndexError("This is not a Fylo index file");
    }
    if (index.version !== VERSION) {
        throw new InvalidIndexError(`This index is version ${index.version}, but this server reads version ${VERSION}`);
    }

    // Check everything first, so a bad index is refused whole instead of being added in part
    const listed = new Set(index.folders.map((folder: any) => folder.id));
    const stray = index.files.find((file: any) => file.folderId && !listed.has(file.folderId));
    if (stray) {
        throw new InvalidIndexError(`The index lists "${stray.name}" in a folder it does not describe`);
    }

    const added = { folders: 0, files: 0 };
    const folderIds = new Map<string, string>();
    for (const folder of index.folders) {
        const telegramId = BigInt(folder.telegramId);
        let existing = await prisma.folder.findUnique({ where: { telegramId } });
        if (!existing) {
            existing = await prisma.folder.create({
                data: { ...pick(folder, ["id", "name", "accessHash", "description", "createdAt"]), telegramId } as any,
            });
            added.folders++;
        }
        folderIds.set(folder.id, existing.id);
    }

    for (const file of index.files) {
        if (await prisma.file.findUnique({ where: { id: file.id } })) continue;

        const folderId = file.folderId ? folderIds.get(file.folderId) : null;
        const { deduplicated, ...plan } = file.upload ?? {};
        await prisma.file.create({
            data: {
                ...pick(file, FILE_FIELDS),
                folderId,
                chunks: { create: (file.chunks ?? []).map((chunk: any) => pick(chunk, ["chunkIndex", "telegramMessageId", "size"])) },
                ...(file.upload && {
                    uploadSession: {
                        create: {
                            fileName: file.name, mimeType: file.mimeType, size: file.size ?? 0, folderId, checksum: file.checksum,
                            status: "COMPLETED", deduplicated: Boolean(deduplicated), plan,
                        },
                    },
                }),
            } as any,
        });
        added.files++;
    }

    return { added, skipped: { folders: index.folders.length - added.folders, files: index.files.length - added.files } };
}
