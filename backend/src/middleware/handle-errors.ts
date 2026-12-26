import { NextFunction, Request, Response } from "express";
import { MulterError } from "multer";
import { HttpError } from "../lib/http-error";

/** Turns any error into a JSON answer. Visitors without the access token only see messages written for them. */
export const handleErrors = (error: any, req: Request, res: Response, next: NextFunction) => {
    // The answer has begun, so the only honest signal left is a broken connection
    if (res.headersSent) return next(error);

    if (error instanceof MulterError) {
        const isTooLarge = error.code === "LIMIT_FILE_SIZE";
        return res.status(isTooLarge ? 413 : 400).json({ error: isTooLarge ? "This file is too large" : error.message });
    }
    // Express and its parsers set a status on errors that are the sender's fault, such as invalid JSON
    const status = error instanceof HttpError || error?.expose ? error.status : 500;
    if (status < 500) return res.status(status).json({ error: error.message });

    console.error(`❌ ${req.method} ${req.path}:`, error);
    const message = error instanceof HttpError || res.locals.hasAccess ? error?.message : undefined;
    res.status(status).json({ error: message || "Something went wrong on the server" });
};
