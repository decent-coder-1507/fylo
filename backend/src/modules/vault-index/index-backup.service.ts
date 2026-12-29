import { promisify } from "util";
import { gunzip, gzip } from "zlib";
import { Api } from "telegram";
import { env } from "../../config/env";
import prisma from "../../lib/db/prisma";
import { decrypt, encrypt } from "../../lib/encryption";
import { HttpError } from "../../lib/http-error";
import { withLock } from "../../lib/lock";
import { isTelegramReady } from "../../lib/telegram/auth";
import { client } from "../../lib/telegram/client";
import { downloadContent } from "../../lib/telegram/download";
import { withStallLimit, withTelegramRetries } from "../../lib/telegram/requests";
import { fetchMessages } from "../../lib/telegram/stored-file";
import { sendDocument } from "../../lib/telegram/upload";
import type { StepResult } from "../jobs/job-lane";
import { vaultRevision } from "../status/status.service";
import { exportIndex, importIndex } from "./vault-index.service";

/** Saved Messages, as the other functions name it. */
const SAVED_MESSAGES = null;
const MIN_GAP_MS = 60 * 60_000;
const KEPT_DAYS = 7;
const MAX_FOUND = 100;
/** Telegram finds a message by the hashtag in its text, even when nothing else is known about it. */
const TAG = "#fylo_index";
const NAME = /^fylo-index-\d{4}-\d{2}-\d{2}-(\d+)-files\.json\.gz(\.enc)?$/;

let nextAllowedAt = 0;
let problem: string | null = null;

const plural = (amount: number, one: string) => `${amount.toLocaleString("en")} ${one}${amount === 1 ? "" : "s"}`;
const fileNameOf = (message: any): string | undefined =>
    message?.media?.document?.attributes?.find((attribute: any) => typeof attribute.fileName === "string")?.fileName;

/**
 * Keeps the newest copy of each of the last days that have one. Only copies this database made are removed, so
 * a server that starts again with an empty database can't push out the copies it should be restored from.
 */
async function removeOldBackups(): Promise<void> {
    const days = new Set<string>();
    const old = (await prisma.indexBackup.findMany({ orderBy: { createdAt: "desc" } })).filter(({ createdAt }) => {
        const day = createdAt.toISOString().slice(0, 10);
        if (days.has(day) || days.size === KEPT_DAYS) return true;
        days.add(day);
        return false;
    });
    if (!old.length) return;

    // In Saved Messages, Telegram deletes by ID across the whole account, so first make sure that each is the right message
    const messages = await fetchMessages(SAVED_MESSAGES, old.map((backup) => backup.telegramMessageId));
    const own = old.filter((backup) => fileNameOf(messages.get(backup.telegramMessageId)) === backup.fileName);
    if (own.length) {
        await withTelegramRetries(() => withStallLimit(() => client.deleteMessages("me", own.map((backup) => backup.telegramMessageId), { revoke: true })));
    }
    await prisma.indexBackup.deleteMany({ where: { id: { in: old.map(({ id }) => id) } } });
}

