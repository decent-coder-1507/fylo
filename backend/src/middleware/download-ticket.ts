import { createHmac, timingSafeEqual } from "crypto";
import { NextFunction, Request, Response } from "express";
import { requireAccess, ticketKey } from "./require-access";

const LIFETIME_MS = 60 * 60_000;

const sign = (fileId: string, expires: string) => createHmac("sha256", ticketKey).update(`${expires}.${fileId}`).digest("base64url");

/**
 * Opens one file for an hour. A browser can't send the access token when it follows a link, and
 * without a link it would have to hold the whole download in memory.
 */
export function createDownloadTicket(fileId: string): { ticket: string; expiresAt: Date } {
    const expires = Date.now() + LIFETIME_MS;
    return { ticket: `${expires}.${sign(fileId, String(expires))}`, expiresAt: new Date(expires) };
}

function isValid(ticket: string, fileId: string): boolean {
    const [expires, signature = ""] = ticket.split(".");
    const expected = Buffer.from(sign(fileId, expires));
    const actual = Buffer.from(signature);
    return actual.length === expected.length && timingSafeEqual(actual, expected) && Number(expires) > Date.now();
}

/** For the download route only. The ticket is bound to the file ID in the address. */
export function requireAccessOrTicket(req: Request, res: Response, next: NextFunction) {
    const { ticket } = req.query;
    if (typeof ticket !== "string") return requireAccess(req, res, next);
    if (isValid(ticket, req.params.id as string)) return next();
    return res.status(401).json({ error: "This download link has expired. Start the download again.", code: "TICKET_EXPIRED" });
}
