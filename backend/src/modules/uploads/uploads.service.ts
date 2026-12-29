import { randomUUID } from "crypto";
import fs from "fs";
import { Folder, Prisma, UploadSession } from "@prisma/client";
import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import { withFolderLock, withLock } from "../../lib/lock";
import { client } from "../../lib/telegram/client";
import { withStallLimit, withTelegramRetries } from "../../lib/telegram/requests";
import { fetchMessages, findOwnMessages, findProblem, storedParts, telegramPeer, withStorage } from "../../lib/telegram/stored-file";
import { sendDocument } from "../../lib/telegram/upload";
import { scheduleAiProcessing } from "../ai-processing/ai-processing.service";
import { findFolder } from "../folders/folders.repository";
import { createPreviewJob } from "../previews/previews.service";
import { blake3File, sha256 } from "./checksums";
import { locationOf, partName, splitIntoParts, StoredLocation, storeFile } from "./store-file";
import { ArtifactMetadata, PlannedChunk, UploadPlan } from "./uploads.types";

/** The size column is a 32-bit number. */
export const MAX_FILE_SIZE = 2 ** 31 - 1;

const ARTIFACT_FIELDS = [
    "projectName", "projectVersion", "commitHash", "branchName", "buildEnv", "uploaderName", "uploaderEmail",
] as const;

const planOf = (session: UploadSession) => session.plan as unknown as UploadPlan | null;
const asJson = (plan: UploadPlan) => plan as unknown as Prisma.InputJsonObject;

async function requireFolder(folderId?: string | null): Promise<Folder | null> {
    if (!folderId) return null;
    const folder = await findFolder(folderId);
    if (!folder) throw new HttpError(404, `There is no folder ${folderId}. It may have been deleted.`);
    return folder;
}

export async function requireSession(id: string): Promise<UploadSession> {
    const session = await prisma.uploadSession.findUnique({ where: { id } });
    if (!session) throw new HttpError(404, "Upload session not found");
    return session;
}

export const listSessions = (filter: { unfinished?: boolean; checksum?: string } = {}) =>
    prisma.uploadSession.findMany({
        where: { ...(filter.unfinished && { fileId: null, status: { not: "COMPLETED" } }), ...(filter.checksum && { checksum: filter.checksum }) },
        orderBy: { createdAt: "desc" },
        take: 50,
    });

export async function createSession(details: {
    fileName: string;
    size: number;
    mimeType?: string;
    folderId?: string;
    checksum?: string;
    artifactMetadata?: ArtifactMetadata;
}): Promise<UploadSession> {
    const { fileName, size, mimeType, checksum, artifactMetadata = {} } = details;
    if (typeof fileName !== "string" || !fileName.trim()) throw new HttpError(400, "A file name is required");
    if (!Number.isInteger(size) || size < 0) throw new HttpError(400, "size must be the number of bytes in the file");
    if (size > MAX_FILE_SIZE) throw new HttpError(413, "Files can be up to 2 GB");
    const folder = await requireFolder(details.folderId);

    const chunks: PlannedChunk[] = splitIntoParts(size).map((part) => ({ ...part, status: "pending" }));
    return prisma.uploadSession.create({
        data: {
            fileName,
            size,
            mimeType: mimeType || null,
            folderId: folder?.id ?? null,
            checksum: checksum || null,
            isChunked: chunks.length > 1,
            totalChunks: chunks.length,
            plan: asJson({ chunks }),
            tags: Array.isArray(artifactMetadata.tags) ? artifactMetadata.tags.map(String) : [],
            ...Object.fromEntries(ARTIFACT_FIELDS.map((field) => [field, artifactMetadata[field] || null])),
        },
    });
}

/** Adds the file and closes its session together, so a repeated request finds the file instead of adding another. */
async function recordFile(session: UploadSession, location: StoredLocation, details: {
    size: number;
    checksum: string | null;
    mimeType?: string | null;
    deduplicated?: boolean;
    plan?: UploadPlan;
}) {
    const { chunks, ...position } = location;
    const id = randomUUID();
    const [file] = await prisma.$transaction([
        prisma.file.create({
            data: {
                id,
                name: session.fileName,
                size: details.size,
                checksum: details.checksum,
                mimeType: details.mimeType ?? session.mimeType,
                folderId: session.folderId,
                tags: session.tags,
                ...Object.fromEntries(ARTIFACT_FIELDS.map((field) => [field, session[field]])),
                ...position,
                chunks: { create: chunks },
            },
        }),
        prisma.uploadSession.update({
            where: { id: session.id },
            data: {
                status: "COMPLETED",
                fileId: id,
                size: details.size,
                checksum: details.checksum,
                deduplicated: details.deduplicated ?? false,
                ...(details.plan && { plan: asJson(details.plan) }),
            },
        }),
    ]);
    return file;
}

