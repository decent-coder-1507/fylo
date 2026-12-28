import { Api, TelegramClient } from "telegram";
import { CustomFile } from "telegram/client/uploads";
import { Logger, LogLevel } from "telegram/extensions/Logger";
import { StringSession } from "telegram/sessions";
import type { BuildFile } from "./files";
import type { Inputs } from "./inputs";

const UPLOADS_AT_ONCE = 4;
const SIGN_IN_LIMIT_MS = 60_000;
const STALL_LIMIT_MS = 5 * 60_000;
const SIGN_OUT_LIMIT_MS = 10_000;

/** The library waits forever for an answer that a lost connection swallowed, so every request needs a limit. Each call of progress() starts it again. */
async function withLimit<T>(limitMs: number, message: string, work: (progress: () => void) => Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await new Promise<T>((resolve, reject) => {
            const progress = () => {
                clearTimeout(timer);
                timer = setTimeout(() => reject(new Error(message)), limitMs);
            };
            progress();
            work(progress).then(resolve, reject);
        });
    } finally {
        clearTimeout(timer);
    }
}

export interface LargeFileSender {
    send(file: BuildFile, caption: string): Promise<number>;
    close(): Promise<void>;
}

/** The Bot API stops at 50 MB. The same bot can send 2 GB when it signs in like an app does. */
export async function connectForLargeFiles(inputs: Inputs): Promise<LargeFileSender> {
    const client = new TelegramClient(new StringSession(""), inputs.apiId!, inputs.apiHash, {
        connectionRetries: 5,
        baseLogger: new Logger(LogLevel.ERROR),
    });
    try {
        await withLimit(SIGN_IN_LIMIT_MS, "Telegram did not answer while signing in. Nothing was posted.", async () => {
            // It reports a failure by returning false, and start() would then wait forever
            if (!(await client.connect())) throw new Error("Could not connect to Telegram. Nothing was posted.");
            await client.start({ botAuthToken: inputs.botToken });
        });
    } catch (error) {
        await client.destroy().catch(() => {});
        throw error;
    }

    return {
        send: (file, caption) => withLimit(STALL_LIMIT_MS, `Telegram stopped answering while sending ${file.name}. Check the chat before running this again.`, async (progress) => {
            const chat = await client.getInputEntity(inputs.chatId.startsWith("@") ? inputs.chatId : Number(inputs.chatId));
            const message = await client.sendFile(chat, {
                file: new CustomFile(file.name, file.size, file.path),
                caption,
                parseMode: "html",
                forceDocument: true,
                workers: UPLOADS_AT_ONCE,
                replyTo: inputs.topicId,
                progressCallback: progress,
            });
            return message.id;
        }),
        // Each run signs in again, so the sign-in is removed instead of piling up
        async close() {
            await withLimit(SIGN_OUT_LIMIT_MS, "", async () => {
                await client.invoke(new Api.auth.LogOut());
                await client.destroy();
            }).catch(() => {});
        },
    };
}
