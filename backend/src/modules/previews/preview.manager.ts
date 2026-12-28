import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import prisma from "../../lib/db/prisma";
import { readStoredFile } from "../../lib/telegram/stored-file";
import { withTempDir } from "../../lib/temp-files";
import { PreviewStatus } from "@prisma/client";
import { globalProcessorRegistry, ProcessorRegistry } from "./processors/registry";
import {
    createPreview,
    markSuccess,
    markFailed
} from "./previews.repository";
import { globalStorageProvider } from "../storage/storage.factory";

/** A preview that has been in progress this long was cut off, for example by a restart. */
export const STALL_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Orchestrator responsible for managing the file preview generation lifecycle.
 * Coordinates file downloads, matching processors, storing outputs, and error handling.
 */
export class PreviewManager {
    private readonly registry: ProcessorRegistry;
    private readonly previewsDir: string;
    
    // Production limits
    private readonly maxFileSize: number = 500 * 1024 * 1024; // 500 MB limit
    private readonly stallTimeoutMs: number = STALL_TIMEOUT_MS;

    constructor(registry: ProcessorRegistry = globalProcessorRegistry) {
        this.registry = registry;
        this.previewsDir = path.join(process.cwd(), "uploads", "previews");
        
        // Ensure previews storage directory exists
        if (!fs.existsSync(this.previewsDir)) {
            fs.mkdirSync(this.previewsDir, { recursive: true });
        }
    }

