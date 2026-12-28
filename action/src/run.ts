import fs from "node:fs";
import { sendWithBotApi } from "./bot-api";
import { describeBuild, makeCaption } from "./caption";
import { BOT_API_LIMIT, findFiles } from "./files";
import { readInputs } from "./inputs";
import { connectForLargeFiles, type LargeFileSender } from "./mtproto";

type Env = Record<string, string | undefined>;

export function messageUrl(chatId: string, messageId: number): string {
    if (chatId.startsWith("@")) return `https://t.me/${chatId.slice(1)}/${messageId}`;
    // Only channels and large groups have links
    return chatId.startsWith("-100") ? `https://t.me/c/${chatId.slice(4)}/${messageId}` : "";
}

export async function run(env: Env, { server, connect = connectForLargeFiles }: { server?: string; connect?: typeof connectForLargeFiles } = {}) {
    const inputs = readInputs(env);
    const files = await findFiles(inputs.patterns, env.GITHUB_WORKSPACE || process.cwd(), Boolean(inputs.apiId));
    const event = env.GITHUB_EVENT_PATH ? JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8")) : {};
    const build = describeBuild(env, event, inputs.message);

    const messageIds: number[] = [];
    let large: LargeFileSender | undefined;
    try {
        // Signing in first, so a wrong api-id is noticed before anything is posted
        if (files.some(({ size }) => size > BOT_API_LIMIT)) large = await connect(inputs);
        for (const [index, file] of files.entries()) {
            const caption = makeCaption(index === 0 ? build : null, file.sha256);
            const id = file.size > BOT_API_LIMIT ? await large!.send(file, caption) : await sendWithBotApi(inputs, file, caption, server);
            messageIds.push(id);
            // A line break in a name could start a line that GitHub reads as a command
            console.log(`Sent ${file.name.replace(/[\r\n]/g, " ")} (${(file.size / 1_000_000).toFixed(1)} MB)`);
        }
    } finally {
        // Also after an error, so a later step can find what was posted
        if (env.GITHUB_OUTPUT && messageIds.length > 0) {
            fs.appendFileSync(env.GITHUB_OUTPUT, `message-ids=${JSON.stringify(messageIds)}\nmessage-url=${messageUrl(inputs.chatId, messageIds[0])}\n`);
        }
        await large?.close();
    }
    return messageIds;
}
