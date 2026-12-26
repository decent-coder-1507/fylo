import { AiProcessingStatus, PreviewStatus } from "@prisma/client";
import prisma from "../../lib/db/prisma";
import { isTelegramReady } from "../../lib/telegram/auth";
import { AiAuthError, aiConfig, AiRateLimitError, embeddingKey } from "../ai";
import { AI_OFF_REASON, embedFile, PROCESSING_LEASE_MS, processAiProcessingJob } from "../ai-processing/ai-processing.service";
import { globalPreviewManager, STALL_TIMEOUT_MS } from "../previews/preview.manager";
import { aiLane, previewLane, StepResult } from "./job-lane";

const RETRY_AFTER_MS = 60_000;
const MAX_AI_ATTEMPTS = 3;
const ago = (ms: number) => new Date(Date.now() - ms);

export async function nextPreview(): Promise<StepResult> {
    if (!(await isTelegramReady())) return "waiting";

    const due = await prisma.filePreview.findFirst({
        where: {
            OR: [
                { status: PreviewStatus.PENDING, lastAttemptAt: null },
                { status: PreviewStatus.PENDING, lastAttemptAt: { lt: ago(RETRY_AFTER_MS) } },
                { status: PreviewStatus.PROCESSING, startedAt: { lt: ago(STALL_TIMEOUT_MS) } },
            ],
        },
        orderBy: { createdAt: "asc" },
    });
    if (due) {
        await globalPreviewManager.processFilePreview(due.fileId);
        return "worked";
    }

    const unfinished = await prisma.filePreview.count({
        where: { status: { in: [PreviewStatus.PENDING, PreviewStatus.PROCESSING] } },
    });
    return unfinished > 0 ? "waiting" : "idle";
}

/** Files whose embedding failed since the server started, so one bad file is not retried forever. */
const embeddingFailures = new Map<string, number>();

export async function nextAiJob(): Promise<StepResult> {
    if (!aiConfig.geminiApiKey) return "idle";
    if (!(await isTelegramReady())) return "waiting";

    // Jobs that were cut off on their last attempt, for example because the file crashed the server
    await prisma.fileAiProcessing.updateMany({
        where: {
            attempts: { gte: MAX_AI_ATTEMPTS },
            OR: [
                { status: AiProcessingStatus.PENDING },
                { status: AiProcessingStatus.PROCESSING, startedAt: { lt: ago(PROCESSING_LEASE_MS) } },
            ],
        },
        data: { status: AiProcessingStatus.FAILED, error: "Processing was interrupted too many times" },
    });

    const due = await prisma.fileAiProcessing.findFirst({
        where: {
            OR: [
                { status: AiProcessingStatus.PENDING, startedAt: null },
                { status: AiProcessingStatus.PENDING, startedAt: { lt: ago(RETRY_AFTER_MS) } },
                { status: AiProcessingStatus.PROCESSING, startedAt: { lt: ago(PROCESSING_LEASE_MS) } },
            ],
        },
        orderBy: { createdAt: "asc" },
    });
    if (due) {
        await processAiProcessingJob(due.fileId);
        return "worked";
    }

    const givenUp = [...embeddingFailures].filter(([, failures]) => failures >= MAX_AI_ATTEMPTS).map(([id]) => id);
    const unembedded = await prisma.file.findFirst({
        where: {
            id: { notIn: givenUp },
            aiProcessing: { status: AiProcessingStatus.COMPLETED },
            OR: [{ embedding: null }, { embedding: { model: { not: embeddingKey } } }],
        },
        include: { aiProcessing: true },
    });
    if (unembedded) {
        try {
            await embedFile(unembedded.id, unembedded.name, unembedded.aiProcessing?.extractedText);
        } catch (error) {
            if (!(error instanceof AiRateLimitError || error instanceof AiAuthError)) {
                embeddingFailures.set(unembedded.id, (embeddingFailures.get(unembedded.id) ?? 0) + 1);
            }
            throw error;
        }
        return "worked";
    }

    const unfinished = await prisma.fileAiProcessing.count({
        where: { status: { in: [AiProcessingStatus.PENDING, AiProcessingStatus.PROCESSING] } },
    });
    return unfinished > 0 ? "waiting" : "idle";
}

/** Turning AI on or off is only a matter of setting the key, so bring waiting files in line with it. */
export async function applyAiSetting(): Promise<void> {
    if (aiConfig.geminiApiKey) {
        await prisma.fileAiProcessing.updateMany({
            where: { status: AiProcessingStatus.SKIPPED, error: AI_OFF_REASON },
            data: { status: AiProcessingStatus.PENDING, error: null, completedAt: null },
        });
    } else {
        await prisma.fileAiProcessing.updateMany({
            where: { status: AiProcessingStatus.PENDING },
            data: { status: AiProcessingStatus.SKIPPED, error: AI_OFF_REASON },
        });
    }
}

/** Makes previews, AI summaries and search vectors in the background of the server process. */
export async function startWorker(): Promise<void> {
    previewLane.start(nextPreview);
    await applyAiSetting().catch((error) => console.error("[AI] Could not update waiting files:", error));
    aiLane.start(nextAiJob);
}

export function stopWorker(): void {
    previewLane.stop();
    aiLane.stop();
}
