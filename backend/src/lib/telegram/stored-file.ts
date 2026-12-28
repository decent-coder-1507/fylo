import { Api } from "telegram";
import bigInt from "big-integer";
import prisma from "../db/prisma";
import { client } from "./client";
import { downloadContent } from "./download";
import { withStallLimit } from "./requests";

/** The parts of a File record that say where its bytes are. */
export interface StoredFile {
    name: string;
    size: number | null;
    checksum?: string | null;
    telegramMessageId: number;
    isChunked: boolean;
    folder?: { telegramId: bigint; accessHash: string | null } | null;
    chunks?: { chunkIndex: number; telegramMessageId: number; size: number | null }[];
    createdAt: Date;
}

/** What to load with a File record so it can be read. */
export const withStorage = { folder: true, chunks: { orderBy: { chunkIndex: "asc" } } } as const;

/** The record and what Telegram holds do not agree, so the bytes cannot be trusted. */
export class StoredFileError extends Error {}

/** The signed-in account can't open the folder's channel, so nothing can be read from it or stored in it. */
export class ChannelGoneError extends StoredFileError {
    constructor() {
        super("the folder's Telegram channel was deleted, or belongs to another Telegram account");
    }
}

/** Telegram's answer when a channel is gone, for example because it was deleted in the Telegram app. */
export const isChannelGone = (error: any) => /CHANNEL_(INVALID|PRIVATE)/.test(error?.errorMessage ?? error?.message ?? "");

const MESSAGES_PER_REQUEST = 100;

/** The Telegram chat that holds a folder's files. Files outside a folder are in Saved Messages. */
export function telegramPeer(folder: StoredFile["folder"]): any {
    if (!folder) return "me";
    if (!folder.accessHash) return bigInt(folder.telegramId.toString());
    return new Api.InputPeerChannel({
        channelId: bigInt(folder.telegramId.toString()),
        accessHash: bigInt(folder.accessHash),
    });
}

/** The messages that hold a file, in order. Telegram refuses empty files, so those have none. */
export function storedParts(file: StoredFile): { messageId: number; size: number | null }[] {
    if (file.size === 0) return [];
    if (file.isChunked && file.chunks?.length) {
        return [...file.chunks]
            .sort((a, b) => a.chunkIndex - b.chunkIndex)
            .map((chunk) => ({ messageId: chunk.telegramMessageId, size: chunk.size ?? null }));
    }
    return [{ messageId: file.telegramMessageId, size: file.size ?? null }];
}

export async function fetchMessages(folder: StoredFile["folder"], messageIds: number[]): Promise<Map<number, any>> {
    const found = new Map<number, any>();
    const ids = [...new Set(messageIds)];
    for (let i = 0; i < ids.length; i += MESSAGES_PER_REQUEST) {
        const batch = ids.slice(i, i + MESSAGES_PER_REQUEST);
        const messages = await withStallLimit(() => client.getMessages(telegramPeer(folder), { ids: batch }))
            .catch((error) => { throw isChannelGone(error) ? new ChannelGoneError() : error; });
        for (const message of messages) {
            if (message?.media) found.set(message.id, message);
        }
    }
    return found;
}

const isPhoto = (message: any) => Boolean(message.media.photo);
const isImageName = (name: string) => /\.(png|jpe?g)$/i.test(name);

/** The size a file's recorded parts add up to, or null if a part has no recorded size. */
function recordedSize(parts: ReturnType<typeof storedParts>): number | null {
    return parts.reduce<number | null>((sum, part) => (sum === null || part.size === null ? null : sum + part.size), 0);
}

const MAX_RECORDING_DELAY_MS = 10 * 60_000;

/**
 * Whether a photo is the re-encoded copy of an image file. Its size proves nothing, and Saved Messages also
 * holds the user's own photos, so there it must have been sent when the file was recorded.
 */
function isReencodedCopy(message: any, file: StoredFile): boolean {
    if (!isImageName(file.name)) return false;
    return Boolean(file.folder) || Math.abs(file.createdAt.getTime() - message.date * 1000) < MAX_RECORDING_DELAY_MS;
}

