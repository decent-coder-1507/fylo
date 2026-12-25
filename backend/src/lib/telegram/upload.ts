import { client } from "./client";

export const uploadFileToTeleStore = async (target: any, filePath: string) => {
    const result = await client.sendFile(target, {  //me => root folder
        file: filePath,
        caption: "Uploaded via TeleStore",
        // Without this, images are sent as photos and Telegram re-encodes them, so the original is lost
        forceDocument: true,
    });

    return {
        messageId: result.id,
        // fileName: filePath.split("/").pop(),
    };
};
