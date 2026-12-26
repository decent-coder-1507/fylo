import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";

/** Only temporary files go here, so everything in it can be removed when the server starts. */
export const TEMP_DIR = path.join(process.cwd(), "uploads", "tmp");

export const removeTempFile = (filePath: string) =>
    fs.promises.rm(filePath, { force: true }).catch((error) => console.error("⚠️ Could not remove a temporary file:", error.message));

/** Runs a task with a folder of its own that is removed afterwards. */
export async function withTempDir<T>(task: (dir: string) => Promise<T>): Promise<T> {
    const dir = path.join(TEMP_DIR, randomUUID());
    await fs.promises.mkdir(dir, { recursive: true });
    try {
        return await task(dir);
    } finally {
        await fs.promises.rm(dir, { recursive: true, force: true });
    }
}

/** Removes files a crash left behind. Only call this while nothing is being uploaded. */
export function clearTempFiles() {
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    // Uploads need the folder to exist
    fs.mkdirSync(TEMP_DIR, { recursive: true });
}
