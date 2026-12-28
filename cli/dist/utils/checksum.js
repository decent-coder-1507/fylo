import crypto from "crypto";
import fs from "fs";
import { blake3, createBLAKE3 } from "hash-wasm";
export const sha256 = (content) => crypto.createHash("sha256").update(content).digest("hex");
export const blake3Of = (content) => blake3(content);
/** The BLAKE3 checksum of a file on disk, the same one the server records. */
export async function generateBlake3(filePath) {
    const hasher = (await createBLAKE3()).init();
    for await (const chunk of fs.createReadStream(filePath))
        hasher.update(chunk);
    return hasher.digest("hex");
}
async function generateSha256(filePath) {
    const hasher = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(filePath))
        hasher.update(chunk);
    return hasher.digest("hex");
}
/** Older versions recorded SHA-256 for large files and newer ones record BLAKE3, so accept either. */
export async function matchesChecksum(filePath, checksum) {
    return (await generateBlake3(filePath)) === checksum || (await generateSha256(filePath)) === checksum;
}
