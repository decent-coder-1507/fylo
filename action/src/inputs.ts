export interface Inputs {
    botToken: string;
    chatId: string;
    patterns: string[];
    topicId?: number;
    message: string;
    apiId?: number;
    apiHash: string;
}

type Env = Record<string, string | undefined>;

export function readInputs(env: Env): Inputs {
    const read = (name: string) => env[`INPUT_${name.toUpperCase()}`]?.trim() ?? "";
    const wholeNumber = (name: string) => {
        const value = read(name);
        if (!value) return undefined;
        if (!/^[1-9]\d*$/.test(value)) throw new Error(`"${name}" must be a whole number.`);
        return Number(value);
    };

    const botToken = read("bot-token");
    if (!botToken) {
        throw new Error('"bot-token" is empty. GitHub does not give secrets to workflows started by a pull request from a fork, so skip this step for those.');
    }
    if (!/^\d+:[\w-]+$/.test(botToken)) throw new Error('"bot-token" does not look like a token from @BotFather.');

    const chatId = read("chat-id");
    if (!/^(@\w+|-?\d+)$/.test(chatId)) throw new Error('"chat-id" must look like @my_channel or -1001234567890.');

    const patterns = read("files").split("\n").map((line) => line.trim()).filter(Boolean);
    if (patterns.length === 0) throw new Error('"files" is empty.');

    const apiId = wholeNumber("api-id");
    const apiHash = read("api-hash");
    if (Boolean(apiId) !== Boolean(apiHash)) throw new Error('Set both "api-id" and "api-hash", or neither.');

    return { botToken, chatId, patterns, topicId: wholeNumber("topic-id"), message: read("message"), apiId, apiHash };
}
