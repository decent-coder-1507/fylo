/** An error whose message is meant for whoever made the request. */
export class HttpError extends Error {
    constructor(public readonly status: number, message: string, public readonly code?: string) {
        super(message);
    }
}