/** Saves a copy of the index in the account's Saved Messages, and reads it back to be sure that it can be used. */
export const backUpIndex = () => withLock("index-backup", async () => {
    try {
        // Before the export, so that a change in the meantime leads to another backup
        const revision = await vaultRevision();
        const index = await exportIndex();
        const [files, folders] = [index.files.length, index.folders.length];
        if (!files && !folders) throw new HttpError(409, "The vault is empty, so there is nothing to back up");

        const packed = await promisify(gzip)(JSON.stringify(index));
        const encrypted = Boolean(env.backupPassword);
        const content = encrypted ? await encrypt(packed, env.backupPassword) : packed;

        const fileName = `fylo-index-${index.exportedAt.slice(0, 10)}-${files}-files.json.gz${encrypted ? ".enc" : ""}`;
        const caption = `Backup of the Fylo index: ${plural(files, "file")} in ${plural(folders, "folder")}. `
            + `If the server's database is lost, Fylo needs this to rebuild your vault, so keep it. ${TAG}`;
        const telegramMessageId = await sendDocument(SAVED_MESSAGES, fileName, content, caption);

        const message = (await fetchMessages(SAVED_MESSAGES, [telegramMessageId])).get(telegramMessageId);
        const stored = message && await downloadContent(message);
        if (!Buffer.isBuffer(stored) || !stored.equals(content)) throw new Error("Telegram did not store the backup of the index correctly");

        const backup = await prisma.indexBackup.create({
            data: { telegramMessageId, fileName, size: content.length, files, folders, encrypted, revision },
        });
        nextAllowedAt = Date.now() + MIN_GAP_MS;
        problem = null;
        await removeOldBackups().catch((error) => console.error("⚠️ Could not remove old backups of the index:", error));
        return backup;
    } catch (error: any) {
        if (!(error instanceof HttpError)) problem = error?.message || String(error);
        throw error;
    }
});

const findNewest = () => prisma.indexBackup.findFirst({ orderBy: { createdAt: "desc" } });

/** Backs up the index if it has changed since the last time, but not more than once an hour. */
export async function nextBackup(): Promise<StepResult> {
    if (Date.now() < nextAllowedAt) return "waiting";

    const newest = await findNewest();
    if (newest?.revision === await vaultRevision()) return "idle";
    nextAllowedAt = (newest?.createdAt.getTime() ?? 0) + MIN_GAP_MS;
    if (Date.now() < nextAllowedAt || !(await isTelegramReady())) return "waiting";

    // A new server that is about to be restored has nothing to save
    if (!(await prisma.file.findFirst()) && !(await prisma.folder.findFirst())) return "idle";
    await backUpIndex();
    return "idle";
}

/** What the settings show. It doesn't ask Telegram. */
export async function describeBackups() {
    const newest = await findNewest();
    const { createdAt, files, folders, size, encrypted } = newest ?? {};
    return { newest: newest && { createdAt, files, folders, size, encrypted }, willEncrypt: Boolean(env.backupPassword), problem };
}

/** The copies in the account's Saved Messages, the latest first, whichever server made them. */
export async function findBackups() {
    const messages: any[] = await withStallLimit(() =>
        client.getMessages("me", { search: TAG, filter: new Api.InputMessagesFilterDocument(), limit: MAX_FOUND }));
    const own = await prisma.indexBackup.findMany({ where: { telegramMessageId: { in: messages.map(({ id }) => id) } } });
    const ownIds = new Set(own.map(({ telegramMessageId }) => telegramMessageId));
    return messages.flatMap((message) => {
        const [, files, encryption] = NAME.exec(fileNameOf(message) ?? "") ?? [];
        if (!files) return [];
        return [{
            id: message.id as number, createdAt: new Date(message.date * 1000), files: Number(files),
            size: Number(message.media.document.size), encrypted: Boolean(encryption),
            // Such a copy has nothing that is missing here, unless it was deleted for good
            fromThisDatabase: ownIds.has(message.id),
        }];
    });
}

/** Adds what the database is missing from a copy in Saved Messages. */
export async function restoreBackup(id: number, password = env.backupPassword) {
    const message = (await fetchMessages(SAVED_MESSAGES, [id])).get(id);
    const [, files, encryption] = NAME.exec(fileNameOf(message) ?? "") ?? [];
    if (!files) throw new HttpError(404, "This backup is no longer in Telegram");
    if (encryption && !password) throw new HttpError(400, "This backup is encrypted. Enter its password.", "PASSWORD_NEEDED");

    const content = await downloadContent(message);
    if (!Buffer.isBuffer(content)) throw new Error("Telegram returned no content for this backup");
    const packed = encryption ? await decrypt(content, password) : content;
    return importIndex(JSON.parse((await promisify(gunzip)(packed)).toString()));
}
