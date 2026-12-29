import fs from "fs";
import path from "path";
import { createBLAKE3 } from "hash-wasm";
import { ArtifactMetadata } from "../utils/artifact.js";
import { blake3Of, generateBlake3, sha256 } from "../utils/checksum.js";
import { formatBytes } from "../utils/format.js";
import { logger } from "../utils/logger.js";
import { api, RemoteFile, UploadSession } from "./api-client.js";

/** The server takes larger files in parts of this size. */
export const PART_SIZE = 10 * 1024 * 1024;

class FileChangedError extends Error {
    constructor() {
        super("The file changed while it was being uploaded. Try again");
    }
}

/**
 * Sends the parts of a large file that the server does not have yet, then completes the upload.
 * Every part is read and hashed, so a file that changes meanwhile is refused, not stored corrupt.
 */
async function sendParts(filePath: string, session: UploadSession, checksum: string): Promise<RemoteFile> {
    const parts = [...session.plan?.chunks ?? []].sort((a, b) => a.index - b.index);
    const sent = (await createBLAKE3()).init();
    const file = await fs.promises.open(filePath);
    try {
        for (const part of parts) {
            const content = Buffer.alloc(part.size);
            const { bytesRead } = await file.read(content, 0, part.size, part.offset);
            if (bytesRead !== part.size) throw new FileChangedError();
            sent.update(content);

            const partChecksum = sha256(content);
            const progress = `${session.fileName}: part ${part.index + 1} of ${parts.length}`;
            if (part.status === "completed") {
                if (part.checksum !== partChecksum) throw new FileChangedError();
                logger.info(`  ${progress} is already stored`);
                continue;
            }
            await api.uploadPart(session.id, part.index, content, partChecksum);
            logger.info(`  ${progress} (${formatBytes(part.size)})`);
        }
    } finally {
        await file.close();
    }
    if (sent.digest("hex") !== checksum) throw new FileChangedError();
    return api.completeSession(session.id);
}

/** Also true if its file was deleted later. Then its parts are gone, and nothing may continue from them. */
const isFinished = (session: UploadSession) => session.status === "COMPLETED";

/** Finds an earlier upload of the same content that was interrupted, so only its missing parts are sent. */
async function findUnfinished(wanted: { fileName: string; size: number; folderId?: string; checksum: string }) {
    const sessions = await api.listSessions({ unfinished: "true", checksum: wanted.checksum });
    return sessions.find((session) =>
        session.isChunked && !isFinished(session) && session.checksum === wanted.checksum && session.size === wanted.size
        && session.fileName === wanted.fileName && (session.folderId ?? undefined) === wanted.folderId);
}

/**
 * Stores a local file and returns its record, once it is certain that the vault holds the same content.
 * Every upload belongs to a session, and the server finishes a session only once. So it can be repeated safely.
 */
export async function storeFile(filePath: string, options: {
    artifactMetadata: ArtifactMetadata;
    /** Its name in the vault. Defaults to the name on disk. */
    name?: string;
    folderId?: string;
    /** An upload to continue. Without it, an interrupted upload of the same large file is looked up. */
    sessionId?: string;
}): Promise<RemoteFile> {
    const { folderId, artifactMetadata } = options;
    const fileName = options.name ?? path.basename(filePath);
    const sizeOnDisk = fs.statSync(filePath).size;
    // A small file is read once, so what is hashed is also what is sent
    const content = sizeOnDisk > PART_SIZE ? null : fs.readFileSync(filePath);
    const size = content?.length ?? sizeOnDisk;
    const checksum = content ? await blake3Of(content) : await generateBlake3(filePath);

    const session = options.sessionId
        ? await api.getSession(options.sessionId)
        : (!content && await findUnfinished({ fileName, size, folderId, checksum }))
            || await api.createSession({ fileName, size, folderId, checksum, artifactMetadata });
    if (session.checksum && session.checksum !== checksum) {
        throw new Error("This upload was started with other content. Leave out --session to start a new one");
    }

    if (isFinished(session) && !session.fileId) {
        throw new Error("The file of this upload was deleted. Leave out --session to start a new one");
    }

    if (session.isChunked) {
        return sendParts(filePath, session, checksum).catch(async (error) => {
            // Its parts belong to different versions of the file, so nothing can continue from them
            if (error instanceof FileChangedError) await api.deleteSession(session.id).catch(() => {});
            throw error;
        });
    }

    const stored = await api.uploadFile(session, content ?? fs.readFileSync(filePath));
    if (stored.checksum !== checksum) {
        await api.deleteFile(stored.id, { permanent: true }).catch((error) => {
            throw new Error(`The server stored something else than was sent, and removing it failed. Use: fylo rm --permanent ${stored.id} (${error.message})`);
        });
        throw new Error("The server stored something else than was sent, so the new copy was removed. Try again");
    }
    return stored;
}
