import prisma from "../../lib/db/prisma";
import { aiConfig, findSimilarFiles, globalAiService, VectorMatch } from "../ai";

export type SearchMode = "semantic" | "keyword" | "hybrid";

export interface SearchFilesQuery {
    query: string;
    /** "keyword" leaves out the search by meaning. The other two are the same. */
    mode?: SearchMode;
    folderId?: string;
    limit?: number;
    minScore?: number;
}

export interface SearchFilesResponse {
    files: any[];
    /** "keyword" when the search by meaning was left out, or was not possible. */
    mode: SearchMode;
    count: number;
}

const MAX_RESULTS = 100;
/** Someone is waiting, and matches by name are already known. */
const MEANING_TIMEOUT_MS = 5000;

/**
 * Files that contain every word of the query in their name, project, version, commit, branch, environment or tags.
 * Best first: the exact name, names that start with the query, names that contain it, names with all its words.
 * A synced file's name includes its path, so the part after the last slash counts as a name too.
 */
async function findByWords(query: string, limit: number, folderId?: string): Promise<string[]> {
    const phrase = query.toLowerCase();
    const words = phrase.split(/\s+/).map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`);
    const matches = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT f."id"
        FROM "File" f, lower(f."name") AS full_name, regexp_replace(lower(f."name"), '^.*/', '') AS base_name
        WHERE f."deletedAt" IS NULL AND concat_ws(' ', f."name", f."projectName", f."projectVersion", f."commitHash", f."branchName", f."buildEnv",
                array_to_string(f."tags", ' ')) ILIKE ALL (${words}::text[])
          AND (${folderId ?? null}::text IS NULL OR f."folderId" = ${folderId ?? null})
        ORDER BY
            CASE
                WHEN ${phrase} IN (full_name, base_name) THEN 0
                WHEN starts_with(full_name, ${phrase}) OR starts_with(base_name, ${phrase}) THEN 1
                WHEN strpos(full_name, ${phrase}) > 0 THEN 2
                WHEN f."name" ILIKE ALL (${words}::text[]) THEN 3
                ELSE 4
            END,
            f."createdAt" DESC, f."id"
        LIMIT ${limit}`;
    return matches.map(({ id }) => id);
}

/** Null when it is not possible, so that matches by name are still found. */
async function findByMeaning(query: string, limit: number, folderId?: string): Promise<VectorMatch[] | null> {
    if (!aiConfig.geminiApiKey) return null;
    try {
        const { values } = await globalAiService.embed({ text: query, timeoutMs: MEANING_TIMEOUT_MS, attempts: 1 });
        return await findSimilarFiles(values, { limit, folderId });
    } catch (error) {
        console.error("⚠️ [SearchService] Only searching names, because the search by meaning failed:", error);
        return null;
    }
}

/** Searches by name and by meaning. Matches by name always come first. */
export const searchFilesService = async (params: SearchFilesQuery): Promise<SearchFilesResponse> => {
    const { folderId, mode = "hybrid", minScore = 0.2 } = params;
    const query = params.query?.trim();
    const limit = Math.min(Math.max(1, Math.floor(params.limit ?? 10)), MAX_RESULTS);
    if (!query) return { files: [], mode, count: 0 };

    const byWords = await findByWords(query, limit, folderId);
    const byMeaning = mode === "keyword" ? null : await findByMeaning(query, limit + byWords.length, folderId);

    const scores = new Map(byWords.map((id) => [id, 1]));
    for (const { fileId, score } of byMeaning ?? []) {
        if (score >= minScore && !scores.has(fileId)) scores.set(fileId, score);
    }

    const ids = [...scores.keys()].slice(0, limit);
    const found = await prisma.file.findMany({
        where: { id: { in: ids } },
        include: { folder: true, aiProcessing: { omit: { extractedText: true } } },
    });
    const files = ids.flatMap((id) => found.find((file) => file.id === id) ?? [])
        .map((file) => ({ ...file, searchScore: scores.get(file.id) }));
    return { files, mode: byMeaning ? mode : "keyword", count: files.length };
};
