import prisma from "../../lib/db/prisma";
import { embeddingKey } from "./ai.config";

export interface VectorMatch {
    fileId: string;
    /** Cosine similarity, from -1 to 1. */
    score: number;
}

function normalize(vector: number[]): number[] {
    const length = Math.hypot(...vector) || 1;
    return vector.map((value) => value / length);
}

export async function saveEmbedding(fileId: string, vector: number[]): Promise<void> {
    const data = { model: embeddingKey, vector: normalize(vector) };
    await prisma.fileEmbedding.upsert({ where: { fileId }, create: { fileId, ...data }, update: data });
}

/**
 * Compares the query with every file, inside Postgres. That is exact, needs no extension, and takes about
 * 0.2 seconds per 1,000 files. For far more files use pgvector, which can convert this column directly.
 */
export async function findSimilarFiles(
    query: number[],
    options: { limit?: number; folderId?: string; fileId?: string } = {},
): Promise<VectorMatch[]> {
    return prisma.$queryRaw<VectorMatch[]>`
        SELECT e."fileId", (SELECT sum(a * b) FROM unnest(e."vector", ${normalize(query)}::real[]) AS pair(a, b))::float8 AS score
        FROM "FileEmbedding" e
        JOIN "File" f ON f."id" = e."fileId"
        WHERE e."model" = ${embeddingKey} AND f."deletedAt" IS NULL
          AND (${options.folderId ?? null}::text IS NULL OR f."folderId" = ${options.folderId ?? null})
          AND (${options.fileId ?? null}::text IS NULL OR f."id" = ${options.fileId ?? null})
        ORDER BY score DESC
        LIMIT ${options.limit ?? 5}`;
}
