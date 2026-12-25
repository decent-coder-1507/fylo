import { Response } from "express";
import prisma from "../../lib/db/prisma";
import { streamFileService } from "../files/files.service";
import { CreateShareLinkInput } from "./share.types";

export const createShareLinkService = async (input: CreateShareLinkInput) => {
    const { fileId, expiresInHours, maxUses } = input;

    // Verify file exists
    const file = await prisma.file.findUnique({
        where: { id: fileId }
    });

    if (!file) {
        throw new Error("File not found");
    }

    // Default expiry duration: 7 days (168 hours) if not specified
    const hours = expiresInHours !== undefined ? expiresInHours : 168;
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + hours);

    const shareLink = await prisma.shareLink.create({
        data: {
            fileId,
            expiresAt,
            maxUses: maxUses || null
        }
    });

    return shareLink;
};

/** Sends a shared file. A download that fails on our side does not use up the link. */
export const downloadSharedFileService = async (token: string, res: Response) => {
    const shareLink = await prisma.shareLink.findUnique({
        where: { token },
        include: { file: true }
    });

    if (!shareLink) {
        throw new Error("Share link not found or invalid");
    }

    // Check expiry
    if (shareLink.expiresAt && new Date() > shareLink.expiresAt) {
        throw new Error("Share link has expired");
    }

    // Check max uses
    if (shareLink.maxUses !== null && shareLink.useCount >= shareLink.maxUses) {
        throw new Error("Share link use limit reached");
    }

    // Claim the use first, so two visitors can't both take the last one
    const claimed = await prisma.shareLink.updateMany({
        where: { id: shareLink.id, ...(shareLink.maxUses !== null && { useCount: { lt: shareLink.maxUses } }) },
        data: { useCount: { increment: 1 } }
    });
    if (claimed.count === 0) {
        throw new Error("Share link use limit reached");
    }

    try {
        await streamFileService(shareLink.fileId, res);
    } catch (error: any) {
        const visitorLeft = error?.code === "ERR_STREAM_PREMATURE_CLOSE";
        if (!visitorLeft) {
            await prisma.shareLink.updateMany({
                where: { id: shareLink.id },
                data: { useCount: { decrement: 1 } }
            });
        }
        throw error;
    }
};

export const getShareLinkInfoService = async (token: string) => {
    const shareLink = await prisma.shareLink.findUnique({
        where: { token },
        include: { file: true }
    });

    if (!shareLink) {
        throw new Error("Share link not found or invalid");
    }

    // Check expiry
    if (shareLink.expiresAt && new Date() > shareLink.expiresAt) {
        throw new Error("Share link has expired");
    }

    // Check max uses
    if (shareLink.maxUses !== null && shareLink.useCount >= shareLink.maxUses) {
        throw new Error("Share link use limit reached");
    }

    return {
        name: shareLink.file.name,
        size: shareLink.file.size,
        mimeType: shareLink.file.mimeType,
        createdAt: shareLink.createdAt,
        expiresAt: shareLink.expiresAt,
        maxUses: shareLink.maxUses,
        useCount: shareLink.useCount,
        token: shareLink.token,
    };
};

