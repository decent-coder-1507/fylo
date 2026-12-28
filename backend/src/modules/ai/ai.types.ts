import { ModelType } from "./ai.config";

export interface StructuredOutputOptions {
    prompt: string;
    responseSchema: Record<string, any>; // Standard JSON Schema representation
    systemInstruction?: string;
    timeoutMs?: number;
}

export interface EmbeddingOptions {
    text: string;
    timeoutMs?: number;
    /** How often to try, for when someone is waiting for the answer. */
    attempts?: number;
}

export interface StructuredResponse<T> {
    data: T;
    usage?: {
        promptTokens: number;
        candidatesTokens: number;
        totalTokens: number;
    };
}

export interface EmbeddingResponse {
    values: number[];
}

/** The signal ends a request that took too long. */
export interface AiProvider {
    readonly name: string;
    generateStructured<T>(modelType: ModelType, options: StructuredOutputOptions, signal: AbortSignal): Promise<StructuredResponse<T>>;
    embed(options: EmbeddingOptions, signal: AbortSignal): Promise<EmbeddingResponse>;
}
