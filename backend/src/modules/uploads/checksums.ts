import { createHash } from "crypto";
import fs from "fs";
import { createBLAKE3 } from "hash-wasm";

export async function blake3File(filePath: string): Promise<string> {
    const hash = (await createBLAKE3()).init();
    for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
    return hash.digest("hex");
}

export const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
