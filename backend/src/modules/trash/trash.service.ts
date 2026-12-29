import path from "path";
import { Prisma } from "@prisma/client";
import { env } from "../../config/env";
import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import { withFolderLock, withFolderNameLock, withLock } from "../../lib/lock";
import { isTelegramReady } from "../../lib/telegram/auth";
import { renameTelegramFolderChannel } from "../../lib/telegram/channels";
import { deleteFileForever } from "../files/files.service";
import { summarize, summaryFields } from "../files/file-summary";
import { deleteFolderForever } from "../folders/folders.service";
import { aiLane, backupLane, embeddingLane, previewLane, StepResult, trashLane } from "../jobs/job-lane";

const DAY_MS = 24 * 60 * 60_000;
const MAX_PAGE_SIZE = 200;
const inTrash = { deletedAt: { not: null } };
/** Files to list by themselves. The others are part of their folder's entry. */
const onItsOwn = { ...inTrash, OR: [{ folderId: null }, { folder: { deletedAt: null } }] } satisfies Prisma.FileWhereInput;

export interface TrashSelection {
    files: string[];
    folders: string[];
}

/** Moves files to the trash. They stay in Telegram, and nothing else can reach them until they are restored. */
export async function trashFiles(ids: string[]): Promise<{ files: number }> {
    const { count } = await prisma.file.updateMany({ where: { id: { in: ids }, deletedAt: null }, data: { deletedAt: new Date() } });
    trashLane.jobAdded();
    return { files: count };
}

/** Moves a folder to the trash, with the files that are in it now. */
export async function trashFolder(id: string): Promise<void> {
    // Held so that an upload is either finished and goes with the folder, or finds that the folder is gone
    await withFolderLock(id, async () => {
        const deletedAt = new Date();
        const [{ count }] = await prisma.$transaction([
            prisma.folder.updateMany({ where: { id, deletedAt: null }, data: { deletedAt } }),
            prisma.file.updateMany({ where: { folderId: id, deletedAt: null }, data: { deletedAt, deletedWithFolder: true } }),
        ]);
        if (!count) throw new HttpError(404, "Folder not found");
    });
    trashLane.jobAdded();
}

/** The folders and one page of the files in the trash, the latest first. */
export async function listTrash(page = 1, limit = 100) {
    const take = Math.min(limit, MAX_PAGE_SIZE);
    const [folders, sizes, files, total] = await Promise.all([
        prisma.folder.findMany({ where: inTrash, orderBy: { deletedAt: "desc" }, select: { id: true, name: true, deletedAt: true } }),
        prisma.file.groupBy({ by: ["folderId"], where: { folder: inTrash }, _count: true, _sum: { size: true } }),
        prisma.file.findMany({
            where: onItsOwn, orderBy: [{ deletedAt: "desc" }, { id: "asc" }], skip: (page - 1) * take, take,
            select: { ...summaryFields, deletedAt: true },
        }),
        prisma.file.count({ where: onItsOwn }),
    ]);
    const contents = new Map(sizes.map((size) => [size.folderId, size]));
    return {
        days: env.trashDays,
        folders: folders.map((folder) => {
            const content = contents.get(folder.id);
            return { ...folder, fileCount: content?._count ?? 0, bytes: content?._sum.size ?? 0 };
        }),
        files: files.map(summarize),
        totalFiles: total,
        nextPage: page * take < total ? page + 1 : null,
    };
}

/** Adds a number before the extension if the name is taken. */
function freeName(name: string, extension: string, isTaken: (name: string) => boolean): string {
    let candidate = name;
    for (let number = 2; isTaken(candidate); number++) candidate = `${name.slice(0, name.length - extension.length)} (${number})${extension}`;
    return candidate;
}

/** What was restored, with its old name if that was taken by now. */
const restoredAs = (id: string, name: string, oldName: string) => ({ id, name, ...(name !== oldName && { oldName }) });
type Restored = { id: string; name: string; oldName?: string };

/** Restores files of one folder. Most keep their name, and those are restored in one step. */
const restoreFiles = (folderId: string | null, ids: string[]) => withFolderLock(folderId, async () => {
    // Some may have been deleted for good while this waited
    const files = await prisma.file.findMany({ where: { id: { in: ids }, folderId, ...inTrash }, select: { id: true, name: true, folder: true } });
    const folder = files[0]?.folder;
    if (folder?.deletedAt) throw new HttpError(409, `The folder "${folder.name}" is in the trash too. Restore it first.`, "FOLDER_IN_TRASH");

    const live = await prisma.file.findMany({ where: { folderId, deletedAt: null }, select: { name: true } });
    const taken = new Set(live.map(({ name }) => name));
    const restored = files.map(({ id, name: oldName }): Restored => {
        const name = freeName(oldName, path.posix.extname(oldName), (candidate) => taken.has(candidate));
        taken.add(name);
        return restoredAs(id, name, oldName);
    });
    const data = { deletedAt: null, deletedWithFolder: false };
    const [renamed, same] = [restored.filter(({ oldName }) => oldName), restored.filter(({ oldName }) => !oldName)];
    await prisma.$transaction([
        prisma.file.updateMany({ where: { id: { in: same.map(({ id }) => id) } }, data }),
        ...renamed.map(({ id, name }) => prisma.file.update({ where: { id }, data: { ...data, name } })),
    ]);
    return restored;
});

