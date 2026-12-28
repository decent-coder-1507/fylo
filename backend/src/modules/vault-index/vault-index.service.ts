import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import { withStorage } from "../../lib/telegram/stored-file";

/**
 * The index is the database's map of which Telegram messages hold which files. With a saved copy, a
 * lost database can be rebuilt. It holds names and locations, not file contents or share links.
 */
const FORMAT = "fylo-index";
const VERSION = 1;
const PAGE_SIZE = 500;
/** Postgres takes a limited number of values in one statement, and a large file has hundreds of parts. */
const PARTS_PER_INSERT = 5000;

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

    // What was in the trash gets its full time there again. It may have been restored after the index was saved.
    const now = new Date();
    const deletedAt = (entry: any) => (entry.deletedAt ? now : null);

    const added = { folders: 0, files: 0 };
    const folders = new Map<string, { id: string; deletedAt: Date | null }>();
    for (const folder of index.folders) {
        const telegramId = BigInt(folder.telegramId);
        let existing = await prisma.folder.findUnique({ where: { telegramId } });
        if (!existing) {
            existing = await prisma.folder.create({
                data: { ...pick(folder, FOLDER_FIELDS), deletedAt: deletedAt(folder), telegramId } as any,
            });
            added.folders++;
        }
        folders.set(folder.id, existing);
    }

    // In batches, because a large vault on a remote database would otherwise take hours
    const files = [...new Map<string, any>(index.files.map((file: any) => [file.id, file])).values()];
    for (const batch of inBatches(files, PAGE_SIZE)) {
        const known = await prisma.file.findMany({ where: { id: { in: batch.map(({ id }) => id) } }, select: { id: true } });
        const knownIds = new Set(known.map(({ id }) => id));
        const missing = batch.filter(({ id }) => !knownIds.has(id));
        if (!missing.length) continue;

        const folderOf = (file: any) => (file.folderId ? folders.get(file.folderId)! : null);
        // Its folder may have gone into the trash since. Then so does the file, or it would look safe until the folder is deleted.
        const stateOf = (file: any) => {
            const folder = folderOf(file);
            return folder?.deletedAt && !file.deletedAt ? { deletedAt: folder.deletedAt, deletedWithFolder: true } : { deletedAt: deletedAt(file) };
        };
        const parts = missing.flatMap((file) =>
            (file.chunks ?? []).map((chunk: any) => ({ ...pick(chunk, ["chunkIndex", "telegramMessageId", "size"]), fileId: file.id })));
        const uploads = missing.filter((file) => file.upload).map((file) => {
            const { deduplicated, ...plan } = file.upload;
            return {
                fileId: file.id, fileName: file.name, mimeType: file.mimeType, size: file.size ?? 0, folderId: folderOf(file)?.id ?? null,
                checksum: file.checksum, status: "COMPLETED" as const, deduplicated: Boolean(deduplicated), plan,
            };
        });
        await prisma.$transaction([
            prisma.file.createMany({
                data: missing.map((file) => ({ ...pick(file, FILE_FIELDS), ...stateOf(file), folderId: folderOf(file)?.id ?? null })) as any,
            }),
            ...inBatches(parts, PARTS_PER_INSERT).map((data) => prisma.fileChunk.createMany({ data })),
            prisma.uploadSession.createMany({ data: uploads }),
        ]);
        added.files += missing.length;
    }

    return { added, skipped: { folders: index.folders.length - added.folders, files: index.files.length - added.files } };
}
