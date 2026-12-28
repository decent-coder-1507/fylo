import { Response } from "express";
import { HttpError } from "./http-error";

const HEARTBEAT_MS = 15_000;

/**
 * Answers a request that can take longer than clients and proxies wait for a silent server. After a while
 * this sends spaces, which JSON allows before the content. By then the status is already 200, so a late
 * failure is reported as { error, code } in the body.
 */
export async function respondWhenDone(res: Response, work: () => Promise<unknown>): Promise<void> {
    const heartbeat = setInterval(() => {
        if (!res.headersSent) res.type("json");
        res.write(" ");
    }, HEARTBEAT_MS);
    try {
        const result = await work();
        res.headersSent ? res.end(JSON.stringify(result)) : res.json(result);
    } catch (error: any) {
        if (!res.headersSent) throw error;
        if (!(error instanceof HttpError)) console.error("❌ A long request failed:", error);
        res.end(JSON.stringify({ error: error?.message || "Something went wrong on the server", code: error instanceof HttpError ? error.code : undefined }));
    } finally {
        clearInterval(heartbeat);
    }
}
