import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import { withFolderLock } from "../../lib/lock";
import { isTelegramReady } from "../../lib/telegram/auth";
import { withStorage } from "../../lib/telegram/stored-file";
import { checkFiles } from "../files/files.integrity";

/**
 * The index is the database's map of which Telegram messages hold which files. With a saved copy, a
 * lost database can be rebuilt. It holds names and locations, not file contents or share links.
 */
const FORMAT = "fylo-index";
const VERSION = 1;
const PAGE_SIZE = 500;
/** Postgres takes a limited number of values in one statement, and a large file has hundreds of parts. */
const PARTS_PER_INSERT = 5000;
/** Files that are checked against Telegram after an import. */
const MAX_CHECKED = 1000;

const FILE_FIELDS = [
    "id", "name", "mimeType", "size", "checksum", "telegramMessageId", "folderId", "isChunked", "totalChunks",
    "projectName", "projectVersion", "commitHash", "branchName", "buildEnv", "tags", "uploaderName", "uploaderEmail",
    "createdAt", "deletedAt", "deletedWithFolder",
] as const;
const FOLDER_FIELDS = ["id", "name", "accessHash", "description", "createdAt", "deletedAt"] as const;

const pick = (source: any, fields: readonly string[]) =>
    Object.fromEntries(fields.filter((field) => source[field] !== undefined).map((field) => [field, source[field]]));

const inBatches = <T>(items: T[], size: number): T[][] =>
    Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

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
            ...pick(folder, FOLDER_FIELDS),
            telegramId: folder.telegramId.toString(),
        })),
        files,
    };
}

/** Adds what the database is missing. Folders and files that are already there are never changed. */
export async function importIndex(index: any) {
    if (index?.format !== FORMAT || !Array.isArray(index.folders) || !Array.isArray(index.files)) {
        throw new HttpError(400, "This is not a Fylo index file");
    }
    if (index.version !== VERSION) {
        throw new HttpError(400, `This index is version ${index.version}, but this server reads version ${VERSION}`);
    }

    // Check everything first, so a bad index is refused whole instead of being added in part
    const listed = new Set(index.folders.map((folder: any) => folder.id));
    const stray = index.files.find((file: any) => file.folderId && !listed.has(file.folderId));
    if (stray) {
        throw new HttpError(400, `The index lists "${stray.name}" in a folder it does not describe`);
    }

    // What was in the trash gets its full time there again
    const now = new Date();
    const added = { folders: 0, files: 0 };
    const folderIds = new Map<string | null, string | null>([[null, null]]);
    for (const folder of index.folders) {
        const telegramId = BigInt(folder.telegramId);
        let existing = await prisma.folder.findUnique({ where: { telegramId } });
        if (!existing) {
            const deletedAt = folder.deletedAt ? now : null;
            existing = await prisma.folder.create({ data: { ...pick(folder, FOLDER_FIELDS), deletedAt, telegramId } as any });
            added.folders++;
        }
        folderIds.set(folder.id, existing.id);
    }

    const files = [...new Map<string, any>(index.files.map((file: any) => [file.id, file])).values()];
    const byFolder = new Map<string | null, any[]>();
    for (const file of files) {
        const folderId = folderIds.get(file.folderId || null)!;
        if (!byFolder.has(folderId)) byFolder.set(folderId, []);
        byFolder.get(folderId)!.push(file);
    }
    const addedIds: string[] = [];
    for (const [folderId, group] of byFolder) {
        // In batches, because a large vault on a remote database would otherwise take hours
        for (const batch of inBatches(group, PAGE_SIZE)) {
            addedIds.push(...await withFolderLock(folderId, () => addFiles(batch, folderId, now)));
        }
    }
    added.files = addedIds.length;

    return {
        added,
        skipped: { folders: index.folders.length - added.folders, files: index.files.length - added.files },
        missing: await countMissing(addedIds),
    };
}

/** Adds the files of one folder that the database doesn't have, and returns their IDs. */
async function addFiles(files: any[], folderId: string | null, now: Date): Promise<string[]> {
    const folder = folderId ? await prisma.folder.findUnique({ where: { id: folderId } }) : null;
    if (folderId && !folder) return []; // It was deleted for good in the meantime

    const known = await prisma.file.findMany({ where: { id: { in: files.map(({ id }) => id) } }, select: { id: true } });
    const knownIds = new Set(known.map(({ id }) => id));
    const missing = files.filter(({ id }) => !knownIds.has(id));
    if (!missing.length) return [];

    const folderDeletedAt = folder?.deletedAt ?? null;
    const stateOf = (file: any) => file.deletedAt && !file.deletedWithFolder
        ? { deletedAt: now, deletedWithFolder: false }
        // The others are where their folder is. It may have been deleted or restored since the index was saved.
        : { deletedAt: folderDeletedAt, deletedWithFolder: folderDeletedAt !== null };
    const parts = missing.flatMap((file) =>
        (file.chunks ?? []).map((chunk: any) => ({ ...pick(chunk, ["chunkIndex", "telegramMessageId", "size"]), fileId: file.id })));
    const uploads = missing.filter((file) => file.upload).map((file) => {
        const { deduplicated, ...plan } = file.upload;
        return {
            fileId: file.id, fileName: file.name, mimeType: file.mimeType, size: file.size ?? 0, folderId,
            checksum: file.checksum, status: "COMPLETED" as const, deduplicated: Boolean(deduplicated), plan,
        };
    });
    await prisma.$transaction([
        prisma.file.createMany({ data: missing.map((file) => ({ ...pick(file, FILE_FIELDS), ...stateOf(file), folderId })) as any }),
        ...inBatches(parts, PARTS_PER_INSERT).map((data) => prisma.fileChunk.createMany({ data })),
        prisma.uploadSession.createMany({ data: uploads }),
    ]);
    return missing.map(({ id }) => id);
}

/**
 * An older index also lists files that were deleted for good since, and nothing in it tells them apart. Returns how
 * many of the added files are not in Telegram, or null if that is unknown: a whole vault takes too long to check here.
 */
async function countMissing(ids: string[]): Promise<number | null> {
    if (!ids.length) return 0;
    if (ids.length > MAX_CHECKED) return null;
    try {
        if (!(await isTelegramReady())) return null;
        return (await checkFiles(ids)).filter(({ status }) => status === "missing").length;
    } catch (error) {
        console.error("⚠️ Could not check the added files against Telegram:", error);
        return null;
    }
}