/**
 * Finds a stored file whose messages a new upload can safely point at.
 * Message IDs only mean something inside one channel, so the match must be in the same folder.
 * The checksum must be one this server computed from the bytes, and records that are themselves
 * duplicates are skipped, because older ones can point at the wrong channel or miss their parts.
 * Telegram must still hold the bytes, so uploading a damaged file again stores a fresh copy.
 */
async function findReusableFile(checksum: string, folderId: string | null) {
    const candidates = await prisma.file.findMany({
        where: { checksum, folderId },
        include: { ...withStorage, preview: true, uploadSession: true },
    });

    for (const file of candidates) {
        const { uploadSession } = file;
        if (!uploadSession || uploadSession.deduplicated) continue;
        if (planOf(uploadSession)?.metadata?.checksum !== checksum) continue;

        const messages = await fetchMessages(file.folder, storedParts(file).map((part) => part.messageId));
        if (!findProblem(file, messages)) return file;
    }
    return null;
}

/** Previews and AI are extras. A failure there must not fail an upload that is already stored. */
async function startProcessing(fileId: string, source?: NonNullable<Awaited<ReturnType<typeof findReusableFile>>>) {
    try {
        if (source?.preview?.status === "COMPLETED") {
            const { id, fileId: _, metadata, ...preview } = source.preview;
            await prisma.filePreview.create({ data: { ...preview, metadata: metadata ?? undefined, fileId } });
        } else {
            await createPreviewJob(fileId);
        }
    } catch (error) {
        console.error(`⚠️ Could not schedule a preview for file ${fileId}:`, error);
    }
    scheduleAiProcessing(fileId);
}

/** The file a finished upload became, or null while it is unfinished. */
async function finishedFile(session: UploadSession) {
    await requireExistingFile(session);
    if (!session.fileId) return null;
    return { file: await prisma.file.findUniqueOrThrow({ where: { id: session.fileId } }), deduplicated: session.deduplicated };
}

/** The plan of a finished upload still lists its parts as stored, even when the file was deleted since. */
async function requireExistingFile({ status, fileId }: UploadSession): Promise<void> {
    if (status !== "COMPLETED") return;
    if (!fileId || !(await prisma.file.findUnique({ where: { id: fileId, deletedAt: null } }))) {
        throw new HttpError(409, "The file of this upload was deleted. Start a new upload.", "FILE_DELETED");
    }
}

/** Stores a file that has arrived whole. With a session, the session decides its name and folder. */
export async function uploadFile(upload: {
    filePath: string;
    originalName: string;
    mimeType?: string;
    folderId?: string;
    sessionId?: string;
    artifactMetadata?: ArtifactMetadata;
}) {
    const { filePath, originalName, mimeType, folderId, artifactMetadata } = upload;
    const { size } = await fs.promises.stat(filePath);
    const { id } = upload.sessionId
        ? await requireSession(upload.sessionId)
        : await createSession({ fileName: originalName, size, mimeType, folderId, artifactMetadata });

    return withLock(`session:${id}`, async () => {
        const session = await requireSession(id);
        const finished = await finishedFile(session);
        if (finished) return finished;

        try {
            const folder = await requireFolder(session.folderId);
            const checksum = await blake3File(filePath);
            const details = { size, checksum, mimeType, plan: { chunks: [], metadata: { checksum } } };

            const duplicate = await withFolderLock(session.folderId, async () => {
                const source = await findReusableFile(checksum, session.folderId);
                if (!source) return null;
                const { telegramMessageId, isChunked, totalChunks } = source;
                const chunks = source.chunks.map(({ chunkIndex, telegramMessageId, size }) => ({ chunkIndex, telegramMessageId, size }));
                const location = { telegramMessageId, isChunked, totalChunks, chunks };
                return { source, file: await recordFile(session, location, { ...details, deduplicated: true }) };
            });
            if (duplicate) {
                await startProcessing(duplicate.file.id, duplicate.source);
                return { file: duplicate.file, deduplicated: true };
            }

            const location = await storeFile(folder, session.fileName, filePath, size);
            const file = await withFolderLock(session.folderId, async () => {
                await requireFolder(session.folderId);
                return recordFile(session, location, details);
            });
            await startProcessing(file.id);
            return { file, deduplicated: false };
        } catch (error) {
            await prisma.uploadSession.updateMany({ where: { id, fileId: null }, data: { status: "FAILED" } }).catch(() => {});
            throw error;
        }
    });
}

