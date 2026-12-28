import prisma from "../../lib/db/prisma";
import { PreviewStatus, Prisma } from "@prisma/client";

/**
 * Creates a new FilePreview record for a file.
 * 
 * @param data - The preview creation data
 * @param tx - Optional Prisma transaction client
 */
export const createPreview = async (
    data: Prisma.FilePreviewUncheckedCreateInput,
    tx?: Prisma.TransactionClient
) => {
    const client = tx || prisma;
    return client.filePreview.create({
        data,
    });
};

/**
 * Retrieves a preview record by its associated file ID.
 * 
 * @param fileId - The unique file ID
 * @param tx - Optional Prisma transaction client
 */
export const getPreviewByFileId = async (
    fileId: string,
    tx?: Prisma.TransactionClient
) => {
    const client = tx || prisma;
    return client.filePreview.findUnique({
        where: { fileId },
    });
};

/**
 * Marks the preview as successfully generated and stores thumbnail/preview details.
 * 
 * @param fileId - The unique file ID
 * @param data - Details about the generated thumbnail, preview resources, and metadata
 * @param tx - Optional Prisma transaction client
 */
export const markSuccess = async (
    fileId: string,
    data: {
        thumbnailUrl?: string | null;
        thumbnailSize?: number | null;
        thumbnailMimeType?: string | null;
        previewUrl?: string | null;
        previewMimeType?: string | null;
        previewSize?: number | null;
        metadata?: Prisma.InputJsonValue;
    },
    tx?: Prisma.TransactionClient
) => {
    const client = tx || prisma;
    return client.filePreview.update({
        where: { fileId },
        data: {
            ...data,
            status: PreviewStatus.COMPLETED,
            completedAt: new Date(),
            error: null,
        },
    });
};

/**
 * Marks the preview processing as failed and records the error message.
 * 
 * @param fileId - The unique file ID
 * @param error - The error description or stack trace
 * @param tx - Optional Prisma transaction client
 */
export const markFailed = async (
    fileId: string,
    error: string,
    tx?: Prisma.TransactionClient
) => {
    const client = tx || prisma;
    return client.filePreview.update({
        where: { fileId },
        data: {
            status: PreviewStatus.FAILED,
            error,
        },
    });
};

