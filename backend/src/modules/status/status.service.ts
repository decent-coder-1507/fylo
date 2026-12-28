import fs from "fs";
import prisma from "../../lib/db/prisma";
import { client, connectionProblem } from "../../lib/telegram/client";
import { aiConfig } from "../ai";
import { AuthStatus, getAuthStatus, pendingSignIn } from "../auth/auth.service";
import { summarize, summaryFields } from "../files/file-summary";
import { PART_SIZE } from "../uploads/store-file";
import { MAX_FILE_SIZE } from "../uploads/uploads.service";

const { version } = JSON.parse(fs.readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
const ACCOUNT_CHECK_MS = 60_000;

let account: AuthStatus | undefined;
let checkedAt = 0;

/** Asks Telegram who is signed in, now and then, while the page keeps getting the last answer. */
function refreshAccount(): void {
    if (Date.now() - checkedAt < ACCOUNT_CHECK_MS) return;
    checkedAt = Date.now();
    getAuthStatus().then((status) => { account = status; }, () => {});
}

/** After signing in or out, the last answer is wrong. */
export function forgetAccount(): void {
    account = undefined;
    checkedAt = 0;
}

function telegramState(): { state: string; error?: string; user?: object | null } {
    const signIn = pendingSignIn();
    if (signIn && signIn.status !== "idle") return { state: signIn.status, error: signIn.error };
    if (!client.connected) {
        const error = connectionProblem();
        return { state: error ? "error" : "connecting", error };
    }
    refreshAccount();
    if (!account) return { state: "connecting" };
    if (account.authenticated) return { state: "connected", user: account.user };
    return account.status === "error" ? { state: "connecting", error: account.error } : { state: "signed_out" };
}

/** Changes whenever a file or folder does, so an open page knows when to load its lists again. */
export async function vaultRevision(): Promise<string> {
    const [files, folders] = await Promise.all([
        prisma.file.aggregate({ _count: true, _max: { updatedAt: true } }),
        prisma.folder.aggregate({ _count: true, _max: { updatedAt: true } }),
    ]);
    return [files, folders].map(({ _count, _max }) => `${_count}-${_max.updatedAt?.getTime() ?? 0}`).join(".");
}

export async function getStatus() {
    let telegram: ReturnType<typeof telegramState>;
    try {
        telegram = telegramState();
    } catch (error: any) {
        // Without API keys there is no client to ask
        telegram = { state: "error", error: error.message };
    }
    return {
        version,
        telegram,
        ai: { enabled: Boolean(aiConfig.geminiApiKey) },
        limits: { maxFileBytes: MAX_FILE_SIZE, partBytes: PART_SIZE },
        revision: await vaultRevision(),
    };
}

export async function getOverview(recent: number) {
    const [folders, files, [{ bytes }], recentFiles] = await Promise.all([
        prisma.folder.count({ where: { deletedAt: null } }),
        prisma.file.count({ where: { deletedAt: null } }),
        // Duplicates share their messages, so their bytes count once
        prisma.$queryRaw<{ bytes: number }[]>`
            SELECT coalesce(sum(size), 0)::float8 AS bytes
            FROM (SELECT DISTINCT ON ("folderId", "telegramMessageId") size FROM "File" WHERE "deletedAt" IS NULL) AS stored`,
        prisma.file.findMany({
            where: { deletedAt: null }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: recent, select: summaryFields,
        }),
    ]);
    return { totals: { folders, files, bytes }, recentFiles: recentFiles.map(summarize) };
}