function requireChunk(session: UploadSession, index: number): PlannedChunk {
    const chunk = planOf(session)?.chunks?.find((candidate) => candidate.index === index);
    if (!chunk) throw new HttpError(400, `This upload has no part ${index}`);
    return chunk;
}

/** Stores one part of a large file. Sending a part again is harmless. */
export async function uploadChunk(sessionId: string, index: number, filePath: string, expectedChecksum?: string) {
    return withLock(`chunk:${sessionId}:${index}`, async () => {
        const session = await requireSession(sessionId);
        await requireExistingFile(session);
        const chunk = requireChunk(session, index);

        const { size } = await fs.promises.stat(filePath);
        if (size !== chunk.size) throw new HttpError(400, `Part ${index} is ${size} bytes but should be ${chunk.size}`);
        const data = await fs.promises.readFile(filePath);
        const checksum = sha256(data);
        if (expectedChecksum && checksum !== expectedChecksum) throw new HttpError(400, `Part ${index} was damaged on the way`);

        if (chunk.status === "completed") {
            if (chunk.checksum !== checksum) throw new HttpError(409, `Part ${index} was already sent with other content. Start a new upload.`);
            return chunk;
        }

        const folder = await requireFolder(session.folderId);
        const telegramMessageId = await sendDocument(folder, partName(session.fileName, index), data);
        const completed: PlannedChunk = { ...chunk, checksum, status: "completed", telegramMessageId };
        // Parts can arrive at the same time, so change this one in the plan as it is now
        await withLock(`session:${sessionId}`, async () => {
            const plan = planOf(await requireSession(sessionId))!;
            const chunks = plan.chunks.map((other) => (other.index === index ? completed : other));
            await prisma.uploadSession.update({ where: { id: sessionId }, data: { status: "UPLOADING", plan: asJson({ ...plan, chunks }) } });
        }).catch(async (error) => {
            // The upload was cancelled while this part was on its way, so nothing would remember the message
            if (error instanceof HttpError && error.status === 404) {
                await withTelegramRetries(() => withStallLimit(() => client.deleteMessages(telegramPeer(folder), [telegramMessageId], { revoke: true })));
            }
            throw error;
        });
        return completed;
    });
}

/** Turns the parts of a large file into a file, once all of them are stored. */
export async function completeSession(sessionId: string) {
    return withLock(`session:${sessionId}`, async () => {
        const session = await requireSession(sessionId);
        const finished = await finishedFile(session);
        if (finished) return finished;

        const chunks = planOf(session)?.chunks ?? [];
        const missing = chunks.filter((chunk) => chunk.status !== "completed").map((chunk) => chunk.index);
        if (!chunks.length || missing.length) throw new HttpError(400, `Parts still to be sent: ${missing.join(", ") || "all"}`);

        const parts = [...chunks].sort((a, b) => a.index - b.index).map(({ index, size, telegramMessageId }) => ({ index, size, telegramMessageId: telegramMessageId! }));
        const file = await withFolderLock(session.folderId, async () => {
            await requireFolder(session.folderId);
            return recordFile(session, locationOf(parts), { size: session.size, checksum: session.checksum });
        });
        await startProcessing(file.id);
        return { file, deduplicated: false };
    });
}

/** Drops an upload that will not be finished, with the parts Telegram already has. */
export async function deleteSession(sessionId: string) {
    return withLock(`session:${sessionId}`, async () => {
        const { fileId, folderId, fileName, size, status, createdAt, plan } = await requireSession(sessionId);
        if (fileId) throw new HttpError(409, "This upload is already finished. Delete the file instead.");

        // Once an upload is finished, its messages belong to the file, and a duplicate may still use them
        const chunks = status === "COMPLETED" ? [] : (plan as unknown as UploadPlan | null)?.chunks ?? [];
        const stored = chunks.filter((chunk) => chunk.telegramMessageId);
        // It may be in the trash
        const folder = folderId ? await prisma.folder.findUnique({ where: { id: folderId } }) : null;
        if (stored.length && (folder || !folderId)) {
            const parts = stored.map((chunk) => ({ chunkIndex: chunk.index, size: chunk.size, telegramMessageId: chunk.telegramMessageId! }));
            const messageIds = await findOwnMessages({ name: fileName, size, telegramMessageId: 0, isChunked: true, folder, chunks: parts, createdAt });
            if (messageIds.length) {
                await withTelegramRetries(() => withStallLimit(() => client.deleteMessages(telegramPeer(folder), messageIds, { revoke: true })));
            }
        }
        await prisma.uploadSession.delete({ where: { id: sessionId } });
    });
}
