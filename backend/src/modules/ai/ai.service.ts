import { GeminiProvider } from "./providers/gemini.provider";
import { modelRegistry, ModelType } from "./ai.config";
import { mapToAiError, AiProviderError, AiRateLimitError, AiTimeoutError } from "./ai.errors";
import {
    AiProvider,
    StructuredOutputOptions,
    EmbeddingOptions,
    StructuredResponse,
    EmbeddingResponse,
} from "./ai.types";

export class AiService {
    private readonly provider: AiProvider;

    constructor(customProvider?: AiProvider) {
        // Default to Google Gemini provider
        this.provider = customProvider || new GeminiProvider();
    }

    /**
     * Structured JSON output generation helper.
     */
    public async generateStructured<T>(
        modelType: ModelType,
        options: StructuredOutputOptions
    ): Promise<StructuredResponse<T>> {
        console.log(`📊 [AI Service] Requesting structured output using model: ${modelRegistry.getModel(modelType)}`);
        return this.executeWithRetryAndTimeout((signal) => this.provider.generateStructured<T>(modelType, options, signal), {
            operationName: `generateStructured:${modelType}`,
            timeoutMs: options.timeoutMs ?? 45000, // Structured output can take longer
            attempts: 3,
            delayMs: 1000,
        });
    }

    /**
     * Generates vector embeddings for a given input text.
     */
    public async embed(options: EmbeddingOptions): Promise<EmbeddingResponse> {
        return this.executeWithRetryAndTimeout((signal) => this.provider.embed(options, signal), {
            operationName: "embed",
            timeoutMs: options.timeoutMs ?? 15000, // Embeddings are usually fast
            attempts: options.attempts ?? 3,
            delayMs: 500, // Faster retries for embeddings
        });
    }

    /**
     * Executes an async operation with retry logic, exponential backoff, and timeouts.
     */
    private async executeWithRetryAndTimeout<T>(
        operation: (signal: AbortSignal) => Promise<T>,
        options: {
            attempts: number;
            delayMs: number;
            timeoutMs: number;
            operationName: string;
        }
    ): Promise<T> {
        for (let attempt = 1; ; attempt++) {
            // Ends the request itself. One that is only ignored still costs money while the next one runs.
            const signal = AbortSignal.timeout(options.timeoutMs);
            try {
                const timeout = new Promise<never>((_, reject) => {
                    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
                });
                return await Promise.race([operation(signal), timeout]);
            } catch (error: any) {
                const mappedError = mapToAiError(error);
                console.error(
                    `❌ [AI Service] Attempt ${attempt}/${options.attempts} failed for "${options.operationName}". Error: ${mappedError.message}`
                );

                // The rest would fail the same way again
                const mayPass = [AiRateLimitError, AiTimeoutError, AiProviderError].some((type) => mappedError instanceof type);
                if (attempt >= options.attempts || !mayPass) throw mappedError;

                // Exponential backoff, longer for rate limits, with random jitter to avoid retry storms
                const isRateLimit = mappedError instanceof AiRateLimitError;
                const delay = options.delayMs * 2 ** (isRateLimit ? attempt : attempt - 1);
                await new Promise((resolve) => setTimeout(resolve, delay + Math.floor(Math.random() * (isRateLimit ? 1000 : 200))));
            }
        }
    }
}

// Export a singleton instance of the AI service for application-wide use
export const globalAiService = new AiService();
