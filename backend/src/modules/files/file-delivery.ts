import { Request, Response } from "express";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { readStoredFile, storedParts } from "../../lib/telegram/stored-file";
import { getStoredFile } from "./files.service";

/** A visitor who stops reading would keep a part of the file in memory for as long as they like. */
const STALLED_READER_MS = 5 * 60_000;

/** Types a browser may show on Fylo's own address. Anything that can run scripts, such as HTML or SVG, is downloaded instead. */
const canShow = (type: string) => type === "application/pdf" || (/^(image|audio|video)\//.test(type) && !type.includes("svg"));
const UNKNOWN_TYPE = "application/octet-stream";
const isMimeType = (value: string | null) => /^[\w.+-]+\/[\w.+-]+$/.test(value ?? "");

function setHeaders(res: Response, name: string, storedType: string | null, inline: boolean): void {
    if (isMimeType(storedType) && storedType !== UNKNOWN_TYPE) res.setHeader("Content-Type", storedType!);
    // The command line sends no type, and a browser shows a PDF or a video only if it is told what it is
    else res.type(path.extname(name) || UNKNOWN_TYPE);
    const type = res.get("Content-Type")!;
    const encodedName = encodeURIComponent(name);
    res.setHeader("Content-Disposition", `${inline && canShow(type) ? "inline" : "attachment"}; filename="${encodedName}"; filename*=UTF-8''${encodedName}`);
    // The uploader chose both the content and the type, so neither may run anything here. Chrome shows no PDF in a sandbox.
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (type !== "application/pdf") res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
}

/** The part of a file the browser asked for, to seek in a video or continue a download. */
function requestedRange(req: Request, size: number, etag: string): { start: number; end: number } | "unsatisfiable" | undefined {
    const condition = req.get("if-range");
    if (!req.get("range") || (condition && condition !== etag)) return undefined;
    const ranges = req.range(size, { combine: true });
    if (ranges === -1) return "unsatisfiable";
    if (!Array.isArray(ranges) || ranges.type !== "bytes" || ranges.length !== 1) return undefined;
    return { start: ranges[0].start, end: ranges[0].end + 1 };
}

/**
 * Streams a file one stored part at a time, waiting for slow clients.
 * If a later part fails, the connection is closed so the client can tell the file is incomplete.
 */
export async function sendFile(fileId: string, req: Request, res: Response, options: { inline?: boolean; allowRange?: boolean } = {}) {
    const file = await getStoredFile(fileId);

    // A file in one part is read first. That also gives the real size of old images Telegram re-encoded.
    let whole: Buffer | undefined;
    if (storedParts(file).length <= 1) {
        whole = Buffer.alloc(0);
        for await (const part of readStoredFile(file)) whole = part;
    }
    const size = whole ? whole.length : file.size;

    const etag = `"${file.id}"`;
    const range = options.allowRange && size !== null ? requestedRange(req, size, etag) : undefined;
    if (range === "unsatisfiable") {
        res.status(416).setHeader("Content-Range", `bytes */${size}`);
        res.end();
        return;
    }

    const parts = whole ? [whole.subarray(range?.start, range?.end)][Symbol.iterator]() : readStoredFile(file, range);
    // Fetch the first part before sending headers, so a missing file is reported as an error
    const first = await parts.next();

    setHeaders(res, file.name, file.mimeType, options.inline ?? false);
    if (options.allowRange && size !== null) {
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("ETag", etag);
    }
    if (range) res.status(206).setHeader("Content-Range", `bytes ${range.start}-${range.end - 1}/${size}`);
    if (size !== null) res.setHeader("Content-Length", range ? range.end - range.start : size);

    res.setTimeout(STALLED_READER_MS, () => res.destroy());
    await pipeline(Readable.from((async function* () {
        if (first.done) return;
        yield first.value;
        yield* parts as AsyncGenerator<Buffer>;
    })()), res);
}