/**
 * Older versions gave a picture that was uploaded again a second record of the same message, perhaps much later.
 * It can be shown if another record of the same content was made when the message was sent.
 * This is only for reading. What may be deleted is decided by isReencodedCopy alone.
 */
async function isLaterRecordOfCopy(message: any, file: StoredFile): Promise<boolean> {
    if (file.folder || !file.checksum || !isImageName(file.name)) return false;
    const records = await prisma.file.findMany({ where: { folderId: null, telegramMessageId: message.id, checksum: file.checksum } });
    return records.some((record) => isReencodedCopy(message, record));
}

/**
 * The messages that are this file's own: in its chat, and with the recorded size.
 * Only these may be deleted. Records from older versions can hold another chat's message ID, and outside
 * channels Telegram deletes by ID across the whole account, so a wrong one would hit a private conversation.
 */
export async function findOwnMessages(file: StoredFile): Promise<number[]> {
    const parts = storedParts(file);
    const messages = await fetchMessages(file.folder, parts.map((part) => part.messageId));
    return parts.filter(({ messageId, size }) => {
        const message = messages.get(messageId);
        if (!message || size === null) return false;
        return isPhoto(message) ? isReencodedCopy(message, file) : Number(message.media.document?.size) === size;
    }).map((part) => part.messageId);
}

/** Compares a record with its messages without downloading anything. Returns null if they agree. */
export function findProblem(file: StoredFile, messages: Map<number, any>): { missing: boolean; detail: string } | null {
    const parts = storedParts(file);

    for (const [index, part] of parts.entries()) {
        const message = messages.get(part.messageId);
        const label = parts.length > 1 ? `part ${index + 1} of ${parts.length}` : "the stored copy";
        if (!message) return { missing: true, detail: `${label} is no longer in Telegram` };
        if (isPhoto(message)) return { missing: false, detail: "Telegram re-encoded this image, so the original bytes are gone" };

        const actual = message.media.document?.size;
        if (actual == null) return { missing: false, detail: `${label} points at a message without a file` };
        if (part.size !== null && Number(actual) !== part.size) {
            return { missing: false, detail: `${label} is ${actual} bytes but should be ${part.size}` };
        }
    }

    const total = recordedSize(parts);
    if (file.size != null && total !== null && total !== file.size) {
        return { missing: false, detail: `only ${total} of ${file.size} bytes are recorded` };
    }
    return null;
}

/**
 * Reads a file one part at a time, or only the bytes from start up to end.
 * Throws instead of returning bytes that are not the recorded size.
 */
export async function* readStoredFile(file: StoredFile, range?: { start: number; end: number }): AsyncGenerator<Buffer> {
    const parts = storedParts(file);
    const total = recordedSize(parts);
    if (file.size != null && total !== null && total !== file.size) {
        throw new StoredFileError(`Only ${total} of ${file.size} bytes of "${file.name}" are recorded. Run "fylo doctor" to check it.`);
    }

    let offset = 0;
    for (const [index, part] of parts.entries()) {
        if (range && offset >= range.end) return;
        if (range && part.size !== null && offset + part.size <= range.start) {
            offset += part.size;
            continue;
        }

        const message = (await fetchMessages(file.folder, [part.messageId])).get(part.messageId);
        if (!message) {
            throw new StoredFileError(`"${file.name}" is no longer in Telegram (part ${index + 1} of ${parts.length})`);
        }

        // Older versions let Telegram re-encode images. That copy is all there is, so still show it.
        const reencoded = isPhoto(message) && (isReencodedCopy(message, file) || await isLaterRecordOfCopy(message, file));
        if (isPhoto(message) && !reencoded) {
            throw new StoredFileError(`The record of "${file.name}" points at another picture. Run "fylo doctor" to check it.`);
        }

        const data = await downloadContent(message);
        if (!Buffer.isBuffer(data)) {
            throw new Error(`Telegram returned no content for "${file.name}" (part ${index + 1} of ${parts.length})`);
        }

        if (part.size !== null && data.length !== part.size && !reencoded) {
            throw new StoredFileError(`The stored copy of "${file.name}" is damaged. Run "fylo doctor" to check it.`);
        }
        yield range ? data.subarray(Math.max(0, range.start - offset), range.end - offset) : data;
        offset += data.length;
    }
}
