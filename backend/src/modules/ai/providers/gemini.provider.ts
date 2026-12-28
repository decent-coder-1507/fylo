import { GoogleGenAI } from "@google/genai";
import { EMBEDDING_DIMENSIONS, modelRegistry, getGeminiClient, ModelType } from "../ai.config";
import {
    AiProvider,
    StructuredOutputOptions,
    EmbeddingOptions,
    StructuredResponse,
    EmbeddingResponse,
} from "../ai.types";
import { AiResponseError } from "../ai.errors";

export class GeminiProvider implements AiProvider {
    public readonly name = "google-gemini";

    private getClient(): GoogleGenAI {
        return getGeminiClient();
    }

    public async generateStructured<T>(
        modelType: ModelType,
        options: StructuredOutputOptions,
        signal: AbortSignal
    ): Promise<StructuredResponse<T>> {
        const client = this.getClient();
        const model = modelRegistry.getModel(modelType);

        const response = await client.models.generateContent({
            model,
            contents: options.prompt,
            config: {
                systemInstruction: options.systemInstruction,
                responseMimeType: "application/json",
                responseSchema: options.responseSchema,
                abortSignal: signal,
            },
        });

        // Set when Gemini refused to answer, or stopped halfway
        const reason = response.promptFeedback?.blockReason ?? response.candidates?.[0]?.finishReason ?? "no reason given";
        if (!response.text) throw new AiResponseError(`Gemini gave no answer (${reason})`);
        let data: T;
        try {
            data = JSON.parse(response.text) as T;
        } catch {
            throw new AiResponseError(`Gemini's answer was incomplete (${reason})`);
        }

        return {
            data,
            usage: response.usageMetadata ? {
                promptTokens: response.usageMetadata.promptTokenCount || 0,
                candidatesTokens: response.usageMetadata.candidatesTokenCount || 0,
                totalTokens: response.usageMetadata.totalTokenCount || 0,
            } : undefined,
        };
    }

    public async embed(options: EmbeddingOptions, signal: AbortSignal): Promise<EmbeddingResponse> {
        const client = this.getClient();
        const model = modelRegistry.getModel("embedding");

        const response = await client.models.embedContent({
            model,
            contents: options.text,
            config: { outputDimensionality: EMBEDDING_DIMENSIONS, abortSignal: signal },
        });

        if (!response.embeddings) {
            throw new Error("No embedding returned from provider.");
        }

        const embedding = Array.isArray(response.embeddings)
            ? response.embeddings[0]
            : response.embeddings;

        if (!embedding || !embedding.values) {
            throw new Error("No embedding values returned from provider.");
        }

        return {
            values: embedding.values,
        };
    }
}
