import crypto from "crypto";
import fs from "fs";
import { createBLAKE3 } from "hash-wasm";
/** The BLAKE3 checksum of a file on disk, the same one the server records. */
export async function generateBlake3(filePath) {
    const hasher = (await createBLAKE3()).init();
    for await (const chunk of fs.createReadStream(filePath)) {
        hasher.update(chunk);
    }
    return hasher.digest("hex");
}
/** Older versions recorded SHA-256 for large files and newer ones record BLAKE3, so accept either. */
export async function matchesChecksum(filePath, checksum) {
    const blake3 = (await createBLAKE3()).init();
    const sha256 = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(filePath)) {
        blake3.update(chunk);
        sha256.update(chunk);
    }
    return blake3.digest("hex") === checksum || sha256.digest("hex") === checksum;
}
