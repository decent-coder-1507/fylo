import { Api } from "telegram";
import bigInt from "big-integer";
import { client } from "./client";
import { withStallLimit } from "./requests";

/** The most Telegram sends in one answer. GramJS by itself asks for 64 KB and waits for each answer, which took about 1.5 times as long. */
const PIECE_SIZE = 512 * 1024;
const PIECES_AT_ONCE = 4;

/** Downloads what one message holds, several pieces at a time. */
export function downloadContent(message: any): Promise<unknown> {
    const document = message.media.document;
    if (!document) return withStallLimit((progressCallback) => client.downloadMedia(message, { progressCallback }));

    const { id, accessHash, fileReference, dcId } = document;
    const file = new Api.InputDocumentFileLocation({ id, accessHash, fileReference, thumbSize: "" });
    const size = Number(document.size);

    return withStallLimit(async (onProgress) => {
        const content = Buffer.alloc(size);
        let next = 0;
        let failed = false;

        const fetchPieces = async () => {
            while (next < size && !failed && !onProgress.isCanceled) {
                const start = next;
                next += PIECE_SIZE;
                const expected = Math.min(PIECE_SIZE, size - start);
                let received = 0;
                for await (const piece of client.iterDownload({ file, dcId, offset: bigInt(start), limit: 1, requestSize: PIECE_SIZE })) {
                    received += piece.length;
                    if (received <= expected) content.set(piece, start + received - piece.length);
                }
                if (received !== expected) throw new Error(`Telegram sent ${received} bytes instead of ${expected}`);
                onProgress();
            }
        };
        await Promise.all(Array.from({ length: PIECES_AT_ONCE }, () => fetchPieces().catch((error) => { failed = true; throw error; })));
        return content;
    });
}
