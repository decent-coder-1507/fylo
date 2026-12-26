import { AiProcessingStatus } from "@prisma/client";
import prisma from "../../lib/db/prisma";
import { extractFileContent } from "./content-extraction.service";
import { aiLane } from "../jobs/job-lane";
import {
    globalAiService,
    knowledgeProcessingSchema,
    KNOWLEDGE_PROCESSING_SYSTEM_INSTRUCTION,
    buildKnowledgeProcessingPrompt,
    KnowledgeProcessingOutput,
    aiConfig,
    AiAuthError,
    AiRateLimitError,
    saveEmbedding,
} from "../ai";

export const PROCESSING_LEASE_MS = 15 * 60 * 1000;
export const AI_OFF_REASON = "GEMINI_API_KEY is not configured";
/** The embedding model reads about 8,000 tokens. */
const MAX_EMBEDDING_CHARS = 24_000;

/** Adds a file to the AI jobs. The record is the job. A failure here must not fail the upload it belongs to. */
export function scheduleAiProcessing(fileId: string): void {
    const job = aiConfig.geminiApiKey
        ? { status: AiProcessingStatus.PENDING }
        : { status: AiProcessingStatus.SKIPPED, error: AI_OFF_REASON };

    prisma.fileAiProcessing.upsert({ where: { fileId }, create: { fileId, ...job }, update: {} })
        .then(() => aiLane.wake())
        .catch((error) => console.error(`[AiProcessing] Failed to schedule processing for file ${fileId}:`, error));
}

/** Saves what a file is about, so that search and chat can find it by meaning. */
export async function embedFile(fileId: string, name: string, text?: string | null): Promise<void> {
    const { values } = await globalAiService.embed({ text: `${name}\n\n${text ?? ""}`.trim().slice(0, MAX_EMBEDDING_CHARS) });
    await saveEmbedding(fileId, values);
}

/**
 * Runs only in the worker. The updateMany claim keeps two servers on one database from doing the same job,
 * and picks up a job whose server stopped halfway.
 */
export async function processAiProcessingJob(fileId: string): Promise<void> {
    const now = new Date();
    const leaseExpiredAt = new Date(now.getTime() - PROCESSING_LEASE_MS);
    const claim = await prisma.fileAiProcessing.updateMany({
        where: {
            fileId,
            attempts: { lt: 3 },
            OR: [
                { status: AiProcessingStatus.PENDING },
                { status: AiProcessingStatus.PROCESSING, startedAt: { lt: leaseExpiredAt } },
            ],
        },
        data: {
            status: AiProcessingStatus.PROCESSING,
            startedAt: now,
            error: null,
            attempts: { increment: 1 },
        },
    });

    if (claim.count === 0) return;

    const file = await prisma.file.findUnique({
        where: { id: fileId },
        select: {
            id: true,
            name: true,
            mimeType: true,
            size: true,
            checksum: true,
            projectName: true,
            projectVersion: true,
            tags: true,
            folderId: true,
        },
    });

    if (!file) {
        await prisma.fileAiProcessing.update({
            where: { fileId },
            data: { status: AiProcessingStatus.SKIPPED, error: "File was deleted before AI processing began", completedAt: new Date() },
        });
        return;
    }

    try {
        const extraction = await extractFileContent(file.id, file.mimeType, file.name, file.size);
        if (!extraction.supported) {
            await prisma.fileAiProcessing.update({
                where: { fileId },
                data: {
                    status: AiProcessingStatus.SKIPPED,
                    extractionMetadata: { reason: extraction.reason },
                    error: null,
                    completedAt: new Date(),
                },
            });
            return;
        }

        await prisma.fileAiProcessing.update({
            where: { fileId },
            data: {
                extractedText: extraction.extraction.text,
                extractionMetadata: {
                    ...extraction.extraction.metadata,
                    truncated: extraction.extraction.truncated,
                },
            },
        });

        // Use standard structured output generation via the globalAiService
        const prompt = buildKnowledgeProcessingPrompt(
            file.name,
            file.mimeType || "unknown",
            extraction.extraction.text
        );

        const response = await globalAiService.generateStructured<KnowledgeProcessingOutput>(
            "flash",
            {
                prompt,
                responseSchema: knowledgeProcessingSchema,
                systemInstruction: KNOWLEDGE_PROCESSING_SYSTEM_INSTRUCTION,
            }
        );

        await prisma.fileAiProcessing.update({
            where: { fileId },
            data: {
                status: AiProcessingStatus.COMPLETED,
                summary: response.data.summary || null,
                suggestedTags: Array.isArray(response.data.tags) ? response.data.tags : [],
                result: response.data as any,
                completedAt: new Date(),
                error: null,
            },
        });

    } catch (error: any) {
        // Nothing is wrong with the file, so don't use up its attempts. The worker waits and tries again.
        if (error instanceof AiRateLimitError || error instanceof AiAuthError) {
            await prisma.fileAiProcessing.updateMany({
                where: { fileId },
                data: { status: AiProcessingStatus.PENDING, error: error.message, attempts: { decrement: 1 } },
            });
            throw error;
        }

        console.error(`[AiProcessing] Failed for file ${fileId}:`, error);
        const job = await prisma.fileAiProcessing.findUnique({ where: { fileId } });
        await prisma.fileAiProcessing.updateMany({
            where: { fileId },
            data: {
                status: job && job.attempts < job.maxAttempts ? AiProcessingStatus.PENDING : AiProcessingStatus.FAILED,
                error: error?.message || String(error),
            },
        });
    }
}
