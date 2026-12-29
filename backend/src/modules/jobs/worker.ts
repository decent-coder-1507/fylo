import fs from "fs";
import path from "path";
import { AiProcessingStatus, PreviewStatus } from "@prisma/client";
import prisma from "../../lib/db/prisma";
import { isTelegramReady } from "../../lib/telegram/auth";
import { aiConfig, AiUnavailableError, embeddingKey } from "../ai";
import {
    AI_OFF_REASON, embeddingFailures, embedFile, PROCESSING_LEASE_MS, processAiProcessingJob,
} from "../ai-processing/ai-processing.service";
import { globalPreviewManager, STALL_TIMEOUT_MS } from "../previews/preview.manager";
import { emptyExpired } from "../trash/trash.service";
import { nextBackup } from "../vault-index/index-backup.service";
import { aiLane, backupLane, embeddingLane, previewLane, StepResult, trashLane } from "./job-lane";

const RETRY_AFTER_MS = 60_000;
const MAX_AI_ATTEMPTS = 3;
const ago = (ms: number) => new Date(Date.now() - ms);

/** Files in the trash have to wait. Above all, their text may not be sent to an AI service. */
const isLive = { file: { deletedAt: null } } as const;

/** New jobs first and then the one tried longest ago, so a job that keeps failing doesn't hold up the others. */
const nextInLine = [{ startedAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }] as const;

export async function nextPreview(): Promise<StepResult> {
    if (!(await isTelegramReady())) return "waiting";

    const due = await prisma.filePreview.findFirst({
        where: {
            ...isLive,
            OR: [
                { status: PreviewStatus.PENDING, lastAttemptAt: null },
                { status: PreviewStatus.PENDING, lastAttemptAt: { lt: ago(RETRY_AFTER_MS) } },
                { status: PreviewStatus.PROCESSING, startedAt: null },
                { status: PreviewStatus.PROCESSING, startedAt: { lt: ago(STALL_TIMEOUT_MS) } },
            ],
        },
        orderBy: [...nextInLine],
    });
    if (due) {
        await globalPreviewManager.processFilePreview(due.fileId);
        return "worked";
    }

    const unfinished = await prisma.filePreview.count({
        where: { ...isLive, status: { in: [PreviewStatus.PENDING, PreviewStatus.PROCESSING] } },
    });
    return unfinished > 0 ? "waiting" : "idle";
}

/** Reads and summarises the next file. */
export async function nextAiJob(): Promise<StepResult> {
    if (!aiConfig.geminiApiKey) return "idle";
    if (!(await isTelegramReady())) return "waiting";

    const cutOff = [
        { status: AiProcessingStatus.PROCESSING, startedAt: null },
        { status: AiProcessingStatus.PROCESSING, startedAt: { lt: ago(PROCESSING_LEASE_MS) } },
    ];
    // Jobs that were cut off on their last attempt, for example because the file crashed the server
    await prisma.fileAiProcessing.updateMany({
        where: { attempts: { gte: MAX_AI_ATTEMPTS }, OR: [{ status: AiProcessingStatus.PENDING }, ...cutOff] },
        data: { status: AiProcessingStatus.FAILED, error: "Processing was interrupted too many times" },
    });

    const due = await prisma.fileAiProcessing.findFirst({
        where: {
            ...isLive,
            OR: [
                { status: AiProcessingStatus.PENDING, startedAt: null },
                { status: AiProcessingStatus.PENDING, startedAt: { lt: ago(RETRY_AFTER_MS) } },
                ...cutOff,
            ],
        },
        orderBy: [...nextInLine],
    });
    if (due) {
        try {
            await processAiProcessingJob(due.fileId);
        } finally {
            embeddingLane.jobAdded(); // The text may be saved even if there is no summary yet
        }
        return "worked";
    }

    const unfinished = await prisma.fileAiProcessing.count({
        where: { ...isLive, status: { in: [AiProcessingStatus.PENDING, AiProcessingStatus.PROCESSING] } },
    });
    return unfinished > 0 ? "waiting" : "idle";
}

const findUnembedded = (failures: number) => prisma.file.findFirst({
    where: {
        deletedAt: null,
        id: { notIn: [...embeddingFailures].filter(([, count]) => count >= failures).map(([id]) => id) },
        aiProcessing: {
            OR: [
                { extractedText: { not: null } },
                { status: { in: [AiProcessingStatus.COMPLETED, AiProcessingStatus.SKIPPED, AiProcessingStatus.FAILED] } },
            ],
        },
        OR: [{ embedding: null }, { embedding: { model: { not: embeddingKey } } }],
    },
    select: { id: true },
});

/** Makes the next file's search vector. Apart from the summaries, which have a rate limit of their own. */
export async function nextEmbedding(): Promise<StepResult> {
    if (!aiConfig.geminiApiKey) return "idle";

    const file = (await findUnembedded(1)) ?? (await findUnembedded(MAX_AI_ATTEMPTS));
    if (!file) return "idle";
    try {
        await embedFile(file.id);
    } catch (error) {
        if (!(error instanceof AiUnavailableError)) embeddingFailures.set(file.id, (embeddingFailures.get(file.id) ?? 0) + 1);
        throw error;
    }
    return "worked";
}

/** Brings the AI jobs in line with the key and with files that arrived without one, for example from an index. */
export async function applyAiSetting(): Promise<void> {
    if (!aiConfig.geminiApiKey) {
        await prisma.fileAiProcessing.updateMany({
            where: { status: AiProcessingStatus.PENDING },
            data: { status: AiProcessingStatus.SKIPPED, error: AI_OFF_REASON },
        });
        return;
    }

    await prisma.fileAiProcessing.updateMany({
        where: { status: AiProcessingStatus.SKIPPED, error: AI_OFF_REASON },
        data: { status: AiProcessingStatus.PENDING, error: null, completedAt: null },
    });
    for (;;) {
        const files = await prisma.file.findMany({ where: { aiProcessing: null }, select: { id: true }, take: 1000 });
        if (files.length === 0) break;
        await prisma.fileAiProcessing.createMany({ data: files.map(({ id }) => ({ fileId: id })), skipDuplicates: true });
    }
}

/** Older versions downloaded files into folders like these, and left them behind when they were interrupted. */
export async function removeOldDownloads(): Promise<void> {
    const uploads = path.join(process.cwd(), "uploads");
    for (const name of await fs.promises.readdir(uploads).catch(() => [])) {
        if (/^temp_[0-9a-f-]{36}_\d+$/.test(name)) await fs.promises.rm(path.join(uploads, name), { recursive: true, force: true });
    }
}

/** Runs what happens in the background of the server process: previews, AI, emptying the trash and index backups. */
export async function startWorker(): Promise<void> {
    await removeOldDownloads().catch((error) => console.error("⚠️ Could not remove old temporary files:", error));
    previewLane.start(nextPreview);
    await applyAiSetting().catch((error) => console.error("[AI] Could not update waiting files:", error));
    aiLane.start(nextAiJob);
    embeddingLane.start(nextEmbedding);
    trashLane.start(emptyExpired);
    backupLane.start(nextBackup);
}

export function stopWorker(): void {
    for (const lane of [previewLane, aiLane, embeddingLane, trashLane, backupLane]) lane.stop();
}
