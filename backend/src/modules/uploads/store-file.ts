import fs from "fs";
import { StoredFile } from "../../lib/telegram/stored-file";
import { sendDocument } from "../../lib/telegram/upload";

/** Each part is one Telegram message, small enough to keep in memory and to send again after a failure. */
export const PART_SIZE = 10 * 1024 * 1024;

/** Where a file's bytes are, as a File record stores it. */
export interface StoredLocation {
    telegramMessageId: number;
    isChunked: boolean;
    totalChunks: number;
    chunks: { chunkIndex: number; telegramMessageId: number; size: number | null }[];
}

export const splitIntoParts = (size: number) =>
    Array.from({ length: Math.max(1, Math.ceil(size / PART_SIZE)) }, (_, index) => {
        const offset = index * PART_SIZE;
        return { index, offset, size: Math.min(PART_SIZE, size - offset) };
    });

export const partName = (name: string, index: number) => `${name}.part${index}`;

export function locationOf(parts: { index: number; size: number; telegramMessageId: number }[]): StoredLocation {
    const isChunked = parts.length > 1;
    return {
        telegramMessageId: parts[0].telegramMessageId,
        isChunked,
        totalChunks: parts.length,
        chunks: isChunked ? parts.map(({ index, size, telegramMessageId }) => ({ chunkIndex: index, size, telegramMessageId })) : [],
    };
}

/** Sends a local file to a folder's channel, in parts if it is large. */
export async function storeFile(folder: StoredFile["folder"], name: string, filePath: string, size: number): Promise<StoredLocation> {
    // Telegram refuses empty files. The record alone is enough to restore one.
    if (size === 0) return { telegramMessageId: 0, isChunked: false, totalChunks: 1, chunks: [] };

    const parts = splitIntoParts(size);
    const source = await fs.promises.open(filePath);
    try {
        const stored = [];
        for (const part of parts) {
            const data = Buffer.alloc(part.size);
            const { bytesRead } = await source.read(data, 0, part.size, part.offset);
            if (bytesRead !== part.size) throw new Error(`"${name}" changed while it was being stored`);
            stored.push({ ...part, telegramMessageId: await sendDocument(folder, parts.length > 1 ? partName(name, part.index) : name, data) });
        }
        return locationOf(stored);
    } finally {
        await source.close();
    }
}
