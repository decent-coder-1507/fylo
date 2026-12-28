export class AiError extends Error {
    constructor(
        message: string,
        public readonly code: string = "AI_UNKNOWN_ERROR",
        public readonly originalError?: any
    ) {
        super(message);
        this.name = this.constructor.name;
        Error.captureStackTrace(this, this.constructor);
    }
}

/** Every request would fail like this for now, so nothing is wrong with the file or question it was about. */
export class AiUnavailableError extends AiError {}

export class AiRateLimitError extends AiUnavailableError {
    constructor(message: string, originalError?: any) {
        super(message, "AI_RATE_LIMIT_ERROR", originalError);
    }
}

export class AiAuthError extends AiUnavailableError {
    constructor(message: string, originalError?: any) {
        super(message, "AI_AUTH_ERROR", originalError);
    }
}

export class AiModelError extends AiUnavailableError {
    constructor(message: string, originalError?: any) {
        super(message, "AI_MODEL_ERROR", originalError);
    }
}

export class AiTimeoutError extends AiError {
    constructor(message: string, originalError?: any) {
        super(message, "AI_TIMEOUT_ERROR", originalError);
    }
}

export class AiInvalidRequestError extends AiError {
    constructor(message: string, originalError?: any) {
        super(message, "AI_INVALID_REQUEST_ERROR", originalError);
    }
}

export class AiProviderError extends AiError {
    constructor(message: string, originalError?: any) {
        super(message, "AI_PROVIDER_ERROR", originalError);
    }
}

/** The model answered, but not with something usable. */
export class AiResponseError extends AiError {
    constructor(message: string, originalError?: any) {
        super(message, "AI_RESPONSE_ERROR", originalError);
    }
}

/** Google puts its whole JSON answer in the error message. */
function describe(err: any): string {
    try {
        return JSON.parse(err.message).error.message;
    } catch {
        return err?.message || "Unknown AI error occurred";
    }
}

/**
 * Maps raw SDK/HTTP errors to custom, domain-specific AI error instances. Goes by the HTTP status, never by words
 * in the message, because a message can quote the content of a file.
 */
export function mapToAiError(err: any): AiError {
    if (err instanceof AiError) return err;

    const message = describe(err);
    const status = typeof err?.status === "number" ? err.status : 0;

    if (status === 429) return new AiRateLimitError("AI request was rate limited or quota was exceeded.", err);
    // Google answers 400 to a wrong key, and to a free key in a country without a free tier
    if (status === 401 || status === 403 || (status === 400 && /"(API_KEY_INVALID|FAILED_PRECONDITION)"/.test(err.message))) {
        return new AiAuthError(`Gemini does not accept GEMINI_API_KEY: ${message}`, err);
    }
    if (status === 404) return new AiModelError(`The AI model is not available: ${message}`, err);
    if (status >= 400 && status < 500) return new AiInvalidRequestError(`AI request was invalid: ${message}`, err);
    if (err?.name === "TimeoutError" || err?.name === "AbortError") return new AiTimeoutError("AI request timed out.", err);
    return new AiProviderError(`AI Provider Error: ${message}`, err);
}
