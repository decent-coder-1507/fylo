import { Request, Response } from "express";
import { HttpError } from "../../lib/http-error";
import { removeTempFile } from "../../lib/temp-files";
import { completeSession, createSession, deleteSession, listSessions, requireSession, uploadChunk, uploadFile } from "./uploads.service";
import { ArtifactMetadata } from "./uploads.types";

/** Form fields are text, so the metadata arrives as JSON. */
function parseMetadata(value: unknown): ArtifactMetadata | undefined {
    if (!value) return undefined;
    if (typeof value === "object") return value;
    try {
        return JSON.parse(String(value));
    } catch {
        throw new HttpError(400, "artifactMetadata is not valid JSON");
    }
}

export const uploadFileController = async (req: Request, res: Response) => {
    if (!req.file) throw new HttpError(400, "No file was sent");
    try {
        const { folderId, sessionId, artifactMetadata } = req.body;
        const { file, deduplicated } = await uploadFile({
            filePath: req.file.path,
            originalName: req.file.originalname,
            mimeType: req.file.mimetype,
            folderId,
            sessionId,
            artifactMetadata: parseMetadata(artifactMetadata),
        });
        res.json({ ...file, deduplicated });
    } finally {
        await removeTempFile(req.file.path);
    }
};

export const createUploadSessionController = async (req: Request, res: Response) => {
    const { size, ...details } = req.body ?? {};
    res.status(201).json(await createSession({ ...details, size: Number(size ?? NaN) }));
};

export const getUploadSessionController = async (req: Request, res: Response) => {
    res.json(await requireSession(req.params.id as string));
};

export const listUploadSessionsController = async (req: Request, res: Response) => {
    const { unfinished, checksum } = req.query;
    res.json(await listSessions({ unfinished: unfinished === "true", checksum: typeof checksum === "string" ? checksum : undefined }));
};

export const uploadSessionChunkController = async (req: Request, res: Response) => {
    if (!req.file) throw new HttpError(400, "No part was sent");
    try {
        const { index, checksum, telegramMessageId } = await uploadChunk(
            req.params.id as string, Number(req.params.index), req.file.path, req.get("x-chunk-checksum"),
        );
        res.json({ success: true, chunkIndex: index, checksum, telegramMessageId });
    } finally {
        await removeTempFile(req.file.path);
    }
};

export const verifyUploadSessionController = async (req: Request, res: Response) => {
    const { file, deduplicated } = await completeSession(req.params.id as string);
    res.json({ ...file, deduplicated });
};

export const deleteUploadSessionController = async (req: Request, res: Response) => {
    await deleteSession(req.params.id as string);
    res.json({ success: true });
};