/** Restores a folder with the files that went into the trash with it. */
async function restoreFolder({ id, name: oldName }: { id: string; name: string }): Promise<Restored | null> {
    // Uploads that name their folder need one name for one folder, so another one may not get this name meanwhile
    return withFolderNameLock(oldName, () => withFolderLock(id, async () => {
        const live = await prisma.folder.findMany({ where: { deletedAt: null }, select: { name: true } });
        const taken = new Set(live.map(({ name }) => name.toLowerCase()));
        const name = freeName(oldName, "", (candidate) => taken.has(candidate.toLowerCase()));
        const [[folder]] = await prisma.$transaction([
            prisma.folder.updateManyAndReturn({ where: { id, ...inTrash }, data: { deletedAt: null, name } }),
            prisma.file.updateMany({ where: { folderId: id, deletedWithFolder: true }, data: { deletedAt: null, deletedWithFolder: false } }),
        ]);
        if (!folder) return null;

        if (name !== oldName) {
            await renameTelegramFolderChannel(folder.telegramId.toString(), folder.accessHash ?? undefined, name)
                .catch((error) => console.error(`⚠️ The channel of the folder "${name}" keeps its old name in Telegram:`, error));
        }
        return restoredAs(id, name, oldName);
    }));
}

/** Takes files and folders out of the trash. What is no longer in it is left out of the answer. */
export async function restore({ files, folders }: TrashSelection) {
    const restored = { folders: [] as Restored[], files: [] as Restored[] };
    for (const folder of await prisma.folder.findMany({ where: { id: { in: folders }, ...inTrash }, select: { id: true, name: true } })) {
        const result = await restoreFolder(folder);
        if (result) restored.folders.push(result);
    }
    const chosen = await prisma.file.findMany({ where: { id: { in: files }, ...inTrash }, select: { id: true, folderId: true } });
    for (const folderId of new Set(chosen.map((file) => file.folderId))) {
        const ids = chosen.filter((file) => file.folderId === folderId).map(({ id }) => id);
        restored.files.push(...await restoreFiles(folderId, ids));
    }
    // Jobs leave out what is in the trash
    for (const lane of [previewLane, aiLane, embeddingLane]) lane.jobAdded();
    return restored;
}

/**
 * Deletes from the trash for good. Something that can't be deleted now doesn't stop the others, and stays in the trash.
 * `before` is checked again right before each delete, so what was restored in the meantime is safe.
 */
async function deleteForGood({ files, folders }: TrashSelection, before: Date) {
    const result = { deleted: 0, failed: 0, reason: undefined as string | undefined };
    const attempt = async (work: Promise<boolean>) => {
        try {
            if (await work) result.deleted++;
        } catch (error: any) {
            console.error("⚠️ Something in the trash could not be deleted for good:", error);
            result.failed++;
            result.reason = error?.message;
        }
    };
    for (const id of folders) await attempt(deleteFolderForever(id, { deletedAt: { lt: before } }));
    for (const id of files) await attempt(deleteFileForever(id, { deletedAt: { lt: before } }));
    if (result.deleted) backupLane.jobAdded();
    return result;
}

/** What went into the trash before this time. The files of a folder in the trash are deleted with the folder. */
async function findTrashed(before: Date): Promise<TrashSelection> {
    const deletedAt = { lt: before };
    const [folders, files] = await Promise.all([
        prisma.folder.findMany({ where: { deletedAt }, select: { id: true } }),
        prisma.file.findMany({ where: { ...onItsOwn, deletedAt }, select: { id: true } }),
    ]);
    return { folders: folders.map(({ id }) => id), files: files.map(({ id }) => id) };
}

/** One at a time, so that emptying the trash twice doesn't report the same files as failed. */
const alone = <T>(work: () => Promise<T>) => withLock("trash", work);

export const deleteSelected = (selection: TrashSelection) => alone(() => deleteForGood(selection, new Date()));

export const emptyTrash = () => {
    // Chosen now, so nothing that is deleted while this runs goes with it
    const before = new Date();
    return alone(async () => deleteForGood(await findTrashed(before), before));
};

/** Deletes for good what has been in the trash long enough. */
export async function emptyExpired(): Promise<StepResult> {
    const before = new Date(Date.now() - env.trashDays * DAY_MS);
    const expired = await findTrashed(before);
    if (expired.files.length + expired.folders.length > 0 && await isTelegramReady()) await alone(() => deleteForGood(expired, before));

    const left = await prisma.file.count({ where: inTrash }) + await prisma.folder.count({ where: inTrash });
    return left > 0 ? "waiting" : "idle";
}
