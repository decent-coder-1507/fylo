import { HttpError } from "../../lib/http-error";

const MAX_LENGTH = 1024;

/** Checks a new path for a file. "fylo restore" writes these to disk, so a path may never lead outside its folder. */
export function requireValidPath(value: unknown): string {
    const path = typeof value === "string" ? value.trim() : "";
    const segments = path.split("/");
    const isValid = path && path.length <= MAX_LENGTH && !/[\\\u0000-\u001f\u007f]/.test(path)
        && segments.every((segment) => segment.trim() && segment !== "." && segment !== "..");
    if (!isValid) throw new HttpError(400, "This name can't be used. Leave out empty parts, backslashes, \".\" and \"..\".", "BAD_PATH");
    return path;
}