    /**
     * Processes preview generation for a given file ID.
     * Implements concurrency checks, retry policies, and cleanup.
     * 
     * @param fileId - Database ID of the File to process
     */
    public async processFilePreview(fileId: string): Promise<void> {
        // 1. Fetch file record from database with existing preview if any
        const fileRecord = await prisma.file.findUnique({
            where: { id: fileId },
            include: { folder: true, preview: true, chunks: { orderBy: { chunkIndex: "asc" } } }
        });

        if (!fileRecord) {
            console.error(`[PreviewManager] File not found in database: ${fileId}`);
            return;
        }

        const mimeType = fileRecord.mimeType || "application/octet-stream";
        const fileName = fileRecord.name;
        const fileSize = fileRecord.size || 0;

        // 2. Validate file size constraints to protect disk and memory
        if (fileSize > this.maxFileSize) {
            console.log(`[PreviewManager] File size (${fileSize} bytes) exceeds limit (${this.maxFileSize} bytes). Skipping.`);
            await this.ensurePreviewRecord(fileId, PreviewStatus.SKIPPED, {
                reason: "File exceeds maximum size limit for preview generation."
            });
            return;
        }

        // 3. Select appropriate processor
        const processor = this.registry.getProcessor(mimeType, fileName);
        if (!processor) {
            console.log(`[PreviewManager] No processor found for file: ${fileName} (${mimeType}). Marking as SKIPPED.`);
            await this.ensurePreviewRecord(fileId, PreviewStatus.SKIPPED, {
                reason: "No matching preview processor found for this file type."
            });
            return;
        }

        // 4. Retrieve or create the FilePreview record
        let previewRecord = fileRecord.preview;
        if (!previewRecord) {
            previewRecord = await createPreview({
                fileId,
                status: PreviewStatus.PENDING
            });
        }

        // 5. Concurrency & state validation
        if (previewRecord.status === PreviewStatus.COMPLETED) {
            console.log(`[PreviewManager] Preview for file ${fileId} already completed. Skipping.`);
            return;
        }

        if (previewRecord.status === PreviewStatus.SKIPPED) {
            console.log(`[PreviewManager] Preview for file ${fileId} is marked as SKIPPED. Skipping.`);
            return;
        }

        if (previewRecord.attempts >= previewRecord.maxAttempts) {
            console.log(`[PreviewManager] Max retry attempts (${previewRecord.maxAttempts}) reached for file ${fileId}.`);
            if (previewRecord.status !== PreviewStatus.FAILED) {
                await markFailed(fileId, "Maximum retry attempts exceeded.");
            }
            return;
        }

        // Check if another worker is active on this record
        if (previewRecord.status === PreviewStatus.PROCESSING) {
            const startedAt = previewRecord.startedAt;
            // Older versions copied unfinished previews without a start time, and nothing is working on those
            const isStalled = !startedAt || Date.now() - startedAt.getTime() > this.stallTimeoutMs;
            if (!isStalled) {
                console.log(`[PreviewManager] Preview for file ${fileId} is currently being processed by another worker. Skipping.`);
                return;
            }
            console.log(`[PreviewManager] Preview for file ${fileId} is stalled in PROCESSING. Picking it up.`);
        }

        // 6. Atomic state transition check to claim the task
        const claimResult = await prisma.filePreview.updateMany({
            where: {
                fileId,
                OR: [
                    { status: PreviewStatus.PENDING },
                    { status: PreviewStatus.FAILED },
                    { status: PreviewStatus.PROCESSING, startedAt: null },
                    { 
                        status: PreviewStatus.PROCESSING,
                        startedAt: { lt: new Date(Date.now() - this.stallTimeoutMs) }
                    }
                ]
            },
            data: {
                status: PreviewStatus.PROCESSING,
                startedAt: new Date(),
                lastAttemptAt: new Date(),
                // Counted here and not on failure, so a file that crashes the server is not retried forever
                attempts: { increment: 1 },
                error: null
            }
        });

        if (claimResult.count === 0) {
            console.log(`[PreviewManager] Failed to claim task for file ${fileId}. Likely claimed by another worker.`);
            return;
        }

        const savedUrls: string[] = [];
        const save = async ({ buffer, mimeType }: { buffer: Buffer; mimeType: string }, prefix: string, folder: string) => {
            const url = await globalStorageProvider.upload(buffer, {
                fileName: `${prefix}_${fileId}_${Date.now()}.${mimeType.split("/")[1]}`,
                mimeType,
                folder,
            });
            savedUrls.push(url);
            return { url, size: buffer.length, mimeType };
        };

        try {
            // 7. Download the file from Telegram and execute the processor
            console.log(`[PreviewManager] Processing ${fileName} with "${processor.name}"...`);
            const result = await withTempDir(async (dir) => {
                const localPath = path.join(dir, "source"); // The stored name is user input, so never use it as a path
                await pipeline(Readable.from(readStoredFile(fileRecord)), fs.createWriteStream(localPath));
                return processor.process({ fileId, fileName, mimeType, size: fileSize, localPath });
            });

            // 8. Save generated assets (Thumbnail & Preview) to configured storage provider
            const thumbnail = result.thumbnail && await save(result.thumbnail, "thumb", "thumbnails");
            const preview = result.preview && await save(result.preview, "prev", "previews");

            // 9. Update database status to COMPLETED
            await markSuccess(fileId, {
                thumbnailUrl: thumbnail?.url,
                thumbnailSize: thumbnail?.size,
                thumbnailMimeType: thumbnail?.mimeType,
                previewUrl: preview?.url,
                previewSize: preview?.size,
                previewMimeType: preview?.mimeType,
                metadata: result.metadata,
            });
            console.log(`[PreviewManager] Preview successfully completed for file: ${fileName}`);

        } catch (error: any) {
            console.error(`[PreviewManager] Processing error for file ${fileName}:`, error);

            // Nothing points at these now, for example because the file was deleted in the meantime
            for (const url of savedUrls) {
                await globalStorageProvider.delete(url).catch((error) => console.error(`⚠️ Could not delete the preview image ${url}:`, error));
            }

            const errorMessage = error?.message || String(error);
            const isLastAttempt = previewRecord.attempts + 1 >= previewRecord.maxAttempts;
            await prisma.filePreview.updateMany({
                where: { fileId },
                data: isLastAttempt
                    ? { status: PreviewStatus.FAILED, error: `Failed after max attempts. Last error: ${errorMessage}` }
                    : { status: PreviewStatus.PENDING, error: errorMessage },
            });
        }
    }

    /**
     * Helper to guarantee a FilePreview record exists with a specific status and metadata.
     */
    private async ensurePreviewRecord(
        fileId: string,
        status: PreviewStatus,
        metadata?: any
    ): Promise<void> {
        const existing = await prisma.filePreview.findUnique({
            where: { fileId }
        });

        if (existing) {
            await prisma.filePreview.update({
                where: { fileId },
                data: {
                    status,
                    ...(metadata && { metadata })
                }
            });
        } else {
            await createPreview({
                fileId,
                status,
                ...(metadata && { metadata })
            });
        }
    }
}

// Global manager instance
export const globalPreviewManager = new PreviewManager();
