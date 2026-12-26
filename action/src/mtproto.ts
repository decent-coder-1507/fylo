import { Api, TelegramClient } from "telegram";
import { CustomFile } from "telegram/client/uploads";
import { Logger, LogLevel } from "telegram/extensions/Logger";
import { StringSession } from "telegram/sessions";
import type { BuildFile } from "./files";
import type { Inputs } from "./inputs";

const UPLOADS_AT_ONCE = 4;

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
        await client.start({ botAuthToken: inputs.botToken });
    } catch (error) {
        await client.destroy().catch(() => {});
        throw error;
    }

    return {
        async send(file, caption) {
            const chat = await client.getInputEntity(inputs.chatId.startsWith("@") ? inputs.chatId : Number(inputs.chatId));
            const message = await client.sendFile(chat, {
                file: new CustomFile(file.name, file.size, file.path),
                caption,
                parseMode: "html",
                forceDocument: true,
                workers: UPLOADS_AT_ONCE,
                replyTo: inputs.topicId,
            });
            return message.id;
        },
        // Each run signs in again, so the sign-in is removed instead of piling up
        async close() {
            await client.invoke(new Api.auth.LogOut()).catch(() => {});
            await client.destroy().catch(() => {});
        },
    };
}
