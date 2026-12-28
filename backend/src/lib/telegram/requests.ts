import { client } from "./client";

const STALL_LIMIT_MS = 120_000;
const CONNECTION_WAIT_MS = 60_000;
const MAX_ATTEMPTS = 5;
const MAX_FLOOD_WAIT_S = 10 * 60;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Gives up on a transfer when nothing has moved for a while. GramJS never settles a request whose connection
 * was replaced, so nothing may wait for one without a limit.
 */
export async function withStallLimit<T>(work: (onProgress: any) => Promise<T>, limitMs = STALL_LIMIT_MS): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    let isOver = false;
    let giveUp!: (error: Error) => void;
    const stalled = new Promise<never>((_, reject) => { giveUp = reject; });

    // GramJS stops sending parts when it sees isCanceled. Only a message that was already on its way can still be posted
    const onProgress = Object.assign(() => {
        clearTimeout(timer);
        if (isOver) return; // Parts that were still on their way when the work failed report progress too
        timer = setTimeout(() => {
            onProgress.isCanceled = true;
            giveUp(new Error("Telegram stopped answering"));
        }, limitMs);
    }, { isCanceled: false });

    onProgress();
    try {
        return await Promise.race([work(onProgress), stalled]);
    } finally {
        isOver = true;
        clearTimeout(timer);
    }
}

/** Telegram understood the request and will refuse it every time. */
const isRefusal = (error: any) => [400, 401, 403, 406].includes(error?.code) && !/FILE_PART/.test(error.errorMessage ?? "");

async function waitForConnection(): Promise<void> {
    for (const until = Date.now() + CONNECTION_WAIT_MS; !client.connected && Date.now() < until;) await sleep(500);
}

/** Repeats a request after network trouble, and waits as long as Telegram asks when it is sent too often. */
export async function withTelegramRetries<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await work();
        } catch (error: any) {
            const floodWait: number = error?.code === 420 ? error.seconds ?? 0 : 0;
            if (attempt >= MAX_ATTEMPTS || isRefusal(error)) throw error;
            if (floodWait > MAX_FLOOD_WAIT_S) {
                throw new Error(`Telegram asks to wait ${Math.ceil(floodWait / 60)} minutes before sending more`, { cause: error });
            }
            const delay = floodWait ? floodWait * 1000 : 1000 * 2 ** (attempt - 1);
            console.warn(`⚠️ Telegram request failed (attempt ${attempt} of ${MAX_ATTEMPTS}), trying again in ${delay / 1000}s: ${error.message}`);
            await sleep(delay);
            await waitForConnection();
        }
    }
}
