import { AiProcessingStatus, Prisma } from "@prisma/client";
import prisma from "../../lib/db/prisma";
import { HttpError } from "../../lib/http-error";
import { extractFileContent } from "./content-extraction.service";
import { aiLane, embeddingLane } from "../jobs/job-lane";
import {
    globalAiService,
    knowledgeProcessingSchema,
    KNOWLEDGE_PROCESSING_SYSTEM_INSTRUCTION,
    buildKnowledgeProcessingPrompt,
    KnowledgeProcessingOutput,
    aiConfig,
    AiProviderError,
    AiResponseError,
    AiTimeoutError,
    AiUnavailableError,
    embeddingKey,
    saveEmbedding,
} from "../ai";

export const PROCESSING_LEASE_MS = 15 * 60 * 1000;
export const AI_OFF_REASON = "GEMINI_API_KEY is not configured";
/** The embedding model reads about 8,000 tokens. */
const MAX_EMBEDDING_CHARS = 24_000;

/** Files whose embedding failed since the server started, so one bad file is not retried forever. */
export const embeddingFailures = new Map<string, number>();

/** Adds a file to the AI jobs. The record is the job. A failure here must not fail the upload it belongs to. */
export function scheduleAiProcessing(fileId: string): void {
    const job = aiConfig.geminiApiKey
        ? { status: AiProcessingStatus.PENDING }
        : { status: AiProcessingStatus.SKIPPED, error: AI_OFF_REASON };

    prisma.fileAiProcessing.upsert({ where: { fileId }, create: { fileId, ...job }, update: {} })
        .then(() => aiLane.jobAdded())
        .catch((error) => console.error(`[AiProcessing] Failed to schedule processing for file ${fileId}:`, error));
}

/** Reads and analyses a file again, with all its attempts, unless that is happening right now. */
export async function retryAiProcessing(fileId: string): Promise<void> {
    if (!aiConfig.geminiApiKey) throw new HttpError(409, "AI features are off on this server. Set GEMINI_API_KEY to turn them on.");
    if (!(await prisma.file.findUnique({ where: { id: fileId, deletedAt: null } }))) throw new HttpError(404, "File not found");

    const again = {
        status: AiProcessingStatus.PENDING, attempts: 0, startedAt: null, completedAt: null, error: null, extractedText: null,
    };
    await prisma.fileAiProcessing.upsert({ where: { fileId }, create: { fileId }, update: {} });
    await prisma.fileAiProcessing.updateMany({ where: { fileId, status: { not: AiProcessingStatus.PROCESSING } }, data: again });
    embeddingFailures.delete(fileId);
    aiLane.wake();
}

/** Files with the same bytes, which must have the same content whatever they are called. */
const sameContent = (file: { id: string; checksum: string | null; size: number | null }) =>
    ({ id: { not: file.id }, checksum: file.checksum, size: file.size });

/** Saves what a file is about, so that search and chat can find it by meaning. */
export async function embedFile(fileId: string): Promise<void> {
    const file = await prisma.file.findUnique({ where: { id: fileId, deletedAt: null }, include: { aiProcessing: true } });
    if (!file) return;

    const text = file.aiProcessing?.extractedText;
    const copy = text && file.checksum && await prisma.fileEmbedding.findFirst({
        where: { model: embeddingKey, file: { ...sameContent(file), aiProcessing: { extractedText: { not: "" } } } },
    });
    if (copy) return saveEmbedding(fileId, copy.vector);

    // Builds and images have no text, and are found by these details alone
    const details = [file.projectName, file.projectVersion, file.branchName, file.buildEnv, ...file.tags].filter(Boolean).join(" ");
    const { values } = await globalAiService.embed({
        text: [file.name, details, text].filter(Boolean).join("\n\n").slice(0, MAX_EMBEDDING_CHARS),
    });
    await saveEmbedding(fileId, values);
}

