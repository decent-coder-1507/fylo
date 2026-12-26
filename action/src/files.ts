import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { glob, stat } from "node:fs/promises";
import path from "node:path";

export const BOT_API_LIMIT = 50 * 1000 * 1000;
export const TELEGRAM_LIMIT = 2000 * 1024 * 1024;

export interface BuildFile {
    path: string;
    name: string;
    size: number;
    sha256: string;
}

const inMb = (bytes: number) => `${Math.ceil(bytes / 1_000_000)} MB`;

async function sha256(file: string): Promise<string> {
    const hash = createHash("sha256");
    for await (const part of createReadStream(file)) hash.update(part);
    return hash.digest("hex");
}

/** Finds the files and checks all of them, so that nothing is posted if one of them can't be. */
export async function findFiles(patterns: string[], cwd: string, canSendLarge: boolean): Promise<BuildFile[]> {
    const found = new Map<string, number>();
    for (const pattern of patterns) {
        let matches = 0;
        // A path that exists is taken as it is, because names can contain characters like [ ]
        const exact = await stat(path.resolve(cwd, pattern)).catch(() => null);
        const candidates = exact?.isFile() ? [pattern] : await Array.fromAsync(glob(pattern, { cwd }));
        for (const candidate of candidates.sort()) {
            const file = path.resolve(cwd, candidate);
            const info = await stat(file);
            if (!info.isFile()) continue;
            matches++;
            found.set(file, info.size);
        }
        if (matches === 0) throw new Error(`No file matches "${pattern}".`);
    }

    for (const [file, size] of found) {
        const name = path.basename(file);
        if (size === 0) throw new Error(`${name} is empty.`);
        if (size > TELEGRAM_LIMIT) throw new Error(`${name} is ${inMb(size)}. Telegram accepts at most 2 GB.`);
        if (size > BOT_API_LIMIT && !canSendLarge) {
            throw new Error(`${name} is ${inMb(size)}. For files over 50 MB, set "api-id" and "api-hash" from https://my.telegram.org.`);
        }
    }

    const files: BuildFile[] = [];
    for (const [file, size] of found) files.push({ path: file, name: path.basename(file), size, sha256: await sha256(file) });
    return files;
}
