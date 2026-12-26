import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";

// Ensure environment variables are loaded
dotenv.config();

export const aiConfig = {
    geminiApiKey: process.env.GEMINI_API_KEY || "",
    flashModel: process.env.GEMINI_FLASH_MODEL || "gemini-3.5-flash-lite",
    proModel: process.env.GEMINI_PRO_MODEL || "gemini-3.8-flash",
    embeddingModel: process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-2",
};

/** Long enough to tell files apart, and a quarter of the storage of the full 3072. */
export const EMBEDDING_DIMENSIONS = 768;

/** Saved with every vector. Files are embedded again when it changes. */
export const embeddingKey = `${aiConfig.embeddingModel}/${EMBEDDING_DIMENSIONS}`;

if (!aiConfig.geminiApiKey) {
    console.log("ℹ️ AI features are off. Set GEMINI_API_KEY to turn on summaries, semantic search and chat.");
}

// 1. Centralized Gemini client initialization
let geminiClient: GoogleGenAI | null = null;
export function getGeminiClient(): GoogleGenAI {
    if (!geminiClient) {
        geminiClient = new GoogleGenAI({ apiKey: aiConfig.geminiApiKey });
    }
    return geminiClient;
}

// 2. Centralized Model Registry
export type ModelType = "flash" | "pro" | "embedding";

export const modelRegistry = {
    models: {
        flash: aiConfig.flashModel,
        pro: aiConfig.proModel,
        embedding: aiConfig.embeddingModel,
    },
    getModel(type: ModelType): string {
        return this.models[type];
    }
};
