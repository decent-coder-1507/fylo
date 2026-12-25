import fs from "fs";
import path from "path";
import prisma from "../../lib/db/prisma";
import { fetchMessages, findProblem, storedParts, telegramPeer, withStorage } from "../../lib/telegram/stored-file";

/**
 * Resolves a folder identifier to the Telegram Peer target (InputPeerChannel or BigInt ID)
 * and retrieves the corresponding database folder record if available.
 */
export async function resolveTelegramTarget(folderId?: string): Promise<{
    target: any;
    dbFolderId: string | null;
}> {
    let target: any = "me";
    let dbFolderId: string | null = null;

    if (folderId) {
        let folder = await prisma.folder.findUnique({
            where: { id: folderId },
        });

        if (!folder) {
            try {
                const numericFolderId = BigInt(folderId);
                folder = await prisma.folder.findUnique({
                    where: { telegramId: numericFolderId },
                });
            } catch (err) {
                // Ignore if not a valid BigInt string
            }
        }

        if (folder) {
            dbFolderId = folder.id;
            target = telegramPeer(folder);
        }
    }

    return { target, dbFolderId };
}

/**
 * Finds a stored file whose Telegram messages a new upload can safely point at.
 * Message IDs only mean something inside one channel, so the match must be in the same folder.
 * The checksum must be one this server computed from the bytes, and records that are themselves
 * duplicates are skipped, because older ones can point at the wrong channel or miss their chunks.
 * Telegram must still hold the bytes, so uploading a damaged file again stores a fresh copy.
 */
export async function findReusableFile(checksum: string, dbFolderId: string | null) {
    if (!checksum) return null;

    const candidates = await prisma.file.findMany({
        where: { checksum, folderId: dbFolderId },
        include: { ...withStorage, preview: true, uploadSession: true },
    });

    for (const file of candidates) {
        const { uploadSession } = file;
        if (!uploadSession || uploadSession.deduplicated) continue;
        if ((uploadSession.plan as any)?.metadata?.checksum !== checksum) continue;

        const messages = await fetchMessages(file.folder, storedParts(file).map((part) => part.messageId));
        if (!findProblem(file, messages)) return file;
    }
    return null;
}

/**
 * Cleans up the temporary local file on disk and its containing directory (if generated under uploads).
 */
export async function cleanupTempFile(filePath: string): Promise<void> {
    try {
        if (fs.existsSync(filePath)) {
            await fs.promises.unlink(filePath);
            
            const parentDir = path.dirname(filePath);
            const uploadsBaseDir = path.join(process.cwd(), "uploads");
            
            // Only clean up the subdirectory if it's not the base uploads directory itself
            if (parentDir.includes("uploads") && parentDir !== uploadsBaseDir) {
                // Read directory contents to ensure it is empty before removing
                const files = await fs.promises.readdir(parentDir);
                if (files.length === 0) {
                    await fs.promises.rmdir(parentDir);
                }
            }
        }
    } catch (cleanupErr) {
        console.error("⚠️ Failed to clean up local uploaded file:", cleanupErr);
    }
}
