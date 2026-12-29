import { CustomFile } from "telegram/client/uploads";
import { client } from "./client";
import { withStallLimit, withTelegramRetries } from "./requests";
import { StoredFile, telegramPeer } from "./stored-file";

/** Sends bytes as a document in a folder's channel and returns the message ID. */
export async function sendDocument(folder: StoredFile["folder"], name: string, data: Buffer, caption = "Uploaded via Fylo"): Promise<number> {
    const message = await withTelegramRetries(() => withStallLimit((progressCallback) =>
        client.sendFile(telegramPeer(folder), {
            file: new CustomFile(name, data.length, "", data),
            caption,
            // Without this, images are sent as photos and Telegram re-encodes them, so the original is lost
            forceDocument: true,
            workers: 4,
            progressCallback,
        }),
    ));
    return message.id;
}