/** Gets a file's text, from its record if an earlier attempt already read it. Returns why if there is none. */
async function readContent(
    file: { id: string; name: string; mimeType: string | null; size: number | null },
    job: { extractedText: string | null },
): Promise<{ text: string } | { reason: string }> {
    if (job.extractedText) return { text: job.extractedText };

    const outcome = await extractFileContent(file.id, file.mimeType, file.name, file.size);
    if (!outcome.supported) return { reason: outcome.reason };

    const { text, metadata, truncated } = outcome.extraction;
    await prisma.fileAiProcessing.update({
        where: { fileId: file.id },
        data: { extractedText: text, extractionMetadata: { ...metadata, truncated } as Prisma.InputJsonObject },
    });
    // It may have been made from the name alone
    await prisma.fileEmbedding.deleteMany({ where: { fileId: file.id } });
    return text.trim() ? { text } : { reason: "No text was found in this file" };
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
                { status: AiProcessingStatus.PROCESSING, startedAt: null },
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

    // Its job is deleted with it
    const file = await prisma.file.findUnique({ where: { id: fileId }, include: { aiProcessing: true } });
    if (!file?.aiProcessing) return;

    /** Without a summary there is no use for what an earlier run may have saved. */
    const finish = (data: Prisma.FileAiProcessingUpdateManyMutationInput) => prisma.fileAiProcessing.updateMany({
        where: { fileId },
        data: { summary: null, suggestedTags: [], result: Prisma.DbNull, error: null, completedAt: new Date(), ...data },
    });

    try {
        const copy = file.checksum && await prisma.fileAiProcessing.findFirst({
            where: { status: AiProcessingStatus.COMPLETED, extractedText: { not: "" }, file: sameContent(file) },
        });
        if (copy) {
            const { summary, suggestedTags, extractedText } = copy;
            await finish({
                status: AiProcessingStatus.COMPLETED,
                summary,
                suggestedTags,
                extractedText,
                result: copy.result ?? Prisma.DbNull,
                extractionMetadata: copy.extractionMetadata ?? Prisma.DbNull,
            });
            return;
        }

        const content = await readContent(file, file.aiProcessing);
        if ("reason" in content) {
            // Asked about a name alone, a model makes the content up
            await finish({ status: AiProcessingStatus.SKIPPED, extractionMetadata: { reason: content.reason } });
            return;
        }

        // Reading can take minutes. If the file was deleted meanwhile, its text goes nowhere and the job waits for a restore.
        if (!(await prisma.file.findUnique({ where: { id: fileId, deletedAt: null } }))) {
            await prisma.fileAiProcessing.updateMany({
                where: { fileId }, data: { status: AiProcessingStatus.PENDING, startedAt: null, attempts: { decrement: 1 } },
            });
            return;
        }

        // Use standard structured output generation via the globalAiService
        const { data } = await globalAiService.generateStructured<KnowledgeProcessingOutput>("flash", {
            prompt: buildKnowledgeProcessingPrompt(file.name, file.mimeType || "unknown", content.text),
            responseSchema: knowledgeProcessingSchema,
            systemInstruction: KNOWLEDGE_PROCESSING_SYSTEM_INSTRUCTION,
        });
        if (!data.summary) throw new AiResponseError("The answer has no summary");

        await finish({
            status: AiProcessingStatus.COMPLETED,
            summary: data.summary,
            suggestedTags: Array.isArray(data.tags) ? data.tags : [],
            result: data as any,
        });
    } catch (error: any) {
        // Nothing is wrong with the file, so don't use up its attempts. The worker waits and tries again.
        if (error instanceof AiUnavailableError) {
            await prisma.fileAiProcessing.updateMany({
                where: { fileId },
                data: { status: AiProcessingStatus.PENDING, error: error.message, attempts: { decrement: 1 } },
            });
            throw error;
        }

        console.error(`[AiProcessing] Failed for file ${fileId}:`, error);
        const { attempts, maxAttempts } = file.aiProcessing;
        await prisma.fileAiProcessing.updateMany({
            where: { fileId },
            data: {
                status: attempts < maxAttempts ? AiProcessingStatus.PENDING : AiProcessingStatus.FAILED,
                error: error?.message || String(error),
            },
        });
        // An outage or this file: that can't be told apart, so count the attempt but let the worker wait too
        if (error instanceof AiProviderError || error instanceof AiTimeoutError) throw error;
    }
}
