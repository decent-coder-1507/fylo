import { createPreview, getPreviewByFileId } from "./previews.repository";
import { decodeText } from "./decode-text";
import { previewLane } from "../jobs/job-lane";
import { PreviewStatus, Prisma } from "@prisma/client";
import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import fs from "fs";
import path from "path";
import { readStoredFile, withStorage } from "../../lib/telegram/stored-file";
import { globalStorageProvider } from "../storage/storage.factory";

/**
 * Creates and registers a new preview job in the database.
 * 
 * @param fileId - Database ID of the File to generate a preview for
 * @returns The created FilePreview record
 */
export const createPreviewJob = async (fileId: string) => {
    // Fetch file to check if it is a text file
    const fileRecord = await prisma.file.findUnique({
        where: { id: fileId }
    });

    const isText = fileRecord
        ? getTextFileTypeInfo(fileRecord.mimeType, fileRecord.name).isText
        : false;

    if (isText) {
        // Text-based files don't need background processing; they are served on-demand.
        // Mark as COMPLETED immediately with null urls (meaning text-based content).
        return await createPreview({
            fileId,
            status: PreviewStatus.COMPLETED,
        });
    }

    // The record is the job. The worker takes it from the database.
    const preview = await createPreview({
        fileId,
        status: PreviewStatus.PENDING,
    });

    previewLane.jobAdded();

    return preview;
};

/** Makes a preview that failed or was skipped again, with all its attempts. */
export const retryPreview = async (fileId: string) => {
    await prisma.filePreview.updateMany({
        where: { fileId, status: { in: [PreviewStatus.FAILED, PreviewStatus.SKIPPED] } },
        data: {
            status: PreviewStatus.PENDING, attempts: 0, lastAttemptAt: null, startedAt: null, error: null, metadata: Prisma.DbNull,
        },
    });
    const preview = await getOrCreateFilePreview(fileId);
    previewLane.wake();
    return preview;
};

/**
 * Retrieves the preview record for a file. If no preview record exists, 
 * it automatically creates and queues a new preview generation job.
 * 
 * @param fileId - The unique file ID
 */
export const getOrCreateFilePreview = async (fileId: string) => {
    // 1. Verify that the file exists in the database
    const fileRecord = await prisma.file.findUnique({
        where: { id: fileId, deletedAt: null }
    });
    if (!fileRecord) {
        throw new HttpError(404, "File not found");
    }

    // 2. Fetch the preview record
    let preview = await getPreviewByFileId(fileId);

    // 3. Check if it's a text/code file to mark it completed instantly
    const fileTypeInfo = getTextFileTypeInfo(fileRecord.mimeType, fileRecord.name);
    if (fileTypeInfo.isText) {
        if (!preview) {
            console.log(`[PreviewService] Text file ${fileId} has no preview record. Creating COMPLETED.`);
            preview = await createPreview({
                fileId,
                status: PreviewStatus.COMPLETED
            });
        } else if (preview.status !== PreviewStatus.COMPLETED) {
            console.log(`[PreviewService] Text file ${fileId} has non-completed status (${preview.status}). Upgrading to COMPLETED.`);
            preview = await prisma.filePreview.update({
                where: { fileId },
                data: { status: PreviewStatus.COMPLETED }
            });
        }
        return preview;
    }

    // 4. If no preview record exists for non-text file, start a new preview generation job on-demand
    if (!preview) {
        console.log(`[PreviewService] No preview record found for file ${fileId}. Spawning new preview job.`);
        preview = await createPreviewJob(fileId);
    }

    return preview;
};

/**
 * Removes a file's thumbnail and preview image, except those another file still uses. Call it before the file's
 * record is deleted. The preview goes back to waiting, so it is made again if the file stays after all.
 */
export const deletePreviewAssets = async (fileId: string) => {
    const preview = await getPreviewByFileId(fileId);
    const urls = [preview?.thumbnailUrl, preview?.previewUrl].filter((url) => typeof url === "string");
    if (urls.length === 0) return;

    // First, so that when copies are deleted one after another, the last one finds the images unused
    await prisma.filePreview.updateMany({
        where: { fileId },
        data: { status: PreviewStatus.PENDING, attempts: 0, lastAttemptAt: null, thumbnailUrl: null, previewUrl: null },
    });
    for (const url of urls) {
        const users = await prisma.filePreview.count({ where: { OR: [{ thumbnailUrl: url }, { previewUrl: url }] } });
        if (users > 0) continue;
        // Previews are extras, so storage trouble must not keep a file from being deleted
        await globalStorageProvider.delete(url).catch((error) => console.error(`⚠️ Could not delete the preview image ${url}:`, error));
    }
};

/**
 * Resolves the preview or thumbnail file details.
 * 
 * @param fileId - The unique file ID
 * @param type - Either 'thumbnail' or 'preview'
 * @returns Details of the asset, including whether it's local or remote
 */
