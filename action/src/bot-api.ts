import { openAsBlob } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { BuildFile } from "./files";
import type { Inputs } from "./inputs";

const MAX_ATTEMPTS = 5;
const MAX_WAIT_S = 120;
const REQUEST_LIMIT_MS = 15 * 60_000;

/** Sends a file of up to 50 MB and returns the message's ID. */
export async function sendWithBotApi(inputs: Inputs, file: BuildFile, caption: string, server = "https://api.telegram.org"): Promise<number> {
    for (let attempt = 1; ; attempt++) {
        const form = new FormData();
        form.set("chat_id", inputs.chatId);
        if (inputs.topicId) form.set("message_thread_id", String(inputs.topicId));
        form.set("caption", caption);
        form.set("parse_mode", "HTML");
        form.set("document", await openAsBlob(file.path), file.name);

        let response: Response;
        try {
            response = await fetch(`${server}/bot${inputs.botToken}/sendDocument`, {
                method: "POST", body: form, signal: AbortSignal.timeout(REQUEST_LIMIT_MS),
            });
        } catch (error: any) {
            // Not tried again: the file may have arrived, and would then be posted twice
            throw new Error(`The connection to Telegram failed while sending ${file.name} (${error.cause?.code ?? error.name}). Check the chat before running this again.`);
        }

        const answer: any = await response.json().catch(() => null);
        if (answer?.ok) return answer.result.message_id;

        const wait = Number(answer?.parameters?.retry_after);
        if (response.status === 429 && wait <= MAX_WAIT_S && attempt < MAX_ATTEMPTS) {
            console.log(`Telegram asks to wait ${wait} seconds.`);
            await sleep(wait * 1000);
            continue;
        }
        if (!answer || response.status >= 500) {
            throw new Error(`Telegram gave no clear answer for ${file.name} (HTTP ${response.status}). Check the chat before running this again.`);
        }
        throw new Error(`Telegram did not accept ${file.name}: ${explain(response.status, answer?.description)}`);
    }
}

function explain(status: number, description = `HTTP ${status}`): string {
    if (status === 401 || status === 404) return 'the bot token is wrong or was revoked. Check "bot-token".';
    if (/chat not found/i.test(description)) return 'the chat was not found. Check "chat-id" and add the bot to the chat.';
    if (status === 403 || /not enough rights|administrator/i.test(description)) return `the bot may not post there. Make it an administrator that can post messages. (${description})`;
    return description;
}
