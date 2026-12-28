import { Request, Response } from "express";
import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import { sendFile } from "../files/file-delivery";

const DEFAULT_HOURS = 7 * 24;
const MAX_HOURS = 366 * 24;
const HOUR_MS = 60 * 60_000;
/** Each download keeps up to two parts in memory, and anyone with a link can start one. */
const MAX_DOWNLOADS_AT_ONCE = 10;
let runningDownloads = 0;

/** Reads an optional whole number. Anything else is refused, because a wrong limit must not become "no limit". */
function optionalWhole(value: unknown, name: string, max: number): number | undefined {
    if (value === undefined || value === null || value === "") return undefined;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > max) {
        throw new HttpError(400, `${name} must be a whole number from 1 to ${max}`);
    }
    return number;
}

export async function createShareLink(input: { fileId?: unknown; expiresInHours?: unknown; maxUses?: unknown }) {
    if (typeof input.fileId !== "string" || !input.fileId) throw new HttpError(400, "fileId is required");
    const hours = optionalWhole(input.expiresInHours, "expiresInHours", MAX_HOURS) ?? DEFAULT_HOURS;
    const maxUses = optionalWhole(input.maxUses, "maxUses", 1_000_000) ?? null;

    const file = await prisma.file.findUnique({ where: { id: input.fileId, deletedAt: null } });
    if (!file) throw new HttpError(404, "File not found");
    return prisma.shareLink.create({ data: { fileId: file.id, expiresAt: new Date(Date.now() + hours * HOUR_MS), maxUses } });
}

export const listShareLinks = (fileId?: string) =>
    prisma.shareLink.findMany({
        where: { fileId, file: { deletedAt: null } },
        orderBy: { createdAt: "desc" },
        take: 200,
        include: { file: { select: { id: true, name: true, size: true } } },
    });

export async function deleteShareLink(id: string) {
    const { count } = await prisma.shareLink.deleteMany({ where: { id } });
    if (!count) throw new HttpError(404, "This link no longer exists");
}

async function findOpenLink(token: string) {
    const link = await prisma.shareLink.findUnique({ where: { token }, include: { file: true } });
    // The links of a file in the trash work again if it is restored
    if (!link || link.file.deletedAt) throw new HttpError(404, "This link does not exist or was turned off");
    if (link.expiresAt && link.expiresAt < new Date()) throw new HttpError(404, "This link has expired");
    if (link.maxUses !== null && link.useCount >= link.maxUses) throw new HttpError(404, "This link has been used as often as it allows");
    return link;
}

/** What a visitor may know about a shared file. */
export async function describeSharedFile(token: string) {
    const { file, createdAt, expiresAt, maxUses, useCount } = await findOpenLink(token);
    return { token, name: file.name, size: file.size, mimeType: file.mimeType, createdAt, expiresAt, maxUses, useCount };
}

/** Sends a shared file. A download that fails on our side does not use up the link. */
export async function downloadSharedFile(token: string, req: Request, res: Response) {
    const link = await findOpenLink(token);
    if (runningDownloads >= MAX_DOWNLOADS_AT_ONCE) {
        res.setHeader("Retry-After", "60");
        throw new HttpError(503, "Too many people are downloading right now. Try again in a minute.");
    }

    runningDownloads++;
    try {
        // Claim the use first, so two visitors can't both take the last one
        const claimed = await prisma.shareLink.updateMany({
            where: { id: link.id, ...(link.maxUses !== null && { useCount: { lt: link.maxUses } }) },
            data: { useCount: { increment: 1 } },
        });
        if (!claimed.count) throw new HttpError(404, "This link has been used as often as it allows");

        try {
            await sendFile(link.fileId, req, res);
        } catch (error: any) {
            const visitorLeft = error?.code === "ERR_STREAM_PREMATURE_CLOSE";
            if (!visitorLeft) {
                await prisma.shareLink.updateMany({ where: { id: link.id }, data: { useCount: { decrement: 1 } } });
            }
            throw error;
        }
    } finally {
        runningDownloads--;
    }
}
