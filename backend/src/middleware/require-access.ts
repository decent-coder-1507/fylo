import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { NextFunction, Request, Response } from "express";
import { env } from "../config/env";

const MIN_TOKEN_LENGTH = 16;

if (env.accessToken && env.accessToken.length < MIN_TOKEN_LENGTH) {
    throw new Error(`FYLO_ACCESS_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters long.`);
}

// Without a configured token the API stays locked behind a one-off token instead of falling open.
const accessToken = env.accessToken || randomBytes(24).toString("base64url");
if (!env.accessToken) {
    console.warn(`🔑 FYLO_ACCESS_TOKEN is not set. Access token for this run only: ${accessToken}`);
}

const digest = (value: string) => createHash("sha256").update(value).digest();
const expected = digest(accessToken);
/** For signing download tickets. Changing the access token ends them too. */
export const ticketKey = digest(`download-ticket:${accessToken}`);

/**
 * Only lets a request through when it carries the server's access token.
 * Fylo controls one Telegram account, so whoever holds this token holds every file in it.
 */
export const requireAccess = (req: Request, res: Response, next: NextFunction) => {
    const token = req.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (token && timingSafeEqual(digest(token), expected)) {
        res.locals.hasAccess = true;
        return next();
    }

    // Don't wait for the rest of a request that is refused
    res.set("Connection", "close");
    return res.status(401).json({
        error: "A valid access token is required.",
        // Lets the web app tell this apart from "Telegram is not connected", which is also a 401
        code: "ACCESS_TOKEN_REQUIRED",
    });
};
