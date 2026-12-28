import prisma from "../../lib/db/prisma";
import {
    globalAiService,
    aiConfig,
    AiAuthError,
    findSimilarFiles,
    chatResponseSchema,
    CHAT_INSTRUCTION,
    ChatResponseOutput
} from "../ai";
import { ChatRequest } from "./chat.types";

const DEFAULT_FILES = 5;
const MAX_FILES = 10;
/** As much as is kept of one file. About 25,000 tokens, which is what one question can cost at most. */
const MAX_CONTEXT_CHARS = 100 * 1024;

const SYSTEM_INSTRUCTION =
    CHAT_INSTRUCTION + "\n\n" +
    "CRITICAL RULES:\n" +
    "1. Answer the user's query utilizing ONLY the context documents provided below.\n" +
    "2. Do not hallucinate or use any pre-trained world knowledge. If you cannot find the answer explicitly inside the provided context documents, set the confidence to 'none' and return the exact answer: 'I could not find the relevant information in the uploaded files.'\n" +
    "3. Provide direct and factual answers. Limit citations strictly to files that are referenced in your answer.\n" +
    "4. Your output MUST be valid JSON matching the specified Response Schema.";

const withoutAi = (answer: string): ChatResponseOutput => ({ answer, confidence: "none", citations: [] });

/** The files closest to the question, best first. */
async function findRelevantFiles(query: string, folderId: string | undefined, limit: number): Promise<string[]> {
    const { values } = await globalAiService.embed({ text: query });
    return (await findSimilarFiles(values, { limit, folderId })).map((match) => match.fileId);
}

export const chatService = async (params: ChatRequest): Promise<ChatResponseOutput> => {
    const { query, folderId, fileId, limit = DEFAULT_FILES } = params;

    if (!query || query.trim() === "") {
        return withoutAi("Please ask a question to start the conversation.");
    }
    if (!aiConfig.geminiApiKey) {
        return withoutAi("AI features are off on this server. Set GEMINI_API_KEY to use chat.");
    }

    // 1. Find the files the question is about, and those of them whose text is known
    const fileIds = fileId
        ? [fileId]
        : await findRelevantFiles(query, folderId, Math.min(Math.max(1, Math.floor(limit)), MAX_FILES));
    const found = await prisma.file.findMany({
        where: { id: { in: fileIds }, deletedAt: null },
        include: { aiProcessing: true }
    });
    const files = fileIds.flatMap((id) => found.find((file) => file.id === id) ?? []);

    if (files.length === 0) {
        return withoutAi("I could not find any relevant information in the uploaded files.");
    }
    if (fileId && !files[0].aiProcessing?.extractedText) {
        const isWaiting = ["PENDING", "PROCESSING"].includes(files[0].aiProcessing?.status ?? "PENDING");
        return withoutAi(isWaiting
            ? "This file has not been read yet. Please try again in a few minutes."
            : "This file has no text that I can read.");
    }

    // 2. Build the context. Every file gets an equal share, and what a short one leaves goes to those after it.
    let charsLeft = MAX_CONTEXT_CHARS;
    const context = files.map((file, index) => {
        const text = file.aiProcessing?.extractedText || file.name;
        const snippet = text.slice(0, Math.floor(charsLeft / (files.length - index)));
        charsLeft -= snippet.length;
        return (
            `Document [${index + 1}]:\n` +
            `- File ID: ${file.id}\n` +
            `- File Name: ${file.name}\n` +
            `- Tags: ${file.tags.join(", ") || "None"}\n` +
            `- Content Snippet${snippet.length < text.length ? " (only the start of the file)" : ""}:\n"""\n` +
            `${snippet}\n` +
            `"""`
        );
    }).join("\n\n");

    const request = {
        prompt:
            `USER QUERY:\n` +
            `<user_query>\n` +
            `${query}\n` +
            `</user_query>\n\n` +
            `CONTEXT DOCUMENTS:\n` +
            `${context}\n\n` +
            `Generate a grounded response mapping to the schema.`,
        responseSchema: chatResponseSchema,
        systemInstruction: SYSTEM_INSTRUCTION,
    };

    // 3. Ask the better model, and the cheaper one if that fails
    try {
        return (await globalAiService.generateStructured<ChatResponseOutput>("pro", request)).data;
    } catch (error) {
        if (error instanceof AiAuthError) throw error;
        console.warn("⚠️ [ChatService] The main model failed. Falling back to the smaller one...");
        return (await globalAiService.generateStructured<ChatResponseOutput>("flash", request)).data;
    }
};