export const getLocalPreviewAsset = async (fileId: string, type: "thumbnail" | "preview") => {
    const preview = await getPreviewByFileId(fileId);
    if (!preview) {
        throw new HttpError(404, "Preview not found");
    }

    if (preview.status !== PreviewStatus.COMPLETED) {
        throw new HttpError(404, `The preview is not ready (status: ${preview.status})`);
    }

    const relativePath = type === "thumbnail" ? preview.thumbnailUrl : preview.previewUrl;
    const mimeType = type === "thumbnail" ? preview.thumbnailMimeType : preview.previewMimeType;

    if (!relativePath) {
        throw new HttpError(404, `This file has no ${type} image`);
    }

    // If it's a remote URL (e.g. Cloudinary or Cloudflare R2), flag it so controller can redirect
    if (relativePath.startsWith("http://") || relativePath.startsWith("https://")) {
        return { isRemote: true, url: relativePath };
    }

    // Resolve physical path on disk for local assets
    const physicalPath = path.join(process.cwd(), relativePath);
    if (!fs.existsSync(physicalPath)) {
        throw new HttpError(404, `The ${type} image is no longer on disk`);
    }

    return {
        isRemote: false,
        physicalPath,
        mimeType: mimeType || "application/octet-stream",
    };
};

/**
 * Helper to determine if a file is a supported text-based format and identify the coding language.
 */
export const getTextFileTypeInfo = (mimeType: string | null, fileName: string) => {
    const ext = path.extname(fileName).toLowerCase();
    // The name of a synced file includes its path
    const baseName = path.basename(fileName).toLowerCase();
    const mime = (mimeType || "").toLowerCase();

    // 1. Markdown
    if (ext === ".md" || ext === ".markdown" || mime === "text/markdown") {
        return { isText: true, type: "markdown", language: "markdown" };
    }

    // 2. JSON
    if (ext === ".json" || mime === "application/json") {
        return { isText: true, type: "json", language: "json" };
    }

    // 3. Common Code Extensions
    const codeExtensions: Record<string, string> = {
        ".js": "javascript",
        ".jsx": "javascript",
        ".ts": "typescript",
        ".tsx": "typescript",
        ".html": "html",
        ".htm": "html",
        ".css": "css",
        ".py": "python",
        ".go": "go",
        ".rs": "rust",
        ".java": "java",
        ".cpp": "cpp",
        ".c": "c",
        ".h": "cpp",
        ".cs": "csharp",
        ".sh": "bash",
        ".bash": "bash",
        ".yaml": "yaml",
        ".yml": "yaml",
        ".xml": "xml",
        ".sql": "sql",
        ".ini": "ini",
        ".toml": "toml",
        ".php": "php",
        ".rb": "ruby",
        ".swift": "swift",
        ".kt": "kotlin",
        ".scala": "scala",
        ".gradle": "groovy",
        ".dockerfile": "dockerfile",
        "dockerfile": "dockerfile"
    };

    if (codeExtensions[ext] || codeExtensions[baseName]) {
        return { isText: true, type: "code", language: codeExtensions[ext] || codeExtensions[baseName] };
    }

    // 4. Plain Text
    const textMimeTypes = ["text/plain", "text/csv", "text/tab-separated-values"];
    if ([".txt", ".log", ".csv", ".tsv"].includes(ext) || textMimeTypes.includes(mime) || mime.startsWith("text/")) {
        return { isText: true, type: "text", language: "plaintext" };
    }

    return { isText: false, type: null, language: null };
};

/**
 * Resolves preview content for text-based files by downloading from Telegram and formatting.
 * 
 * @param fileId - The unique file ID
 * @returns Structured text preview payload, or null for a file that is not a text format
 */
export const getTextPreviewContent = async (fileId: string) => {
    // 1. Verify file exists
    const fileRecord = await prisma.file.findUnique({
        where: { id: fileId, deletedAt: null },
        include: withStorage
    });
    if (!fileRecord) {
        throw new HttpError(404, "File not found");
    }

    // 2. Identify the file type
    const fileTypeInfo = getTextFileTypeInfo(fileRecord.mimeType, fileRecord.name);
    if (!fileTypeInfo.isText) return null;

    // 3. Download and decode only as much as the preview shows
    const MAX_PREVIEW_CHARS = 100 * 1024;
    const parts: Buffer[] = [];
    let bytesRead = 0;
    for await (const part of readStoredFile(fileRecord)) {
        parts.push(part);
        bytesRead += part.length;
        if (bytesRead > MAX_PREVIEW_CHARS * 4) break;
    }
    let contentStr = decodeText(Buffer.concat(parts));
    if (contentStr === null) throw new HttpError(415, "The content of this file is not text, so it can only be downloaded");

    // 4. Handle truncation (cap at 100KB for previews)
    let isTruncated = false;
    if (contentStr.length > MAX_PREVIEW_CHARS) {
        contentStr = contentStr.slice(0, MAX_PREVIEW_CHARS);
        isTruncated = true;
    }

    return {
        type: fileTypeInfo.type,
        language: fileTypeInfo.language,
        content: contentStr,
        isTruncated,
        size: fileRecord.size,
    };
};
