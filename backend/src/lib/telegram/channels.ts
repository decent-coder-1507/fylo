import { client } from "./client";
import { withStallLimit } from "./requests";
import { Api } from "telegram";
import bigInt from "big-integer";

export const createTelegramFolderChannel = async (name: string) => {
    const result = await withStallLimit(() => client.invoke(
        new Api.channels.CreateChannel({
            title: name,
            about: `Fylo Folder: ${name}`,
            megagroup: false,
            broadcast: true
        })
    ));

    const channel = (result as any).chats[0];

    if (!channel) {
        throw new Error("❌ Failed to create channel")
    }

    return {
        telegramId: channel.id,
        accessHash: channel.accessHash?.toString(),
        title: channel.title
    }
}

const inputChannel = (telegramId: string, accessHash?: string): any =>
    accessHash ? new Api.InputChannel({ channelId: bigInt(telegramId), accessHash: bigInt(accessHash) }) : bigInt(telegramId);

export const deleteTelegramFolderChannel = async (telegramId: string, accessHash?: string) => {
    await withStallLimit(() => client.invoke(new Api.channels.DeleteChannel({ channel: inputChannel(telegramId, accessHash) })));
};

export const renameTelegramFolderChannel = async (telegramId: string, accessHash: string | undefined, title: string) => {
    await withStallLimit(() => client.invoke(new Api.channels.EditTitle({ channel: inputChannel(telegramId, accessHash), title })));
};
