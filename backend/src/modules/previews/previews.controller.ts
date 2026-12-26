import { Request, Response } from "express";
import { getOrCreateFilePreview, getLocalPreviewAsset, getTextPreviewContent, retryPreview } from "./previews.service";
import { client } from "../../lib/telegram/client";
import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import { globalStorageProvider } from "../storage/storage.factory";

async function requireSignIn(): Promise<void> {
    if (!(await client.isUserAuthorized())) throw new HttpError(401, "Unauthorized: Telegram session is not connected.");
}

const isPrivateR2Url = (url: string) => url.includes("cloudflarestorage.com") && !process.env.R2_PUBLIC_URL_PREFIX;

const isWebFriendlyImage = (fileName: string) =>
    ["png", "jpg", "jpeg", "gif", "svg", "webp"].includes(fileName.split(".").pop()?.toLowerCase() || "");

/** Sends the state of a preview, with addresses for its images. */
async function sendPreview(req: Request, res: Response, preview: Awaited<ReturnType<typeof getOrCreateFilePreview>>) {
    const id = preview.fileId;
    const { name } = await prisma.file.findUniqueOrThrow({ where: { id }, select: { name: true } });
    const aiProcessing = await prisma.fileAiProcessing.findUnique({ where: { fileId: id }, omit: { extractedText: true } });

    const baseUrl = `${req.protocol}://${req.get("host")}/api/files/${id}`;
    const addressOf = (url: string | null, route: string) => {
        if (!url) return null;
        return url.startsWith("http") && !isPrivateR2Url(url) ? url : `${baseUrl}/${route}`;
    };
    const original = isWebFriendlyImage(name) && preview.status === "COMPLETED" ? `${baseUrl}/download` : null;

    res.json({
        id: preview.id,
        fileId: preview.fileId,
        status: preview.status,
        metadata: preview.metadata,
        thumbnailUrl: addressOf(preview.thumbnailUrl, "preview/thumbnail"),
        previewUrl: addressOf(preview.previewUrl, "preview/content") ?? original,
        error: preview.error,
        attempts: preview.attempts,
        maxAttempts: preview.maxAttempts,
        startedAt: preview.startedAt,
        completedAt: preview.completedAt,
        aiProcessing: aiProcessing ? {
            status: aiProcessing.status,
            summary: aiProcessing.summary,
            suggestedTags: aiProcessing.suggestedTags,
            result: aiProcessing.result,
            error: aiProcessing.error,
            attempts: aiProcessing.attempts,
            maxAttempts: aiProcessing.maxAttempts,
            completedAt: aiProcessing.completedAt,
        } : null,
    });
}

async function sendPreviewAsset(res: Response, id: string, type: "thumbnail" | "preview") {
    const asset = await getLocalPreviewAsset(id, type);
    if (asset.isRemote) {
        const downloaded = await globalStorageProvider.download(asset.url!);
        res.setHeader("Content-Type", downloaded.mimeType || asset.mimeType || "application/octet-stream");
        res.send(downloaded.buffer);
        return;
    }
    res.setHeader("Content-Type", asset.mimeType!);
    res.sendFile(asset.physicalPath!);
}

/** Fetches the preview status and metadata, and starts a preview for a file that has none. */
export const getFilePreviewController = async (req: Request, res: Response) => {
    await requireSignIn();
    await sendPreview(req, res, await getOrCreateFilePreview(req.params.id as string));
};

/** Starts a failed or skipped preview again. */
export const retryFilePreviewController = async (req: Request, res: Response) => {
    await requireSignIn();
    await sendPreview(req, res, await retryPreview(req.params.id as string));
};

/** Serves the preview thumbnail file. */
export const getFileThumbnailAssetController = async (req: Request, res: Response) => {
    await requireSignIn();
    await sendPreviewAsset(res, req.params.id as string, "thumbnail");
};

/** Serves JSON with the content of text, Markdown, JSON and code files, and the preview image of others. */
export const getFilePreviewAssetController = async (req: Request, res: Response) => {
    await requireSignIn();
    const id = req.params.id as string;
    const text = await getTextPreviewContent(id);
    if (text) res.json(text);
    else await sendPreviewAsset(res, id, "preview");
};
